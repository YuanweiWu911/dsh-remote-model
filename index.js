/**
 * dsh-remote-model — host half.
 *
 * A general-purpose remote-model provider for DSH. Unlike dsh-plugin-qwen38 it
 * does NOT depend on the operator's passwordless SSH setup: every remote server
 * is described in the plugin's own settings page (host, SSH port, user,
 * password, remote model port or direct base URL) and the plugin keeps the
 * connection itself.
 *
 * - One provider route per server: `remote-<id>`, each exposing that server's
 *   configured models. Several servers (and several models per server) can be
 *   used at the same time; adapters read the live server store, so edits in the
 *   settings page take effect without restarting DSH.
 * - SSH mode authenticates with password (ssh2) and builds a per-server
 *   loopback forward to the model port; direct mode talks to a reachable HTTP
 *   base URL instead.
 * - Passwords are stored AES-256-GCM encrypted in ~/.dsh-remote-model, never in
 *   the DSH profile config and never sent back to the browser.
 *
 * @module dsh-remote-model
 */
import ssh2 from 'ssh2'
import net from 'node:net'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import fsp from 'node:fs/promises'
import { readdirSync, readFileSync } from 'node:fs'

const { Client } = ssh2

export const name = 'dsh-remote-model'
export const inject = ['llm', 'webServer']

const ROUTE_PREFIX = '/dsh-remote-model/api'
const PROVIDER_PREFIX = 'remote-'
const USER_AGENT = 'dsh-remote-model/0.4.8'
const BUILD = '0.4.8+0'
const MAX_BODY_BYTES = 4 * 1024 * 1024

// Thinking level picker → budget_tokens. The wire protocol (vLLM's Anthropic
// /v1/messages) requires 1024 <= budget_tokens < max_tokens, so every level is
// clamped into that window and `extra` means "as long as the model allows".
const THINKING_LEVELS = ['low', 'medium', 'high', 'extra']
const THINKING_LEVEL_BUDGET = { low: 2048, medium: 8192, high: 16384, extra: Number.POSITIVE_INFINITY }

function resolveThinkingBudget(server, maxTokens) {
  const level = THINKING_LEVELS.includes(server.thinkingLevel) ? server.thinkingLevel : 'medium'
  const cap = maxTokens - 1
  if (!(cap >= 1024)) return 0
  return Math.max(1024, Math.min(THINKING_LEVEL_BUDGET[level], cap))
}

/* ------------------------------------------------------------------ paths */

let dataDir = path.join(os.homedir(), '.dsh-remote-model')
const serversFile = () => path.join(dataDir, 'servers.json')
const secretsFile = () => path.join(dataDir, 'secrets.json')
const keyFile = () => path.join(dataDir, 'key.bin')
const logFile = () => path.join(dataDir, 'dsh-remote-model.log')

async function ensureDir() {
  await fsp.mkdir(dataDir, { recursive: true, mode: 0o700 })
}

/** Append one line to the plugin log (best effort; never throws). */
function logEvent(...parts) {
  const line = new Date().toISOString() + ' ' + parts.map(part => {
    if (typeof part === 'string') return part
    if (part instanceof Error) return part.stack ?? part.message
    try { return JSON.stringify(part) } catch { return String(part) }
  }).join(' ') + '\n'
  fsp.appendFile(logFile(), line).catch(() => {})
}

/** In-memory tail so the settings page can show recent diagnostics. */
const logRing = []
function logBoth(...parts) {
  logRing.push({ at: Date.now(), text: parts.join(' ') })
  if (logRing.length > 200) logRing.shift()
  logEvent(...parts)
}

/**
 * Traces reported by the browser half. The desktop shell owns the client
 * module loader, so a client bundle that fails to register is otherwise
 * invisible from the host; these entries make each stage observable through
 * GET /diag after a window reload.
 */
const clientLog = []
function recordClientStage(entry) {
  clientLog.push({ at: Date.now(), ...entry })
  if (clientLog.length > 100) clientLog.shift()
  logBoth('client ' + (entry.stage ?? '?') + ': ' + JSON.stringify(entry.detail ?? null))
}

/* ------------------------------------------------------- secrets (AES-GCM) */

let keyCache = null
let secretsCache = null

async function loadKey() {
  if (keyCache !== null) return keyCache
  await ensureDir()
  try {
    const raw = await fsp.readFile(keyFile())
    if (raw.length === 32) { keyCache = raw; return keyCache }
  } catch { /* first run */ }
  const key = crypto.randomBytes(32)
  await fsp.writeFile(keyFile(), key, { mode: 0o600 })
  keyCache = key
  return key
}

async function loadSecrets() {
  if (secretsCache !== null) return secretsCache
  try {
    const raw = await fsp.readFile(secretsFile(), 'utf8')
    secretsCache = JSON.parse(raw)
  } catch {
    secretsCache = {}
  }
  if (secretsCache === null || typeof secretsCache !== 'object') secretsCache = {}
  return secretsCache
}

async function persistSecrets() {
  await ensureDir()
  const tmp = secretsFile() + '.tmp'
  await fsp.writeFile(tmp, JSON.stringify(secretsCache ?? {}, null, 2), { mode: 0o600 })
  await fsp.rename(tmp, secretsFile())
}

async function setPassword(id, password) {
  const secrets = await loadSecrets()
  if (typeof password !== 'string' || password === '') {
    delete secrets[id]
    await persistSecrets()
    return false
  }
  const key = await loadKey()
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()])
  secrets[id] = {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
  }
  await persistSecrets()
  return true
}

async function getPassword(id) {
  const secrets = await loadSecrets()
  const record = secrets[id]
  if (!record || typeof record !== 'object') return ''
  try {
    const key = await loadKey()
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(record.iv, 'base64'))
    decipher.setAuthTag(Buffer.from(record.tag, 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(record.ct, 'base64')), decipher.final()]).toString('utf8')
  } catch (error) {
    logEvent('decrypt failed for ' + id + ': ' + error.message)
    return ''
  }
}

async function hasPassword(id) {
  const secrets = await loadSecrets()
  return secrets[id] !== undefined
}

/* ---------------------------------------------------------- server config */

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/

function normalizeModel(raw, index) {
  const id = typeof raw?.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : 'model-' + (index + 1)
  const maxTokens = Number(raw?.maxTokens)
  const contextWindow = Number(raw?.contextWindow)
  const tokensPerSec = Number(raw?.tokensPerSec)
  return {
    id,
    name: typeof raw?.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : id,
    contextWindow: Number.isFinite(contextWindow) && contextWindow > 0 ? Math.round(contextWindow) : 131072,
    maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? Math.round(maxTokens) : 32768,
    tokensPerSec: Number.isFinite(tokensPerSec) && tokensPerSec > 0 ? Math.round(tokensPerSec * 10) / 10 : 0,
    // A pinned id is hand-set and authoritative: probes and /models/sync never
    // rewrite it, and it is not held against an endpoint that rotates /models.
    pinned: raw?.pinned === true,
  }
}

function normalizeServer(raw, index) {
  // Keep a user-supplied ID verbatim so validateServers can reject it; only a
  // missing ID gets a placeholder.
  const id = typeof raw?.id === 'string' && raw.id.trim() !== ''
    ? raw.id.trim()
    : 'server-' + (index + 1)
  const connection = raw?.connection === 'direct' ? 'direct' : 'ssh'
  const sshPort = Number(raw?.sshPort)
  const remotePort = Number(raw?.remotePort)
  const localPort = Number(raw?.localPort)
  const temperature = Number(raw?.temperature)
  const models = Array.isArray(raw?.models) && raw.models.length > 0
    ? raw.models.map(normalizeModel)
    : [normalizeModel({ id: 'default', name: 'Remote model' }, 0)]
  return {
    id,
    label: typeof raw?.label === 'string' && raw.label.trim() !== '' ? raw.label.trim() : id,
    enabled: raw?.enabled !== false,
    connection,
    sshHost: typeof raw?.sshHost === 'string' ? raw.sshHost.trim() : '',
    sshPort: Number.isFinite(sshPort) && sshPort > 0 ? Math.round(sshPort) : 22,
    sshUser: typeof raw?.sshUser === 'string' ? raw.sshUser.trim() : '',
    remoteHost: typeof raw?.remoteHost === 'string' && raw.remoteHost.trim() !== '' ? raw.remoteHost.trim() : '127.0.0.1',
    remotePort: Number.isFinite(remotePort) && remotePort > 0 ? Math.round(remotePort) : 8001,
    remoteBaseURL: typeof raw?.remoteBaseURL === 'string' ? raw.remoteBaseURL.trim() : '',
    // 0 = pick an ephemeral port (still kept for the whole process lifetime);
    // a fixed port survives DSH restarts and shows up in logs/bookmarks.
    localPort: Number.isInteger(localPort) && localPort > 0 && localPort < 65536 ? localPort : 0,
    apiKey: typeof raw?.apiKey === 'string' ? raw.apiKey : '',
    thinkingMode: raw?.thinkingMode === 'disabled' ? 'disabled' : raw?.thinkingMode === 'enabled' ? 'enabled' : 'auto',
    thinkingLevel: THINKING_LEVELS.includes(raw?.thinkingLevel) ? raw.thinkingLevel : 'medium',
    // maxTokens is derived from the first model: the endpoint's max_model_len
    // is the single source of truth, and syncModelFacts keeps it in sync.
    maxTokens: models[0].maxTokens,
    temperature: Number.isFinite(temperature) && temperature >= 0 ? temperature : undefined,
    systemSuffix: typeof raw?.systemSuffix === 'string' ? raw.systemSuffix : '',
    models,
  }
}

function validateServers(servers) {
  const errors = []
  if (!Array.isArray(servers)) return ['servers 必须是数组']
  const seen = new Set()
  servers.forEach((server, index) => {
    const where = '第 ' + (index + 1) + ' 个服务器'
    if (!ID_PATTERN.test(server.id)) {
      errors.push(where + '：ID 只能用小写字母、数字和减号，且以字母或数字开头（保存后 provider 为 remote-<ID>）')
    } else if (seen.has(server.id)) {
      errors.push(where + '：ID「' + server.id + '」重复')
    } else {
      seen.add(server.id)
    }
    if (server.enabled !== false) {
      if (server.connection === 'ssh') {
        if (server.sshHost === '') errors.push(where + '：SSH 主机不能为空')
        if (server.sshUser === '') errors.push(where + '：SSH 用户名不能为空')
        if (!(server.remotePort > 0 && server.remotePort < 65536)) errors.push(where + '：远端模型端口无效')
      } else if (!/^https?:\/\//i.test(server.remoteBaseURL)) {
        errors.push(where + '：直连模式需要填写 http(s):// 开头的 Base URL')
      }
    }
    if (server.models.length === 0) errors.push(where + '：至少配置一个模型')
    const modelIds = new Set()
    for (const model of server.models) {
      if (model.id.trim() === '') {
        errors.push(where + '：模型 ID 不能为空（填远端 /v1/models 里的 id，例如 qwen38）')
      } else if (modelIds.has(model.id)) {
        errors.push(where + '：模型 ID「' + model.id + '」重复')
      } else {
        modelIds.add(model.id)
      }
    }
  })
  return errors
}

/**
 * Model ids that came in blank. normalizeModel() would otherwise invent a
 * `model-N` placeholder, which then reaches the endpoint verbatim and fails
 * there with a 404 that looks like a network problem. Checked on the raw
 * request body, before normalization, so the save is refused instead.
 */
function blankModelIds(rawServers) {
  const errors = []
  if (!Array.isArray(rawServers)) return errors
  rawServers.forEach((raw, index) => {
    const label = typeof raw?.label === 'string' && raw.label.trim() !== ''
      ? raw.label.trim()
      : '第 ' + (index + 1) + ' 个服务器'
    const models = Array.isArray(raw?.models) ? raw.models : []
    models.forEach((model, position) => {
      if (typeof model?.id !== 'string' || model.id.trim() === '') {
        errors.push(label + '：第 ' + (position + 1) + ' 个模型缺少模型 ID（填远端 /v1/models 里的 id，例如 qwen38）')
      }
    })
  })
  return errors
}

const store = { servers: [] }
let persistQueue = Promise.resolve()

async function loadStore() {
  try {
    const raw = await fsp.readFile(serversFile(), 'utf8')
    const parsed = JSON.parse(raw)
    const list = Array.isArray(parsed?.servers) ? parsed.servers : []
    store.servers = list.map(normalizeServer)
    logBoth('loaded ' + store.servers.length + ' server(s)')
  } catch (error) {
    if (error && error.code !== 'ENOENT') logBoth('load servers failed: ' + (error.message ?? error))
    store.servers = []
  }
}

async function persistStore(servers) {
  // probe / sync / HTTP handlers can persist at the same time. Writes share one
  // tmp file and are chained, otherwise two interleaved writeFile calls can
  // stitch two JSON documents together and leave servers.json unparsable.
  persistQueue = persistQueue.then(
    () => writeStoreSnapshot(servers),
    () => writeStoreSnapshot(servers),
  )
  return persistQueue
}

async function writeStoreSnapshot(servers) {
  await ensureDir()
  const target = serversFile()
  const tmp = target + '.' + process.pid + '.' + Date.now() + '.tmp'
  try {
    await fsp.writeFile(tmp, JSON.stringify({ version: 1, servers }, null, 2), { mode: 0o600 })
    await fsp.rename(tmp, target)
  } catch (error) {
    await fsp.rm(tmp, { force: true }).catch(() => { /* best effort */ })
    throw error
  }
}

function findServer(id) {
  return store.servers.find(server => server.id === id)
}

/* ------------------------------------------------------- display naming */

/**
 * Host and port of the remote model endpoint. For SSH servers that is the SSH
 * host (the machine that runs vLLM) plus the remote model port; for direct
 * servers it is the Base URL's host/port.
 */
function endpointHostPort(server) {
  if (server.connection === 'ssh') {
    return { host: server.sshHost, port: String(server.remotePort) }
  }
  const base = server.remoteBaseURL
  try {
    const url = new URL(base)
    return { host: url.hostname, port: url.port || (url.protocol === 'https:' ? '443' : '80') }
  } catch (error) {
    const rest = base.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0]
    return { host: rest, port: '' }
  }
}

/**
 * Uniform, user-independent display name: 模型ID-服务器IP-远端模型端口,
 * e.g. `qwen38-gguf-192.168.1.125-8001`. Keeping it derived means the name
 * always matches the endpoint (host/port changes never leave stale labels) and
 * users can no longer diverge from it by hand.
 */
function modelDisplayName(server, modelId) {
  const { host, port } = endpointHostPort(server)
  const head = host === '' ? modelId : modelId + '-' + host
  return port === '' ? head : head + '-' + port
}

/**
 * Uniform server display name, derived from the first configured model id and
 * the endpoint host/port (模型ID-服务器IP-远端模型端口). Users cannot set it by
 * hand; the same rule is mirrored client-side for optimistic rendering, and the
 * Host half is authoritative for the provider picker and status lists.
 */
function serverName(server) {
  const modelId = server.models.map(model => model.id).find(id => typeof id === 'string' && id !== '') ?? ''
  if (modelId !== '') return modelDisplayName(server, modelId)
  const { host, port } = endpointHostPort(server)
  const name = host + (port === '' ? '' : ':' + port)
  return name !== '' ? name : (server.label || server.id)
}



/* ---------------------------------------------------------------- tunnels */

/** id -> { status, baseURL, localPort, error, since, client, localServer, ... } */
const tunnels = new Map()
/** id -> timeout handle for a reconnect attempt. */
const reconnectTimers = new Map()
/** First reconnect delay; doubles per failed attempt up to `tunnelReconnectMaxMs`. */
const tunnelReconnectBaseMs = 400
/** How long a request may sit queued on the local listener while the link is down. */
let tunnelQueueTimeoutMs = 8000
/** Upper bound of the exponential reconnect backoff. */
let tunnelReconnectMaxMs = 8000
/** How long one model request waits for the link before retrying upstream. */
let tunnelRetryWaitMs = 15000

/* ------------------------------------------------- health (GUI status) */

/**
 * Per-server availability snapshot for the settings UI: whether the model
 * endpoint answers and which models it currently lists. `state` is one of
 * 'idle' (never probed / disabled), 'checking', 'online', 'offline'.
 */
const health = new Map()
const probing = new Map()
let probeTimer = null
const PROBE_INTERVAL_MS = 20000

function healthView(id) {
  return health.get(id) ?? {
    state: 'idle', error: null, models: [], meta: {}, checkedAt: null, latencyMs: null, reconciled: null,
  }
}

function setHealth(id, patch) {
  const next = { ...healthView(id), ...patch }
  health.set(id, next)
  return next
}

/**
 * The one comparison that matters: which configured model ids the endpoint
 * does not serve (`missing`), and which served ids no configured model covers
 * (`extra`). `null` means "in agreement" or "nothing to compare against yet".
 */
function mismatchOf(server, served) {
  const list = Array.isArray(served) ? served : []
  if (list.length === 0) return null
  // Pinned ids are hand-set, so an endpoint that never lists them (or rotates
  // its list) is not evidence that they are wrong. Compare only the automatic
  // entries; if there are none, there is nothing to compare.
  const configured = server.models.filter(model => model.pinned !== true).map(model => model.id)
  if (configured.length === 0) return null
  const missing = configured.filter(id => !list.includes(id))
  const extra = list.filter(id => !configured.includes(id))
  return missing.length === 0 && extra.length === 0 ? null : { missing, extra }
}

/**
 * Things a save should say out loud but must not refuse: an id the endpoint
 * provably does not serve, and two servers answering to the same display name
 * (the model picker then shows two identical entries, neither identifiable).
 */
function saveWarnings(servers) {
  const warnings = []
  const labels = new Map()
  for (const server of servers) {
    if (server.enabled === false) continue
    const label = serverName(server)
    const sharing = labels.get(label) ?? []
    sharing.push(server.id)
    labels.set(label, sharing)
    const entry = healthView(server.id)
    const mismatch = mismatchOf(server, entry.models)
    if (mismatch !== null && mismatch.missing.length > 0) {
      warnings.push('「' + label + '」的模型 ID '
        + mismatch.missing.map(id => '「' + id + '」').join('、')
        + ' 不在远端列表里（远端只有：' + entry.models.join('、')
        + '），调用会失败；状态页可一键同步。')
    }
  }
  for (const [label, ids] of labels) {
    if (ids.length > 1) {
      warnings.push('显示名称「' + label + '」被 ' + ids.length + ' 台服务器共用（' + ids.join('、')
        + '），模型选择器里无法区分这几台。')
    }
  }
  return warnings
}

/**
 * Collapse the common single-model drift right after a successful probe: the
 * endpoint serves exactly one model and exactly one configured id is missing,
 * so the configured id is provably the stale name of the served one. Rewrite
 * it (the display name and limits travel along) and persist. Anything more
 * ambiguous is left to POST /models/sync, which the UI offers explicitly.
 */
async function reconcileModelId(server, served) {
  if (!Array.isArray(served) || served.length === 0) return null
  // Pinned models are the user's answer to a rotating /models list: leave them
  // alone. Only the automatic entries can be reinterpreted as a stale name.
  const configured = server.models.map(model => model.id)
  const automatic = server.models.filter(model => model.pinned !== true).map(model => model.id)
  const missing = automatic.filter(id => !served.includes(id))
  const extra = served.filter(id => !configured.includes(id))
  if (missing.length !== 1 || extra.length !== 1) return null
  const from = missing[0]
  const to = extra[0]
  const models = server.models.map(model => (model.id === from && model.pinned !== true ? { ...model, id: to } : { ...model }))
  const next = { ...server, models }
  store.servers = store.servers.map(candidate => (candidate.id === server.id ? next : candidate))
  server.models = models
  try {
    await persistStore(store.servers)
  } catch (error) {
    logBoth('persist renamed model id on ' + server.id + ' failed: ' + (error?.message ?? error))
  }
  refreshProviderDisplay(server.id)
  logBoth('renamed model id on ' + server.id + ': ' + from + ' -> ' + to + ' (matched to the endpoint /v1/models)')
  return { from, to, at: Date.now() }
}

/**
 * Rebuild one server's model list from what the endpoint actually serves.
 * Configured entries keep their display name; only ids are replaced (in order,
 * for entries the endpoint no longer serves). Served models nobody configured
 * are appended. `max_model_len` reported by the endpoint overwrites both the
 * context window and the max output, because that number is a fact.
 */
function planModelSync(server, served, meta) {
  const facts = meta ?? {}
  const factsFor = id => {
    const limit = Number(facts[id]?.maxModelLen)
    return Number.isFinite(limit) && limit > 0 ? Math.round(limit) : 0
  }
  const configuredIds = server.models.map(model => model.id)
  const pinnedPresent = server.models.some(model => model.pinned === true)
  const unclaimed = served.filter(id => !configuredIds.includes(id))
  let cursor = 0
  const models = server.models.map(model => {
    const limit = factsFor(model.id)
    const contextWindow = limit > 0 ? limit : model.contextWindow
    const maxTokens = limit > 0 ? limit : model.maxTokens
    if (model.pinned === true) return { ...model, contextWindow, maxTokens }
    if (served.includes(model.id)) return { ...model, contextWindow, maxTokens }
    const replacement = unclaimed[cursor]
    if (replacement === undefined) return { ...model, contextWindow, maxTokens }
    cursor += 1
    const nextLimit = factsFor(replacement)
    return {
      ...model,
      id: replacement,
      contextWindow: nextLimit > 0 ? nextLimit : contextWindow,
      maxTokens: nextLimit > 0 ? nextLimit : maxTokens,
    }
  })
  // A pinned server's /models list may rotate: importing every extra id would
  // grow the list on each sync, so only automatic lists get new entries.
  if (!pinnedPresent) {
    for (const id of served) {
      if (models.some(model => model.id === id)) continue
      const limit = factsFor(id)
      models.push({
        id,
        name: id,
        contextWindow: limit > 0 ? limit : 131072,
        maxTokens: limit > 0 ? limit : 32768,
        tokensPerSec: 0,
      })
    }
  }
  const changes = []
  server.models.forEach((model, index) => {
    const after = models[index]
    if (after === undefined) return
    if (after.id !== model.id) changes.push(model.id + ' -> ' + after.id)
    if (after.contextWindow !== model.contextWindow) {
      changes.push(after.id + ' 上下文 ' + model.contextWindow + ' -> ' + after.contextWindow)
    }
    if (after.maxTokens !== model.maxTokens) {
      changes.push(after.id + ' 最大输出 ' + model.maxTokens + ' -> ' + after.maxTokens)
    }
  })
  const beforeCount = server.models.length
  for (const model of models.slice(beforeCount)) changes.push('新增 ' + model.id)
  return { models, changes }
}

/**
 * The endpoint's max_model_len is a fact: whenever a probe sees it, each model's
 * context window and max output (and the server-level fallback) follow it, no
 * matter when or how the model was created. Persisted only when something
 * actually changes.
 */
async function syncModelFacts(serverId, meta) {
  const server = findServer(serverId)
  if (server === undefined || server.enabled === false) return
  const facts = meta ?? {}
  let changed = false
  const models = server.models.map(model => {
    const limit = Number(facts[model.id]?.maxModelLen)
    if (!Number.isFinite(limit) || limit <= 0) return model
    const value = Math.round(limit)
    if (model.contextWindow === value && model.maxTokens === value) return model
    changed = true
    return { ...model, contextWindow: value, maxTokens: value }
  })
  const maxTokens = models[0]?.maxTokens ?? server.maxTokens
  if (!changed && server.maxTokens === maxTokens) return
  const next = { ...server, models, maxTokens }
  store.servers = store.servers.map(candidate => (candidate.id === serverId ? next : candidate))
  await persistStore(store.servers)
  logBoth('auto-set context window and max tokens on ' + serverId + ' from endpoint max_model_len')
}

/** Ask the model endpoint for its /models list through the tunnel (or direct). */
async function probeServer(server, force = false) {
  if (!force && probing.has(server.id)) return probing.get(server.id)
  const run = (async () => {
    if (server.enabled === false) {
      return setHealth(server.id, { state: 'idle', error: null })
    }
    setHealth(server.id, { state: 'checking', error: null })
    const started = Date.now()
    try {
      let baseURL
      if (server.connection === 'ssh') {
        if ((await getPassword(server.id)) === '') throw new Error('SSH 密码未设置')
        // Probe through the listener: during a flap the health entry should
        // report the drop reason fast instead of waiting out the SSH timeout.
        const state = await ensureLocalServer(server)
        if (state.status !== 'ready') kickTunnel(server.id)
        try {
          await waitForReady(server.id, 6000)
        } catch (error) {
          throw new Error(state.error ?? error.message)
        }
        baseURL = state.baseURL
      } else {
        if (typeof server.remoteBaseURL !== 'string' || !/^https?:\/\//i.test(server.remoteBaseURL)) {
          throw new Error('Base URL 无效')
        }
        baseURL = server.remoteBaseURL.replace(/\/+$/, '')
      }
      const response = await fetch(baseURL + '/models', {
        headers: { 'x-api-key': server.apiKey || 'local', 'anthropic-version': '2023-06-01' },
        signal: AbortSignal.timeout(12000),
      })
      if (!response.ok) throw new Error('模型端点返回 HTTP ' + response.status)
      const payload = await response.json().catch(() => null)
      const meta = {}
      const models = []
      if (Array.isArray(payload?.data)) {
        for (const item of payload.data) {
          const id = String(item?.id ?? '')
          if (id === '') continue
          models.push(id)
          const limit = Number(
            item?.max_model_len ?? item?.maxModelLen ?? item?.context_length
              ?? item?.meta?.n_ctx ?? item?.meta?.n_ctx_train,
          )
          meta[id] = {
            maxModelLen: Number.isFinite(limit) && limit > 0 ? Math.round(limit) : 0,
            root: typeof item?.root === 'string' ? item.root : '',
          }
        }
      }
      recordHistory(server, models)
      const reconciled = await reconcileModelId(server, models).catch(error => {
        logBoth('reconcile model id on ' + server.id + ' failed: ' + (error?.message ?? error))
        return null
      })
      await syncModelFacts(server.id, meta).catch(error => {
        logBoth('sync model facts on ' + server.id + ' failed: ' + (error?.message ?? error))
      })
      return setHealth(server.id, {
        state: 'online', error: null, models, meta, reconciled,
        checkedAt: Date.now(), latencyMs: Date.now() - started,
      })
    } catch (error) {
      return setHealth(server.id, {
        state: 'offline', error: error?.message ?? String(error),
        checkedAt: Date.now(), latencyMs: Date.now() - started,
      })
    }
  })().finally(() => probing.delete(server.id))
  probing.set(server.id, run)
  return run
}

async function probeAll(force = false) {
  await Promise.allSettled(store.servers.map(server => probeServer(server, force)))
  return Object.fromEntries(store.servers.map(server => [server.id, healthView(server.id)]))
}

function startProber(intervalMs) {
  stopProber()
  const ms = Number.isFinite(intervalMs) && intervalMs >= 1000 ? intervalMs : PROBE_INTERVAL_MS
  probeTimer = setInterval(() => {
    for (const server of store.servers) probeServer(server).catch(() => {})
  }, ms)
  if (typeof probeTimer.unref === 'function') probeTimer.unref()
}

function stopProber() {
  if (probeTimer !== null) { clearInterval(probeTimer); probeTimer = null }
}

/* ------------------------------------- direct endpoint response probes */

/**
 * `/v1/models` cannot measure load: the list is cheap and a gateway may answer
 * it from cache while the model queue is saturated. So for `direct` servers we
 * send one real, tiny generation every minute (`max_tokens: 1`, streamed) and
 * keep what a user would feel: time to the first SSE event (acceptance and
 * queueing) and time until the stream closes (acceptance + prefill + one
 * token). SSH servers are not probed here — they already report GPU load
 * through nvidia-smi.
 *
 * Cost: one request per server per minute, each producing one output token.
 */
const RESPONSE_PROBE_INTERVAL_MS = 60000
const RESPONSE_PROBE_TIMEOUT_MS = 30000
const RESPONSE_HISTORY_MAX_POINTS = 1440
const RESPONSE_HISTORY_WINDOWS = { '10m': 600000, '30m': 1800000, '1h': 3600000, '2h': 7200000 }

/** serverId -> newest-last [{ t, ttft, ms, ok, status, error? }]. */
const responseHistory = new Map()
const responseProbing = new Map()
let responseTimer = null
let responseFirstTimer = null

function recordResponse(serverId, point) {
  const points = responseHistory.get(serverId) ?? []
  points.push(point)
  while (points.length > RESPONSE_HISTORY_MAX_POINTS) points.shift()
  responseHistory.set(serverId, points)
  return point
}

function responseSeries(serverId, since) {
  return (responseHistory.get(serverId) ?? []).filter(point => point.t >= since)
}

/**
 * One streamed `max_tokens: 1` /messages request. The result never throws: a
 * failed probe is a data point (HTTP 429/503 means "busy", a timeout means
 * "stalled"), which is exactly what the trend chart needs to show.
 */
async function probeResponse(server) {
  if (server.enabled === false || server.connection !== 'direct') return null
  if (responseProbing.has(server.id)) return responseProbing.get(server.id)
  const run = (async () => {
    const started = Date.now()
    try {
      const baseURL = String(server.remoteBaseURL ?? '').replace(/\/+$/, '')
      if (!/^https?:\/\//i.test(baseURL)) throw new Error('Base URL 无效')
      const model = server.models[0]?.id
      if (typeof model !== 'string' || model === '') throw new Error('没有可用的模型 ID')
      const response = await fetch(baseURL + '/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': server.apiKey || 'local',
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: 1,
          stream: true,
          messages: [{ role: 'user', content: 'ping' }],
        }),
        signal: AbortSignal.timeout(RESPONSE_PROBE_TIMEOUT_MS),
      })
      if (!response.ok) {
        try { await response.body?.cancel?.() } catch { /* body already gone */ }
        return recordResponse(server.id, {
          t: Date.now(), ttft: null, ms: Date.now() - started, ok: false, status: response.status,
        })
      }
      let ttft = null
      if (response.body) {
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let seen = ''
        try {
          while (ttft === null) {
            const { value, done } = await reader.read()
            if (done) break
            seen += decoder.decode(value, { stream: true })
            // The first SSE frame lands when the endpoint accepted the request,
            // before the token is generated: that is the queueing signal.
            if (seen.includes('data:')) ttft = Date.now() - started
          }
        } finally {
          try { await reader.cancel() } catch { /* already closed */ }
        }
      }
      return recordResponse(server.id, {
        t: Date.now(), ttft, ms: Date.now() - started, ok: true, status: response.status,
      })
    } catch (error) {
      return recordResponse(server.id, {
        t: Date.now(), ttft: null, ms: Date.now() - started, ok: false, status: 0,
        error: error?.message ?? String(error),
      })
    }
  })().finally(() => responseProbing.delete(server.id))
  responseProbing.set(server.id, run)
  return run
}

function startResponseProber(intervalMs) {
  stopResponseProber()
  // 0 disables background sampling; the manual button still works.
  if (intervalMs === 0) return
  const ms = Number.isFinite(intervalMs) && intervalMs >= 5000 ? intervalMs : RESPONSE_PROBE_INTERVAL_MS
  const tick = () => {
    for (const server of store.servers) {
      if (server.enabled === false || server.connection !== 'direct') continue
      probeResponse(server).catch(() => {})
    }
  }
  responseFirstTimer = setTimeout(tick, 3000)
  if (typeof responseFirstTimer.unref === 'function') responseFirstTimer.unref()
  responseTimer = setInterval(tick, ms)
  if (typeof responseTimer.unref === 'function') responseTimer.unref()
}

function stopResponseProber() {
  if (responseFirstTimer !== null) { clearTimeout(responseFirstTimer); responseFirstTimer = null }
  if (responseTimer !== null) { clearInterval(responseTimer); responseTimer = null }
}

/* ------------------------------------------- successful connection history */

/**
 * Newest-first log of connections that actually reached the model endpoint.
 * Credentials are deliberately absent: an entry stores addressing data only,
 * so reconnecting still needs the saved secret (or a fresh password). Writes
 * are debounced and the list is capped; it lives next to servers.json.
 */
const history = []
const HISTORY_MAX = 50
let historyPersistDelayMs = 5000
const historyFile = () => path.join(dataDir, 'history.json')
let historyPersistTimer = null

function historyKey(server) {
  if (server.connection === 'ssh') {
    return ['ssh', server.sshHost, server.sshPort, server.sshUser, server.remotePort].join('|')
  }
  return ['direct', String(server.remoteBaseURL ?? '').replace(/\/+$/, '')].join('|')
}

function historyView() {
  return history.map(entry => ({ ...entry }))
}

async function loadHistory() {
  try {
    const raw = await fsp.readFile(historyFile(), 'utf8')
    const parsed = JSON.parse(raw)
    history.length = 0
    for (const entry of Array.isArray(parsed?.history) ? parsed.history : []) {
      if (entry !== null && typeof entry === 'object' && typeof entry.key === 'string') history.push(entry)
    }
    logBoth('loaded ' + history.length + ' history entr(ies)')
  } catch (error) {
    if (error && error.code !== 'ENOENT') logBoth('load history failed: ' + (error.message ?? error))
  }
}

async function persistHistory() {
  historyPersistTimer = null
  try {
    await ensureDir()
    const tmp = historyFile() + '.tmp'
    await fsp.writeFile(tmp, JSON.stringify({ version: 1, history }, null, 2), { mode: 0o600 })
    await fsp.rename(tmp, historyFile())
  } catch (error) {
    logBoth('persist history failed: ' + (error.message ?? error))
  }
}

function scheduleHistoryPersist() {
  if (historyPersistTimer !== null) return
  historyPersistTimer = setTimeout(() => { persistHistory().catch(() => {}) }, historyPersistDelayMs)
  if (typeof historyPersistTimer.unref === 'function') historyPersistTimer.unref()
}

function recordHistory(server, models) {
  const key = historyKey(server)
  const now = Date.now()
  const modelIds = Array.isArray(models) ? models.map(String) : []
  const index = history.findIndex(entry => entry.key === key)
  const entry = index >= 0 ? history.splice(index, 1)[0] : { key, firstOkAt: now, okCount: 0, models: [] }
  entry.serverId = server.id
  entry.label = serverName(server)
  entry.connection = server.connection
  entry.sshHost = server.sshHost ?? ''
  entry.sshPort = server.sshPort ?? 22
  entry.sshUser = server.sshUser ?? ''
  entry.remotePort = server.remotePort ?? 8001
  entry.remoteBaseURL = server.remoteBaseURL ?? ''
  entry.lastOkAt = now
  entry.okCount = Number(entry.okCount ?? 0) + 1
  if (modelIds.length > 0) entry.models = modelIds
  history.unshift(entry)
  while (history.length > HISTORY_MAX) history.pop()
  scheduleHistoryPersist()
  return entry
}

function tunnelView(id) {
  const state = tunnels.get(id)
  if (!state) return { status: 'idle' }
  return {
    status: state.status,
    baseURL: state.baseURL ?? null,
    localPort: state.localPort ?? null,
    error: state.error ?? null,
    since: state.since ?? null,
    drops: state.drops ?? 0,
    lastDropAt: state.lastDropAt ?? null,
    reconnecting: state.status === 'connecting' && typeof state.baseURL === 'string',
  }
}

/** One state record per server, kept for the whole plugin lifetime. */
function tunnelState(id) {
  let state = tunnels.get(id)
  if (state === undefined) {
    state = {
      status: 'idle',
      baseURL: null,
      localPort: null,
      error: null,
      since: null,
      drops: 0,
      lastDropAt: null,
      attempt: 0,
      client: null,
      localServer: null,
      remote: null,
      waiters: new Set(),
    }
    tunnels.set(id, state)
  }
  return state
}

function settleWaiters(state, error) {
  const waiters = Array.from(state.waiters)
  state.waiters.clear()
  for (const waiter of waiters) {
    if (waiter.timer !== undefined) clearTimeout(waiter.timer)
    if (error === undefined) waiter.resolve()
    else waiter.reject(error)
  }
}

/**
 * Resolve once the SSH link is ready again. Requests that arrive while the link
 * is down wait here instead of hitting a closed port (ECONNREFUSED).
 */
function waitForReady(id, timeoutMs) {
  const state = tunnelState(id)
  if (state.status === 'ready' && state.client !== null) return Promise.resolve()
  const limit = Math.max(0, Number(timeoutMs) || 0)
  return new Promise((resolve, reject) => {
    const waiter = { resolve, reject, timer: undefined }
    waiter.timer = setTimeout(() => {
      state.waiters.delete(waiter)
      reject(new Error('SSH 链路在 ' + limit + 'ms 内没有恢复（本地端口 ' + state.localPort + ' 仍在监听）'))
    }, limit)
    state.waiters.add(waiter)
  })
}

/**
 * Drop one server completely: SSH client, loopback listener and state. Used for
 * a deleted server and for dispose; closeTunnel keeps the listener alive.
 */
function releaseTunnel(id) {
  const timer = reconnectTimers.get(id)
  if (timer !== undefined) { clearTimeout(timer); reconnectTimers.delete(id) }
  const state = tunnels.get(id)
  if (state === undefined) return
  tunnels.delete(id)
  settleWaiters(state, new Error('tunnel released'))
  try { state.client?.end() } catch { /* already gone */ }
  try { state.localServer?.close() } catch { /* already closed */ }
  logBoth('tunnel ' + id + ' released (local port ' + (state.localPort ?? '—') + ' closed)')
}

/**
 * Stop the SSH link but keep the loopback listener: the local port and base URL
 * stay put across a flap, so the client never sees a refused connection.
 */
function closeTunnel(id) {
  const timer = reconnectTimers.get(id)
  if (timer !== undefined) { clearTimeout(timer); reconnectTimers.delete(id) }
  const state = tunnels.get(id)
  if (state === undefined) return
  settleWaiters(state, new Error('tunnel closed'))
  try { state.client?.end() } catch { /* already gone */ }
  state.client = null
  state.remote = null
  state.attempt = 0
  state.status = 'idle'
  state.error = null
  state.since = null
  logBoth('tunnel ' + id + ' closed: requested (local port ' + (state.localPort ?? '—') + ' kept)')
}

function closeAllTunnels() {
  for (const id of Array.from(tunnels.keys())) releaseTunnel(id)
  for (const timer of reconnectTimers.values()) clearTimeout(timer)
  reconnectTimers.clear()
}

function scheduleReconnect(id) {
  if (reconnectTimers.has(id)) return
  const server = findServer(id)
  if (server === undefined || server.enabled === false || server.connection !== 'ssh') return
  const state = tunnelState(id)
  state.attempt = (state.attempt ?? 0) + 1
  const base = Math.min(tunnelReconnectMaxMs, tunnelReconnectBaseMs * 2 ** (state.attempt - 1))
  const delay = Math.max(50, Math.round(base * (0.75 + Math.random() * 0.5)))
  const timer = setTimeout(() => {
    reconnectTimers.delete(id)
    const current = findServer(id)
    if (current === undefined || current.enabled === false || current.connection !== 'ssh') return
    ensureTunnel(current).catch(error => logBoth('reconnect ' + id + ' failed: ' + error.message))
  }, delay)
  if (typeof timer.unref === 'function') timer.unref()
  reconnectTimers.set(id, timer)
}

/**
 * Create the loopback listener that fronts the SSH link. It is created once per
 * server and outlives every SSH connection, so the base URL is stable.
 */
async function ensureLocalServer(server) {
  const state = tunnelState(server.id)
  if (state.localServer !== null) return state
  const desired = Number.isInteger(server.localPort) && server.localPort > 0 ? server.localPort : 0
  const listen = (port) => new Promise((resolve, reject) => {
    const listener = net.createServer(socket => acceptLocal(server.id, socket))
    const onError = (error) => { listener.removeListener('listening', onListening); reject(error) }
    const onListening = () => { listener.removeListener('error', onError); resolve(listener) }
    listener.once('error', onError)
    listener.once('listening', onListening)
    listener.listen(port, '127.0.0.1')
  })
  let listener
  try {
    listener = await listen(desired)
  } catch (error) {
    if (desired === 0) throw error
    logBoth('local port ' + desired + ' unavailable (' + (error.code ?? error.message)
      + '), falling back to an ephemeral port')
    listener = await listen(0)
  }
  listener.on('error', error => logBoth('local listener ' + server.id + ' error: ' + (error.message ?? error)))
  // Keep the listener out of the event-loop ref count: it lives as long as the
  // host process, but must not keep a headless test/tool run alive.
  if (typeof listener.unref === 'function') listener.unref()
  state.localServer = listener
  state.localPort = listener.address().port
  state.baseURL = 'http://127.0.0.1:' + state.localPort + '/v1'
  return state
}

/** Hold an incoming request until the link is up, then pipe it through. */
function acceptLocal(id, socket) {
  socket.on('error', () => { /* client vanished while queued */ })
  if (tunnels.get(id) === undefined) { socket.destroy(); return }
  socket.pause()
  kickTunnel(id)
  bridgeSocket(id, socket, Date.now() + tunnelQueueTimeoutMs, 0)
}

/**
 * Pipe one queued socket through the SSH link. The first forwardOut can still
 * fail on a half-dead link (the SSH transport reports "ready" for up to
 * keepaliveCountMax × keepaliveInterval after the tunnel went away), so a
 * failure marks the link dropped and retries once it is back.
 */
function bridgeSocket(id, socket, deadline, attempt) {
  const state = tunnels.get(id)
  if (state === undefined) { socket.destroy(); return }
  const remaining = deadline - Date.now()
  if (remaining <= 0 || attempt > 3) {
    logBoth('local request on ' + id + ' gave up: ' + (state.error ?? 'SSH 链路未就绪'))
    socket.destroy()
    return
  }
  waitForReady(id, remaining).then(() => {
    const client = state.client
    const remote = state.remote
    if (client === null || remote === null) { socket.destroy(); return }
    const retry = (error) => {
      markDropped(id, client, 'forward failed: ' + (error?.message ?? error))
      setTimeout(() => bridgeSocket(id, socket, deadline, attempt + 1), 100)
    }
    try {
      client.forwardOut('127.0.0.1', 0, remote.host, remote.port, (error, stream) => {
        if (error) { retry(error); return }
        stream.on('error', () => socket.destroy())
        socket.pipe(stream).pipe(socket)
        socket.resume()
      })
    } catch (error) {
      retry(error)
    }
  }).catch((error) => {
    logBoth('local request on ' + id + ' gave up: ' + error.message)
    socket.destroy()
  })
}

/**
 * Mark one SSH link dead (close, error, or a failed forward), keep the local
 * listener and the base URL, and schedule a fast reconnect.
 */
function markDropped(id, client, reason) {
  const state = tunnels.get(id)
  if (state === undefined || state.client !== client) return
  state.client = null
  state.remote = null
  state.status = 'connecting'
  state.error = reason
  state.drops += 1
  state.lastDropAt = Date.now()
  logBoth('tunnel ' + id + ' dropped: ' + reason
    + ' (local port ' + state.localPort + ' kept, reconnecting)')
  setHealth(id, { state: 'offline', error: reason, checkedAt: Date.now() })
  try { client.end() } catch { /* already gone */ }
  scheduleReconnect(id)
}

/** Start a connection attempt unless one is already running or the link is up. */
function kickTunnel(id) {
  const server = findServer(id)
  if (server === undefined || server.enabled === false || server.connection !== 'ssh') return
  const state = tunnels.get(id)
  if (state !== undefined && (state.status === 'ready' || state.promise !== undefined)) return
  ensureTunnel(server).catch(() => { /* status and health carry the reason */ })
}

/** Open the SSH link for one server; the loopback listener is created separately. */
async function openTunnel(server) {
  const state = await ensureLocalServer(server)
  const password = await getPassword(server.id)
  if (password === '') {
    throw new Error('服务器「' + serverName(server) + '」还没有保存 SSH 密码，请在上方设置页填写并保存')
  }
  state.status = 'connecting'
  state.since = Date.now()
  const generation = (state.generation ?? 0) + 1
  state.generation = generation
  const client = new Client()
  await new Promise((resolve, reject) => {
    let settled = false
    const fail = (error) => { if (!settled) { settled = true; reject(error) } }
    client.once('ready', () => { if (!settled) { settled = true; resolve() } })
    client.on('error', error => fail(new Error('SSH 连接失败：' + (error.message ?? error))))
    try {
      client.connect({
        host: server.sshHost,
        port: server.sshPort,
        username: server.sshUser,
        password,
        readyTimeout: 20000,
        keepaliveInterval: 15000,
        keepaliveCountMax: 3,
        tryKeyboard: false,
      })
    } catch (error) {
      fail(new Error('SSH 连接失败：' + (error.message ?? error)))
    }
  })
  logBoth('ssh ready ' + server.id + ' -> ' + server.sshHost + ':' + server.sshPort
    + ' (local ' + state.localPort + ')')

  if (state.generation !== generation) {
    // A newer attempt (password change, save, explicit reconnect) superseded us.
    try { client.end() } catch { /* already gone */ }
    throw new Error('SSH 连接已被更新的尝试取代')
  }
  state.client = client
  state.remote = { host: server.remoteHost, port: server.remotePort }
  state.status = 'ready'
  state.error = null
  state.since = Date.now()
  state.attempt = 0
  settleWaiters(state)

  const drop = (reason) => markDropped(server.id, client, reason)
  client.on('close', () => drop('ssh connection closed'))
  client.on('error', error => drop('ssh error: ' + (error.message ?? error)))

  return state.baseURL
}

/** Ensure the link is up and return the stable local base URL for this server. */
async function ensureTunnel(server) {
  const state = tunnelState(server.id)
  if (state.status === 'ready' && state.client !== null) return state.baseURL
  if (state.promise !== undefined) return state.promise
  // Register the in-flight promise synchronously: concurrent callers (a queued
  // request, the prober, a reconnect timer) must share one SSH handshake.
  const promise = (async () => {
    await ensureLocalServer(server)
    return openTunnel(server)
  })().catch(error => {
    state.error = error.message ?? String(error)
    // Missing credentials are terminal; anything else keeps retrying while the
    // listener queues requests.
    state.status = /还没有保存 SSH 密码/.test(state.error) ? 'error' : 'connecting'
    setHealth(server.id, { state: 'offline', error: state.error, checkedAt: Date.now() })
    if (state.status === 'connecting') scheduleReconnect(server.id)
    throw error
  }).finally(() => {
    if (state.promise === promise) delete state.promise
  })
  state.promise = promise
  return promise
}

/** Base URL of a server's Anthropic-compatible endpoint (tunnel or direct). */
async function baseURLOf(server) {
  if (server.connection === 'direct') {
    if (!/^https?:\/\//i.test(server.remoteBaseURL)) {
      throw new Error('服务器「' + serverName(server) + '」的 Base URL 无效')
    }
    return server.remoteBaseURL.replace(/\/+$/, '')
  }
  const state = await ensureLocalServer(server)
  if (state.status !== 'ready') kickTunnel(server.id)
  return state.baseURL
}

/* ------------------------------------------------------ Anthropic protocol */

function blocksToText(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks.map(block => {
    if (!block || typeof block !== 'object') return ''
    if (block.type === 'text') return block.text ?? ''
    if (block.type === 'reasoning') return ''
    if (block.type === 'image') return '[image]'
    if (block.type === 'file') return '[file]'
    return ''
  }).filter(Boolean).join('\n')
}

/**
 * DSH hands adapters an `ImageBlock` that carries only an attachment reference
 * (`{ type: 'image', attachment: ImageAttachmentRef }`); the bytes live in the
 * attachment store. This plugin used to read `block.source`, a field that only
 * exists on its own wire shape, so every image degraded to a text placeholder
 * before reaching the endpoint. Resolving here — asynchronously, before the
 * HTTP body is built — is the same route the built-in adapters take
 * (dsh-llm-deepseek/src/images.ts `readImageRequest` → base64).
 */
const IMAGE_MEDIA_FALLBACK = 'image/png'
const IMAGE_BYTES_FALLBACK = 4 * 1024 * 1024

function imageRequestTargetFor(ref) {
  return {
    width: Number.isSafeInteger(ref?.width) && ref.width > 0 ? ref.width : 1024,
    height: Number.isSafeInteger(ref?.height) && ref.height > 0 ? ref.height : 1024,
    maxBytes: Number.isSafeInteger(ref?.bytes) && ref.bytes > 0 ? ref.bytes : IMAGE_BYTES_FALLBACK,
  }
}

/** A visible statement that a picture was NOT sent — never a silent drop. */
function imagePlaceholder(ref, reason) {
  const id = typeof ref?.attachmentId === 'string' ? ref.attachmentId.slice(0, 12) : ''
  return '[image not sent: ' + reason + ']' + (id === '' ? '' : ' (attachment ' + id + ')')
}

async function resolveWireImages(messages, signal) {
  if (!Array.isArray(messages) || messages.length === 0) return messages
  const service = attachmentServiceOf()
  const versions = new Map()
  let changed = false
  const resolved = []
  for (const message of messages) {
    if (!message || typeof message !== 'object' || message.role !== 'user' || !Array.isArray(message.content)) {
      resolved.push(message)
      continue
    }
    let touched = false
    const content = []
    for (const block of message.content) {
      if (!block || typeof block !== 'object' || block.type !== 'image') {
        content.push(block)
        continue
      }
      touched = true
      const ref = block.attachment
      if (block.offloaded === true) {
        content.push({ type: 'text', text: imagePlaceholder(ref, 'dropped by context compaction') })
        continue
      }
      if (ref === undefined || ref === null || typeof ref.attachmentId !== 'string') {
        content.push({ type: 'text', text: imagePlaceholder(ref, 'no attachment reference') })
        continue
      }
      if (typeof service?.readImageRequest !== 'function') {
        // Never silent: an unresolvable store is the difference between "the
        // model cannot see this" and "the request was malformed".
        logBoth('image ' + ref.attachmentId + ' not sent: attachment service unavailable')
        content.push({ type: 'text', text: imagePlaceholder(ref, 'attachment service unavailable') })
        continue
      }
      try {
        // One read per attachment per request: the same picture can appear in
        // several history messages, and the wire body repeats each occurrence.
        let version = versions.get(ref.attachmentId)
        if (version === undefined) {
          version = await service.readImageRequest(ref, imageRequestTargetFor(ref), signal)
          versions.set(ref.attachmentId, version)
        }
        if (!(version?.data instanceof Uint8Array) || version.data.length === 0) {
          content.push({ type: 'text', text: imagePlaceholder(ref, 'empty image data') })
          continue
        }
        const mediaType = typeof version.mediaType === 'string' && version.mediaType !== ''
          ? version.mediaType
          : (typeof ref.mediaType === 'string' && ref.mediaType !== '' ? ref.mediaType : IMAGE_MEDIA_FALLBACK)
        content.push({
          type: 'image',
          source: { type: 'base64', media_type: mediaType, data: Buffer.from(version.data).toString('base64') },
        })
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        const detail = String(error?.message ?? error)
        logBoth('image ' + ref.attachmentId + ' resolve failed: ' + detail)
        content.push({ type: 'text', text: imagePlaceholder(ref, 'attachment unreadable: ' + detail.slice(0, 120)) })
      }
    }
    if (!touched) {
      resolved.push(message)
      continue
    }
    changed = true
    resolved.push({ ...message, content })
  }
  return changed ? resolved : messages
}

function safeJson(text, fallback) {
  if (typeof text !== 'string' || text.trim() === '') return fallback
  try { return JSON.parse(text) } catch { return fallback }
}

function pushMessage(list, role, content) {
  if (content.length === 0) return
  const last = list[list.length - 1]
  if (last && last.role === role) last.content.push(...content)
  else list.push({ role, content })
}

function buildMessages(options) {
  const messages = []
  for (const message of options.messages ?? []) {
    if (!message || typeof message !== 'object') continue
    if (message.role === 'system') continue
    if (message.role === 'developer') continue
    if (message.role === 'tool') {
      pushMessage(messages, 'user', [{
        type: 'tool_result',
        tool_use_id: String(message.toolCallId ?? ''),
        content: blocksToText(message.content) || '(no output)',
        ...(message.isError === true ? { is_error: true } : {}),
      }])
      continue
    }
    const parts = []
    for (const block of message.content ?? []) {
      if (!block || typeof block !== 'object') continue
      if (message.role === 'user') {
        if (block.type === 'text' && block.text) parts.push({ type: 'text', text: block.text })
        else if (block.type === 'image') {
          const src = block.source
          if (src && typeof src === 'object' && typeof src.data === 'string' && src.data !== '') {
            parts.push({
              type: 'image',
              source: {
                type: 'base64',
                media_type: src.media_type || src.mediaType || 'image/png',
                data: src.data,
              },
            })
          } else {
            parts.push({ type: 'text', text: imagePlaceholder(block.attachment, 'bytes unavailable on this turn') })
          }
        }
        else if (block.type === 'file') parts.push({ type: 'text', text: '[file omitted: text-only model]' })
      } else if (message.role === 'assistant') {
        if (block.type === 'reasoning' && block.text) parts.push({ type: 'thinking', thinking: block.text })
        if (block.type === 'text' && block.text) parts.push({ type: 'text', text: block.text })
        else if (block.type === 'tool-call') {
          parts.push({ type: 'tool_use', id: String(block.id ?? ''), name: block.name ?? '', input: safeJson(block.arguments, {}) })
        }
      }
    }
    pushMessage(messages, message.role === 'assistant' ? 'assistant' : 'user', parts)
  }
  return messages
}

function buildSystem(server, options) {
  const parts = []
  if (typeof options.system === 'string' && options.system.trim() !== '') parts.push(options.system)
  for (const message of options.messages ?? []) {
    if (message && message.role === 'system') {
      const text = blocksToText(message.content)
      if (text !== '') parts.push(text)
    }
  }
  const suffix = typeof server.systemSuffix === 'string' ? server.systemSuffix : ''
  if (suffix.trim() !== '') parts.push(suffix)
  return parts.join('\n\n')
}

function buildBody(server, options) {
  const wireModel = requestModel(server, options)
  const entry = server.models.find(model => model.id === wireModel) ?? server.models[0]
  const body = {
    model: wireModel,
    max_tokens: options.maxTokens ?? entry?.maxTokens ?? server.maxTokens,
    stream: true,
    messages: buildMessages(options),
  }
  const system = buildSystem(server, options)
  if (system !== '') body.system = system
  if (typeof server.temperature === 'number') body.temperature = options.temperature ?? server.temperature
  if (server.thinkingMode === 'enabled') {
    const budget = resolveThinkingBudget(server, body.max_tokens)
    if (budget > 0) body.thinking = { type: 'enabled', budget_tokens: budget }
  } else if (server.thinkingMode === 'disabled') {
    body.thinking = { type: 'disabled' }
  }
  if (Array.isArray(options.stop) && options.stop.length > 0) body.stop_sequences = options.stop
  if (Array.isArray(options.tools) && options.tools.length > 0) {
    body.tools = options.tools.map(tool => ({
      name: tool.name,
      description: tool.description ?? '',
      input_schema: tool.parameters ?? { type: 'object', properties: {} },
    }))
  }
  return body
}

/**
 * The id to put on the wire. A session remembers (provider, model) forever, so
 * after a rename it can keep sending the old id; on a server with exactly one
 * configured model there is no ambiguity, and its only model answers instead of
 * the endpoint rejecting the stale name. Logged once per call, cheap.
 */
function requestModel(server, options) {
  const models = server.models
  const wanted = typeof options.model === 'string' ? options.model : ''
  if (wanted !== '' && models.some(model => model.id === wanted)) return wanted
  const only = models.length === 1 ? models[0].id : ''
  if (only !== '' && wanted !== '' && wanted !== only) {
    logEvent('model alias on ' + server.id + ': ' + wanted + ' -> ' + only)
    return only
  }
  return wanted !== '' ? wanted : (models[0]?.id ?? '')
}

function finishReason(stopReason) {
  switch (stopReason) {
    case 'max_tokens': return { kind: 'max-tokens' }
    case 'tool_use': return { kind: 'tool-calls' }
    default: return { kind: 'stop' }
  }
}

function endpointOf(server, baseURL) {
  const host = server.connection === 'ssh' ? '127.0.0.1 (SSH 隧道)' : server.remoteBaseURL
  return host + ' · ' + baseURL
}

/**
 * Turn a transport-level failure into something true about its cause. A 404
 * from the endpoint means "this model name does not exist here", which is a
 * configuration mismatch, not a dead SSH tunnel — the old blanket wording sent
 * people to check ports and passwords for a problem one field always fixes.
 */
function describeCallError(server, options, error, baseURL) {
  const status = typeof error?.status === 'number' ? error.status : null
  const detail = String(error?.message ?? error)
  const notFound = status === 404 || /does not exist|model_not_found|unknown model|no such model/i.test(detail)
  if (notFound) {
    const wanted = typeof options.model === 'string' && options.model !== ''
      ? options.model
      : (server.models[0]?.id ?? '')
    const served = healthView(server.id).models
    return new Error('模型名不匹配：请求的「' + wanted + '」在「' + serverName(server) + '」端点不存在'
      + (served.length > 0 ? '，远端实际提供：' + served.join(', ') : '')
      + '（' + baseURL + '）。请把该服务器的模型 ID 改成远端 /v1/models 里的名字，状态页有「同步模型名」。')
  }
  const hint = server.connection === 'ssh'
    ? '。请检查服务器上模型服务是否在跑、端口是否正确、SSH 密码是否有效。'
    : '。请检查 Base URL 与 API Key。'
  return new Error('连不上「' + serverName(server) + '」的模型端点 ' + endpointOf(server, baseURL) + '：' + detail + hint)
}

async function openStream(server, baseURL, options) {
  const response = await fetch(baseURL + '/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': server.apiKey || 'local',
      'anthropic-version': '2023-06-01',
      'user-agent': USER_AGENT,
    },
    body: JSON.stringify(buildBody(server, options)),
    signal: options.signal,
  })
  if (!response.ok || response.body === null) {
    const detail = await response.text().catch(() => '')
    const error = new Error('远程模型 HTTP ' + response.status + ' ' + detail.slice(0, 800))
    error.status = response.status
    throw error
  }
  return response
}

async function* streamServer(server, options) {
  // Attachments are read before the body is built: the wire shape is base64 and
  // the store lookup is async (and may re-encode for the requested target).
  const messages = await resolveWireImages(options.messages, options.signal)
  if (messages !== options.messages) options = { ...options, messages }
  let baseURL = await baseURLOf(server)
  let response = null
  for (let attempt = 1; attempt <= 3 && response === null; attempt += 1) {
    try {
      response = await openStream(server, baseURL, options)
    } catch (error) {
      if (error && error.name === 'AbortError') throw error
      const message = String(error?.message ?? error)
      const retryable = typeof error?.status !== 'number'
        || error.status === 502 || error.status === 503 || error.status === 504
        || /ECONNREFUSED|ECONNRESET|EPIPE|socket hang up/i.test(message)
      if (attempt === 3 || server.connection !== 'ssh' || !retryable) {
        throw describeCallError(server, options, error, baseURL)
      }
      logBoth('request to ' + server.id + ' failed (' + message + '); waiting for the link')
      // The listener stays up across a flap, so waiting for the link (instead
      // of tearing the tunnel down) usually recovers within a second or two.
      await waitForReady(server.id, tunnelRetryWaitMs).catch(() => {})
      kickTunnel(server.id)
      baseURL = await baseURLOf(server)
    }
  }

  const decoder = new TextDecoder()
  let buffer = ''
  const blocks = new Map()
  let usage = null
  let stopReason = null

  const handle = (event) => {
    const out = []
    switch (event.type) {
      case 'message_start': {
        const u = event.message?.usage
        if (u) usage = { inputTokens: Number(u.input_tokens) || 0, outputTokens: Number(u.output_tokens) || 0 }
        break
      }
      case 'content_block_start': {
        const index = event.index
        const block = event.content_block ?? {}
        if (block.type === 'text') {
          blocks.set(index, { kind: 'text', text: '' })
          out.push({ type: 'block-start', index, blockType: 'text' })
        } else if (block.type === 'thinking') {
          blocks.set(index, { kind: 'reasoning', text: '' })
          out.push({ type: 'block-start', index, blockType: 'reasoning' })
        } else if (block.type === 'tool_use') {
          blocks.set(index, { kind: 'tool-call', id: String(block.id ?? ''), name: block.name ?? '', json: '' })
          out.push({ type: 'block-start', index, blockType: 'tool-call' })
        }
        break
      }
      case 'content_block_delta': {
        const index = event.index
        const state = blocks.get(index)
        const delta = event.delta ?? {}
        if (!state) break
        if (delta.type === 'text_delta' && state.kind === 'text') {
          state.text += delta.text ?? ''
          out.push({ type: 'text-delta', index, text: delta.text ?? '' })
        } else if (delta.type === 'thinking_delta' && state.kind === 'reasoning') {
          state.text += delta.thinking ?? ''
          out.push({ type: 'reasoning-delta', index, text: delta.thinking ?? '' })
        } else if (delta.type === 'input_json_delta' && state.kind === 'tool-call') {
          state.json += delta.partial_json ?? ''
          out.push({
            type: 'tool-call-delta',
            index,
            id: state.id,
            name: state.name,
            argumentsDelta: delta.partial_json ?? '',
          })
        }
        break
      }
      case 'content_block_stop': {
        const index = event.index
        const state = blocks.get(index)
        if (!state) break
        blocks.delete(index)
        if (state.kind === 'text') out.push({ type: 'block-end', index, block: { type: 'text', text: state.text } })
        else if (state.kind === 'reasoning') out.push({ type: 'block-end', index, block: { type: 'reasoning', text: state.text } })
        else out.push({
          type: 'block-end',
          index,
          block: { type: 'tool-call', id: state.id, name: state.name, arguments: state.json === '' ? '{}' : state.json },
        })
        break
      }
      case 'message_delta': {
        const u = event.usage
        if (u) {
          usage = usage ?? { inputTokens: 0, outputTokens: 0 }
          if (Number.isFinite(u.output_tokens)) usage.outputTokens = Number(u.output_tokens)
          if (Number.isFinite(u.input_tokens) && u.input_tokens > 0) usage.inputTokens = Number(u.input_tokens)
        }
        if (typeof event.delta?.stop_reason === 'string') stopReason = event.delta.stop_reason
        break
      }
      case 'error': {
        throw new Error('远程模型返回错误：' + (event.error?.message ?? 'provider error'))
      }
      default:
        break
    }
    return out
  }

  let finished = false
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true })
    let split
    while ((split = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, split)
      buffer = buffer.slice(split + 2)
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (payload === '' || payload === '[DONE]') continue
        let event
        try { event = JSON.parse(payload) } catch { continue }
        for (const out of handle(event)) yield out
        if (event.type === 'message_stop' && !finished) {
          finished = true
          if (usage) {
            yield {
              type: 'usage',
              usage: {
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                totalTokens: usage.inputTokens + usage.outputTokens,
              },
            }
          }
          yield { type: 'finish', reason: finishReason(stopReason) }
        }
      }
    }
  }
  if (!finished) {
    if (usage) {
      yield {
        type: 'usage',
        usage: {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          totalTokens: usage.inputTokens + usage.outputTokens,
        },
      }
    }
    yield { type: 'finish', reason: finishReason(stopReason) }
  }
}

/* --------------------------------------------------------------- adapters */

const registered = new Set()
/** server id -> the `registerAdapter()` handle, kept so a rename can refresh
 *  the provider metadata (the LLM registry snapshots `providerInfo()` once). */
const registrationHandles = new Map()

function createAdapter(serverId) {
  const current = () => findServer(serverId)

  const resolveModel = async (provider, model) => {
    const server = current()
    if (server === undefined) throw new Error('远程模型服务器已被删除：' + serverId)
    const entry = server.models.find(item => item.id === model) ?? server.models[0]
    return {
      provider,
      id: model,
      name: modelDisplayName(server, model),
      context: { contextWindow: entry.contextWindow },
      defaultMaxTokens: entry.maxTokens,
      // Declared so DSH stops treating this route as text-only: without it the
      // image gate is skipped but the route also never advertises vision, and
      // images are converted to base64 here (see resolveWireImages).
      inputModalities: ['text', 'image'],
    }
  }

  return {
    providerInfo(provider) {
      const server = current()
      return { id: provider, name: server === undefined ? provider : serverName(server) }
    },
    providerRetryPolicy() { return undefined },
    imageRequestPricing() { return undefined },
    imageRequestTarget(_provider, _model, image) {
      return imageRequestTargetFor(image)
    },
    async listModels(provider) {
      const server = current()
      if (server === undefined) return []
      return server.models.map(entry => ({
        provider,
        id: entry.id,
        name: modelDisplayName(server, entry.id),
        // Mirrors resolveModel so the model picker can show image input.
        inputModalities: ['text', 'image'],
      }))
    },
    resolveModel(provider, model) { return resolveModel(provider, model) },
    async prepareCall(provider, model, signal) {
      if (signal?.aborted === true) throw new Error('aborted')
      return { model: await resolveModel(provider, model), stream: options => streamServer(current(), options) }
    },
    stream(options) {
      const server = current()
      if (server === undefined) throw new Error('远程模型服务器已被删除：' + serverId)
      return streamServer(server, options)
    },
  }
}

function registerServer(server) {
  if (registered.has(server.id)) return
  try {
    const handle = llmService?.registerAdapter([PROVIDER_PREFIX + server.id], createAdapter(server.id))
    if (handle !== undefined && handle !== null) registrationHandles.set(server.id, handle)
  } catch (error) {
    logBoth('register provider ' + PROVIDER_PREFIX + server.id + ' failed: ' + (error?.message ?? error))
    return
  }
  registered.add(server.id)
  logBoth('registered provider ' + PROVIDER_PREFIX + server.id)
}

/**
 * Withdraw one provider from the LLM registry. The registration handle returned by
 * `registerAdapter()` *is* its disposer, and disposing removes the routes and emits
 * `llm/adapters-updated`, so a deleted (or disabled) server disappears from the
 * model selector instead of lingering there as a dead entry that fails on call.
 */
function releaseServer(serverId) {
  const handle = registrationHandles.get(serverId)
  registrationHandles.delete(serverId)
  registered.delete(serverId)
  if (typeof handle !== 'function') return
  try {
    handle()
    logBoth('released provider ' + PROVIDER_PREFIX + serverId)
  } catch (error) {
    logBoth('release provider ' + PROVIDER_PREFIX + serverId + ' failed: ' + (error?.message ?? error))
  }
}

/**
 * Announce display-name changes for one provider. The LLM registry snapshots
 * `providerInfo()` at registration time, so the model selector would keep the
 * old provider group name; `handle.replace()` re-reads that metadata (and
 * republishes `llm/adapters-updated`), while `llm/models-updated` tells every
 * resident catalog to refetch model names immediately.
 */
function refreshProviderDisplay(serverId) {
  const provider = PROVIDER_PREFIX + serverId
  const handle = registrationHandles.get(serverId)
  if (handle !== undefined && handle !== null && typeof handle.replace === 'function') {
    try {
      handle.replace([provider])
    } catch (error) {
      logBoth('refresh provider ' + provider + ' failed: ' + (error?.message ?? error))
    }
  }
  try {
    eventCtx?.emit?.('llm/models-updated', provider)
  } catch (error) {
    logBoth('announce models-updated for ' + provider + ' failed: ' + (error?.message ?? error))
  }
}

let ctxRef = null
/** Root context for publishing display-change events (see refreshProviderDisplay). */
let eventCtx = null

// Cordis 4.0.0-rc.12 (shipped in DSH 0.2.2-rc.2) removed the `ctx.root`
// property: the root context is reachable only through the `Context.root`
// symbol, and reading `ctx.root` on a live context proxy throws
// `cannot get property "root" without inject`. Plain JavaScript reads the same
// symbol via Symbol.for('cordis.root'). The property branch keeps plain-object
// contexts working (the plugin's own tests pass a `{ root: ... }` literal, and
// older DSH releases only had the property).
const ROOT_CONTEXT = Symbol.for('cordis.root')

function rootContextOf(ctx) {
  if (ctx === null || typeof ctx !== 'object') return null
  const viaSymbol = ctx[ROOT_CONTEXT]
  if (viaSymbol !== null && viaSymbol !== undefined) return viaSymbol
  try {
    return ctx.root ?? ctx
  } catch {
    return null
  }
}

// Resolved once per apply: a Cordis context proxy throws "inactive context"
// after its fiber is disposed, while the underlying service object stays
// usable for the lifetime of the app (the HTTP route outlives the fiber that
// registered it if a reload happens).
function serviceOf(ctx, name) {
  try {
    const root = rootContextOf(ctx)
    if (root === null || root === undefined) return null
    const value = root[name]
    return value ?? null
  } catch {
    return null
  }
}

let llmService = null
let connectionService = null
// Attachment store, resolved lazily: the service may already be live when
// `apply` runs, but the model adapter outlives that call and must keep working
// across a route reload, so nothing is cached until the first image arrives.
let attachmentService = null

function attachmentServiceOf() {
  if (attachmentService === null) attachmentService = serviceOf(ctxRef, 'attachments')
  return attachmentService
}

/* ---------------------------------------- dsh-context measured model speeds */
// The dsh-context plugin ("Context Insights") keeps a per-session overview
// cache under ~/.dsh/storages/dsh-context/overview-cache.v3/ (shard-*.json).
// Each session entry records the model id DSH sent in its requests plus the
// aggregated decode timing (contextTimeline.timing.speedMs / .speedTokens).
// Summing those per model id yields the real measured tokens/sec for every
// model that has ever run in this installation — including the remote models
// this plugin registers — so the sidebar can show measured speed without a
// manual value.
const SPEED_TTL_MS = 60 * 1000
let speedCache = { at: 0, data: {} }
let speedRefreshing = false

function contextStorageRoot() {
  const override = process.env.DSH_REMOTE_MODEL_CONTEXT_STORAGE
  if (typeof override === 'string' && override.trim() !== '') return override.trim()
  return path.join(os.homedir(), '.dsh', 'storages', 'dsh-context', 'overview-cache.v3')
}

/** Aggregate dsh-context per-session decode timing into measured tokens/sec
 *  per model id. Returns { [lowerModelId]: { tps, sessions } }. Synchronous;
 *  callers cache the result (see refreshSpeeds). */
export function readModelSpeeds(root) {
  const dir = typeof root === 'string' && root !== '' ? root : contextStorageRoot()
  let files
  try { files = readdirSync(dir) } catch { return {} }
  const buckets = {}
  for (const file of files) {
    if (!file.startsWith('shard-') || !file.endsWith('.json')) continue
    let shard
    try { shard = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) } catch { continue }
    const sessions = shard?.sessions
    if (sessions === null || typeof sessions !== 'object') continue
    for (const entry of Object.values(sessions)) {
      const timeline = entry?.materialization?.values?.contextTimeline
      const model = typeof timeline?.model === 'string' ? timeline.model.trim() : ''
      const ms = Number(timeline?.timing?.speedMs)
      const tokens = Number(timeline?.timing?.speedTokens)
      if (model === '' || !Number.isFinite(ms) || ms <= 0
        || !Number.isFinite(tokens) || tokens <= 0) continue
      const bucket = buckets[model.toLowerCase()] ??= { ms: 0, tokens: 0, sessions: 0 }
      bucket.ms += ms
      bucket.tokens += tokens
      bucket.sessions += 1
    }
  }
  const out = {}
  for (const [model, bucket] of Object.entries(buckets)) {
    out[model] = {
      tps: Math.round((bucket.tokens / (bucket.ms / 1000)) * 10) / 10,
      sessions: bucket.sessions,
    }
  }
  return out
}

function refreshSpeeds() {
  if (speedRefreshing) return
  speedRefreshing = true
  setImmediate(() => {
    try {
      speedCache = { at: Date.now(), data: readModelSpeeds() }
    } catch {
      speedCache = { at: Date.now(), data: speedCache.data }
    } finally {
      speedRefreshing = false
    }
  })
}

/** Cached view for /state; kicks off a background refresh when stale. */
function speedView() {
  if (Date.now() - speedCache.at >= SPEED_TTL_MS) refreshSpeeds()
  return speedCache.data
}

/* ------------------------------------------------------- GPU load monitor */
// Ported from the dsh-gpu-dashboard plugin (now retired): a live load
// dashboard for the lab's GPU servers (RTX 4090s running llama.cpp). The server
// list is derived from the model-provider configuration in servers.json: every
// enabled SSH server contributes its remote port, so adding a server in the
// settings adds it to the monitor after a reload with no code change.
//
// The host keeps ONE long-lived SSH connection per server and reuses it for
// every poll (0.3.2). A poll runs a single compound command that collects the
// nvidia-smi GPU table, compute-apps, llama-server processes and each
// endpoint's /slots, so the port -> PID -> GPU UUID -> card mapping needs no
// extra login. Password auth comes from the server's stored secret.

// The poll period. Each cycle is anchored to its start time, so a fast cycle
// (the normal case now that the connection is reused) really does run every
// 5 s instead of drifting to 5 s + handshake time.
const GPU_POLL_MS = 5000
// The lab's sshd needs 0.9-4.1 s to finish the banner + key exchange; 8 s sat
// right on that edge, so a slow handshake turned the lamp red. The connection
// is now reused, so this cost is paid once per session instead of every 5 s.
const GPU_SSH_TIMEOUT_MS = 15000
const GPU_EXEC_TIMEOUT_MS = 10000
const GPU_KEEPALIVE_MS = 10000
const GPU_CURL_TIMEOUT_S = 3

// Test seam: `apply(ctx, { gpuExec })` replaces the SSH transport with canned
// output, so the sampler's parsing/mapping can be exercised without a host.
let gpuExecOverride = null

// Fallback SSH credentials used only when a monitored server entry carries no
// sshUser / sshPort of its own (defensive; normalised servers always do).
const GPU_SSH_USER = 'user'
const GPU_SSH_PORT = 22

/**
 * Derive the GPU-monitor server list from the model-provider configuration
 * (store.servers) instead of a hardcoded list. Every SSH-connected server is
 * grouped by its SSH host, and each host carries the ports (with the model name
 * and display label of the server that owns each port). This is what lets the
 * monitor track ALL remote models automatically — add a server in the settings
 * and it shows up after a reload, with no code change.
 *
 * A label belongs to a PORT, not to the host: one physical host can run several
 * logical servers (e.g. 124:8001 qwen38 and 124:8004 qwen4), and a host-level
 * label made the qwen4 label leak onto the qwen38 cards.
 *
 * direct-connection servers are skipped: the monitor samples over SSH, so there
 * is nothing to SSH into for them. Disabled servers are also skipped.
 *
 * Returns [{ host, label, sshUser, sshPort, ports: [{ port, model, label, serverId }] }]
 */
function deriveGpuServers() {
  const byHost = new Map()
  for (const server of store.servers) {
    if (!server.enabled) continue
    if (server.connection !== 'ssh') continue
    if (server.sshHost === '' || server.sshUser === '') continue
    let entry = byHost.get(server.sshHost)
    if (!entry) {
      entry = { host: server.sshHost, label: null, sshUser: server.sshUser, sshPort: server.sshPort, ports: {} }
      byHost.set(server.sshHost, entry)
    }
    const port = server.remotePort
    if (!(port in entry.ports)) {
      const label = portLabel(server)
      // The GPU sampler curls this host's endpoints directly; endpoints that
      // require auth (e.g. strata) reject unauthenticated /slots + /props.
      // Reuse the same key the model connection sends (default 'local').
      entry.ports[port] = { port, model: firstModelName(server), label, serverId: server.id, apiKey: server.apiKey || 'local' }
      if (entry.label === null) entry.label = label
    }
  }
  const result = []
  for (const entry of byHost.values()) {
    const ports = Object.values(entry.ports).sort((a, b) => a.port - b.port)
    result.push({
      host: entry.host,
      label: entry.label || entry.host,
      sshUser: entry.sshUser,
      sshPort: entry.sshPort,
      ports,
    })
  }
  return result
}

/** The server's own display label, used per port (falls back to host:port). */
function portLabel(server) {
  return server.label || server.sshHost + ':' + server.remotePort
}

function firstModelName(server) {
  const m = Array.isArray(server.models) && server.models.length > 0 ? server.models[0] : null
  return (m && typeof m === 'object' && m.id) ? m.id : 'remote-model'
}

// Ring buffer of per-model samples for the trend charts: one point per poll
// (5 s). 1440 points = 2 h. Point shape: { t, v (VRAM %), u (GPU util %), s }.
const GPU_HISTORY_MAX_POINTS = 1440
const GPU_HISTORY_WINDOWS = { '10m': 600000, '30m': 1800000, '1h': 3600000, '2h': 7200000 }
const gpuHistory = new Map()

function pushGpuHistory(server, model) {
  // The key carries the GPU index as well as the port: one llama-server process
  // can own several GPUs, and keying only by host:port made the later GPU's
  // sample overwrite the earlier one.
  const key = gpuSeriesKey(server.host, model.port, model.gpu)
  const gpu = model.gpu
  const point = {
    t: Date.now(),
    v: gpu && gpu.totalMiB > 0 ? Math.round((gpu.usedMiB / gpu.totalMiB) * 100) : null,
    u: gpu && Number.isFinite(gpu.utilPct) ? gpu.utilPct : null,
    s: model.state,
  }
  const arr = gpuHistory.get(key) ?? []
  arr.push(point)
  while (arr.length > GPU_HISTORY_MAX_POINTS) arr.shift()
  gpuHistory.set(key, arr)
}

/** History/series key: "host:port:gpuIndex" ("x" when no GPU is mapped). */
function gpuSeriesKey(host, port, gpu) {
  return host + ':' + port + ':' + (gpu && Number.isFinite(gpu.index) ? gpu.index : 'x')
}

// Disk persistence for the trend history: a plugin reload or DSH restart
// re-evaluates this module, which would otherwise wipe the in-memory ring
// buffers. The file keeps up to the 2 h span so the sidebar can show data
// from before the last restart.
const gpuHistoryFile = () => path.join(dataDir, 'gpu-history.json')
const GPU_HISTORY_SPAN_MS = GPU_HISTORY_WINDOWS['2h']

async function loadGpuHistory() {
  let raw
  try {
    raw = await fsp.readFile(gpuHistoryFile(), 'utf8')
  } catch (error) {
    if (error && error.code !== 'ENOENT') logBoth('gpu history load failed: ' + (error.message ?? error))
    return
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return // corrupt file: start fresh
  }
  if (parsed === null || typeof parsed !== 'object') return
  const data = (parsed.series !== null && typeof parsed.series === 'object') ? parsed.series : parsed
  const since = Date.now() - GPU_HISTORY_SPAN_MS
  gpuHistory.clear()
  for (const [key, points] of Object.entries(data)) {
    // Legacy "host:port" keys predate per-GPU series: they cannot be attributed
    // to one card, so drop them instead of reviving them as a phony series.
    if (key.split(':').length < 3) continue
    if (!Array.isArray(points)) continue
    const fresh = points
      .filter((p) => p !== null && typeof p === 'object' && Number.isFinite(p.t) && p.t >= since)
      .slice(-GPU_HISTORY_MAX_POINTS)
    if (fresh.length > 0) gpuHistory.set(key, fresh)
  }
}

async function saveGpuHistory() {
  try {
    await ensureDir()
    const payload = {}
    for (const [key, points] of gpuHistory) {
      if (Array.isArray(points) && points.length > 0) payload[key] = points
    }
    const tmp = gpuHistoryFile() + '.tmp'
    await fsp.writeFile(tmp, JSON.stringify({ version: 1, series: payload }), { mode: 0o600 })
    await fsp.rename(tmp, gpuHistoryFile())
  } catch (error) {
    logBoth('gpu history save failed: ' + (error.message ?? error))
  }
}

/** Quote a value for safe embedding in a single-quoted shell string. */
function shq(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'"
}

function gpuRemoteCommand(ports) {
  // NOTE: the ## markers must be quoted — an unquoted # starts a bash comment
  // and swallows the rest of the line.
  const parts = [
    'echo "##GPU"',
    'nvidia-smi --query-gpu=index,name,memory.used,memory.total,utilization.gpu,gpu_uuid --format=csv,noheader 2>&1',
    'echo "##APP"',
    'nvidia-smi --query-compute-apps=pid,gpu_uuid,used_memory --format=csv,noheader 2>&1',
    'echo "##PROC"',
    // Full process tree (pid, ppid, args), not just llama-server: the GPU
    // process is often a CHILD of the process that owns --port (strata.py
    // serve -> strata-glimmer, llama_on_demand -> llama-server), so the
    // sampler walks descendants below. -ww keeps long args on one line.
    'ps -ww -eo pid,ppid,args',
  ]
  for (const p of ports) {
    // The trailing `echo` forces a newline: /slots JSON has none, and without
    // it the next ## marker glues onto the JSON line and breaks parsing.
    // The x-api-key header (same default 'local' as the model connection)
    // lets endpoints that require auth (e.g. strata) answer /slots + /props;
    // llama.cpp and vLLM ignore the header.
    const key = p.apiKey || 'local'
    const auth = '-H ' + shq('x-api-key: ' + key)
    parts.push('echo "##S' + p.port + '"', 'curl -s -m ' + GPU_CURL_TIMEOUT_S + ' ' + auth + ' http://127.0.0.1:' + p.port + '/slots 2>/dev/null', 'echo')
    // /props tells standby apart from a genuinely idle endpoint: an on-demand
    // wrapper answers /slots with [] while its backend is unloaded, and its
    // /props reports is_sleeping=true.
    parts.push('echo "##P' + p.port + '"', 'curl -s -m ' + GPU_CURL_TIMEOUT_S + ' ' + auth + ' http://127.0.0.1:' + p.port + '/props 2>/dev/null', 'echo')
  }
  return parts.join('; ')
}

/* SSH connection reuse ---------------------------------------------------
   Until 0.3.2 every poll opened a fresh connection per server. With sshd
   taking 1-4 s for the handshake and an 8 s readyTimeout, a busy or slow host
   regularly "failed" a poll while its GPUs were perfectly idle, and the
   failure was painted as a red GPU fault. Keep one connection per host alive
   and reconnect only after a real failure. */
const gpuConnections = new Map() // host -> { conn, since }
const gpuConnecting = new Map() // host -> Promise<{ conn } | { error }>

function dropGpuConnection(host, conn) {
  const entry = gpuConnections.get(host)
  if (!entry || (conn && entry.conn !== conn)) return
  gpuConnections.delete(host)
  try {
    conn.end()
  } catch {
    /* already closed */
  }
}

function openGpuConnection(host, sshConfig) {
  // sshConfig: { username, port, password } resolved from the derived server
  // entries (per-host). Falls back to the module defaults when a host carries
  // no explicit credentials.
  const port = (sshConfig && sshConfig.port) || GPU_SSH_PORT
  const username = (sshConfig && sshConfig.username) || GPU_SSH_USER
  const password = sshConfig ? sshConfig.password : ''
  return new Promise((resolve) => {
    const conn = new Client()
    let settled = false
    let timer = null
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) {
        dropGpuConnection(host, conn)
        resolve({ error })
      } else {
        gpuConnections.set(host, { conn, since: Date.now() })
        resolve({ conn })
      }
    }
    timer = setTimeout(() => finish('SSH handshake timeout'), GPU_SSH_TIMEOUT_MS)
    if (typeof timer.unref === 'function') timer.unref()
    conn
      .on('ready', () => finish(null))
      .on('error', (e) => finish(e.message))
      .on('close', () => dropGpuConnection(host, conn))
      .connect({
        host,
        port,
        username,
        password,
        readyTimeout: GPU_SSH_TIMEOUT_MS,
        keepaliveInterval: GPU_KEEPALIVE_MS,
        keepaliveCountMax: 3,
      })
  })
}

// One connection attempt per host at a time: a second caller joins the
// in-flight handshake instead of racing another one against the same sshd.
function acquireGpuConnection(host, sshConfig) {
  const cached = gpuConnections.get(host)
  if (cached) return Promise.resolve({ conn: cached.conn })
  const pending = gpuConnecting.get(host)
  if (pending) return pending
  const attempt = openGpuConnection(host, sshConfig).finally(() => gpuConnecting.delete(host))
  gpuConnecting.set(host, attempt)
  return attempt
}

function execOnGpuConnection(conn, cmd) {
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    timer = setTimeout(() => finish({ ok: false, error: 'SSH exec timeout' }), GPU_EXEC_TIMEOUT_MS)
    if (typeof timer.unref === 'function') timer.unref()
    conn.exec(cmd, (err, stream) => {
      if (err) return finish({ ok: false, error: err.message })
      let out = ''
      stream.on('data', (d) => { out += d })
      stream.stderr.on('data', (d) => { out += d })
      stream.on('close', () => finish({ ok: true, out }))
      stream.on('error', (e) => finish({ ok: false, error: e.message }))
    })
  })
}

// Run ONE command over SSH on the reused connection. A failed exec drops the
// connection (its state is unknown) and retries once on a fresh one; an auth
// failure is not retried because it would fail exactly the same way.
async function gpuSshExec(host, cmd, sshConfig) {
  let lastError = 'SSH failed'
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const got = await acquireGpuConnection(host, sshConfig)
    if (!got.conn) {
      lastError = got.error ?? 'SSH connect failed'
      if (/authentication/i.test(lastError)) break
      continue
    }
    const result = await execOnGpuConnection(got.conn, cmd)
    if (result.ok) return result
    lastError = result.error
    dropGpuConnection(host, got.conn)
  }
  return { ok: false, error: lastError }
}

function closeGpuConnections() {
  for (const host of [...gpuConnections.keys()]) dropGpuConnection(host)
}

/** Split "##NAME" sectioned output into { NAME: text }. */
function parseGpuSections(out) {
  const sections = {}
  let current = null
  for (const line of String(out ?? '').split('\n')) {
    const m = /^##([A-Z0-9]+)\s*$/.exec(line)
    if (m) { current = m[1]; sections[current] = []; continue }
    if (current !== null) sections[current].push(line)
  }
  for (const k of Object.keys(sections)) sections[k] = sections[k].join('\n').trim()
  return sections
}

/** llama.cpp / strata /slots + /props JSON → { state, detail }. */
function parseGpuModelStatus(sectionText, propsText) {
  const text = String(sectionText ?? '').trim()
  if (text === '') return { state: 'fault', detail: 'endpoint unreachable' }
  try {
    const data = JSON.parse(text)
    if (data && typeof data === 'object' && !Array.isArray(data) && data.error) {
      // The endpoint answered with an error object (e.g. strata:
      // {"error":{"type":"authentication_error","message":"..."}}).
      const type = String(data.error.type ?? data.error.message ?? 'unknown')
      if (/auth|api key/i.test(type)) return { state: 'fault', detail: 'endpoint rejected API key' }
      return { state: 'fault', detail: 'endpoint error: ' + type.slice(0, 80) }
    }
    const slots = Array.isArray(data) ? data : []
    if (slots.length === 0) {
      // An empty slot list is normal for an on-demand endpoint whose model is
      // not loaded yet (e.g. llama_on_demand: /slots -> [], /props ->
      // {"is_sleeping":true}). That is standby, not a fault. Only report a
      // fault when /props does not confirm the backend is sleeping.
      let props = null
      try { props = JSON.parse(String(propsText ?? '').trim()) } catch { /* no /props on this endpoint */ }
      if (props && props.is_sleeping === true) return { state: 'standby', detail: 'sleeping (on demand)' }
      return { state: 'fault', detail: 'no slots reported' }
    }
    const busy = slots.some((s) => s && s.is_processing === true)
    return { state: busy ? 'busy' : 'idle', detail: busy ? 'processing' : 'ready' }
  } catch {
    return { state: 'fault', detail: 'bad endpoint response' }
  }
}

async function pollGpuServer(server) {
  const result = {
    host: server.host,
    label: server.label,
    models: [],
    error: null,
  }
  // Resolve this host's SSH credentials from the FIRST server that runs on it
  // (one SSH host shares one credential set). The connection cache is keyed by
  // host, so per-host credentials keep the reuse logic intact.
  const password = server.ports.length > 0 ? await getPassword(server.ports[0].serverId) : ''
  const sshConfig = { username: server.sshUser, port: server.sshPort, password }
  const portNumbers = server.ports.map((p) => p.port)
  const exec = gpuExecOverride ?? gpuSshExec
  const r = await exec(server.host, gpuRemoteCommand(portNumbers), sshConfig)
  if (!r.ok) {
    // Sampling failed (handshake / exec / auth). That is a monitoring gap, not
    // a GPU fault: record "stale" so an unreachable monitor never paints the
    // cards red. Red is reserved for "SSH worked, the endpoint really is down".
    result.error = r.error
    for (const p of server.ports) {
      const model = { port: p.port, model: p.model, label: p.label, state: 'stale', detail: '采样失败: ' + r.error, gpu: null }
      result.models.push(model)
      pushGpuHistory(server, model)
    }
    return result
  }
  const sec = parseGpuSections(r.out)

  // GPU table: index, name, usedMiB, totalMiB, utilPct, uuid
  // nvidia-smi csv values carry units ("23601 MiB", "0 %") — strip them.
  const num = (s) => Number(String(s ?? '').replace(/[^0-9.]/g, ''))
  const gpus = []
  for (const line of (sec.GPU ?? '').split('\n')) {
    const parts = line.split(',').map((s) => s.trim())
    if (parts.length < 6) continue
    gpus.push({
      index: num(parts[0]),
      name: parts[1],
      usedMiB: num(parts[2]),
      totalMiB: num(parts[3]),
      utilPct: num(parts[4]),
      uuid: parts[5],
    })
  }
  // pid → gpu uuids. nvidia-smi lists one row per (process, GPU) pair, so a
  // service spread over several GPUs yields several rows; keep every uuid
  // instead of letting the last row win (that hid GPU0 of a 2-GPU server).
  const pidGpus = new Map()
  for (const line of (sec.APP ?? '').split('\n')) {
    const parts = line.split(',').map((s) => s.trim())
    if (parts.length < 3) continue
    const list = pidGpus.get(parts[0]) ?? []
    if (!list.includes(parts[1])) list.push(parts[1])
    pidGpus.set(parts[0], list)
  }
  // port → pids. ##PROC is the full process tree (pid, ppid, args). The seed
  // PIDs for a port are the processes whose args carry `--port <port>`; the
  // GPU process is often a DESCENDANT of the seed that never carries --port
  // itself (strata.py serve -> strata-glimmer, llama_on_demand ->
  // llama-server), so collect every descendant. Keep EVERY seed match too:
  // when wrapper and backend both carry --port, only the backend PID is in
  // nvidia-smi's compute-apps table, and that is the PID whose GPU the card
  // must show.
  const procs = new Map() // pid -> { ppid, args }
  for (const line of (sec.PROC ?? '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (!m) continue
    procs.set(m[1], { ppid: m[2], args: m[3] })
  }
  const childrenOf = new Map() // ppid -> [pid]
  for (const [pid, info] of procs) {
    const list = childrenOf.get(info.ppid) ?? []
    list.push(pid)
    childrenOf.set(info.ppid, list)
  }
  const portPids = new Map() // port -> Set<pid>
  for (const [pid, info] of procs) {
    const pm = /--port[ =](\d+)/.exec(info.args)
    if (!pm) continue
    const acc = portPids.get(pm[1]) ?? new Set()
    const walk = (p) => {
      if (acc.has(p)) return
      acc.add(p)
      for (const child of childrenOf.get(p) ?? []) walk(child)
    }
    walk(pid)
    portPids.set(pm[1], acc)
  }

  for (const p of server.ports) {
    const status = parseGpuModelStatus(sec['S' + p.port], sec['P' + p.port])
    const pids = [...(portPids.get(String(p.port)) ?? [])]
    const uuids = []
    for (const pid of pids) {
      for (const uuid of (pidGpus.get(pid) ?? [])) {
        if (!uuids.includes(uuid)) uuids.push(uuid)
      }
    }
    const mapped = uuids.map((uuid) => gpus.find((g) => g.uuid === uuid)).filter(Boolean)
    // One card (and one history line) per GPU the service owns; a port that is
    // not mapped to a GPU still gets a single "no GPU" entry.
    for (const gpu of (mapped.length > 0 ? mapped : [null])) {
      const model = {
        port: p.port,
        model: p.model,
        label: p.label,
        state: status.state,
        detail: status.detail,
        gpu: gpu
          ? { index: gpu.index, name: gpu.name, usedMiB: gpu.usedMiB, totalMiB: gpu.totalMiB, utilPct: gpu.utilPct }
          : null,
      }
      result.models.push(model)
      pushGpuHistory(server, model)
    }
  }
  return result
}

let gpuSnapshot = { ts: 0, servers: [] }
let gpuPolling = false
function gpuLogLine(text) {
  // Sampling gaps are the whole point of this log: route them through the
  // plugin log (file + in-memory ring) so a stale/recover transition survives
  // a reload and shows up in ~/.dsh-remote-model/*.log, not in a ring nobody
  // reads.
  logBoth('gpu: ' + text)
}

// Log only transitions into/out of "stale": idle<->busy flips are chatter, and
// sample gaps are exactly what this log exists to make visible. Without this a
// 10-minute outage wrote 120 identical lines.
function logGpuStateChanges(prev, next) {
  if (!prev || !Array.isArray(prev.servers)) return
  const before = new Map()
  for (const server of prev.servers) {
    for (const m of server.models ?? []) before.set(gpuSeriesKey(server.host, m.port, m.gpu), m)
  }
  for (const server of next) {
    for (const m of server.models ?? []) {
      const key = gpuSeriesKey(server.host, m.port, m.gpu)
      const was = before.get(key)?.state ?? null
      if (was === m.state) continue
      if (m.state === 'stale') gpuLogLine('sample stale ' + key + (m.detail ? ': ' + m.detail : ''))
      else if (was === 'stale') gpuLogLine('sample recovered ' + key + ' -> ' + m.state)
    }
  }
}

async function pollGpuAll() {
  if (gpuPolling) return
  gpuPolling = true
  try {
    const servers = deriveGpuServers()
    const results = await Promise.all(servers.map(async (s) => {
      try {
        return await pollGpuServer(s)
      } catch (e) {
        return {
          host: s.host,
          label: s.label,
          error: e?.message ?? String(e),
          models: s.ports.map((p) => ({ port: p.port, model: p.model, label: p.label, state: 'stale', detail: String(e?.message ?? e), gpu: null })),
        }
      }
    }))
    logGpuStateChanges(gpuSnapshot, results)
    gpuSnapshot = { ts: Date.now(), servers: results }
  } finally {
    gpuPolling = false
  }
}

// Generation counter + stop flag so a plugin reload or disable retires the
// previous loop: startGpuLoop() bumps the generation, stopGpuLoop() bumps it
// too and sets the flag; the older loop's while-condition falls out.
let gpuLoopGeneration = 0
let gpuStopped = false
function startGpuLoop() {
  gpuStopped = false
  const generation = ++gpuLoopGeneration
  let cycles = 0
  const loop = async () => {
    while (generation === gpuLoopGeneration && !gpuStopped) {
      const startedAt = Date.now()
      try {
        await pollGpuAll()
      } catch (error) {
        gpuLogLine('poll failed: ' + (error?.message ?? error))
      }
      // Persist the trend history every 6 cycles (30 s) so a reload or
      // restart loses at most half a minute of samples.
      if (++cycles % 6 === 0) saveGpuHistory().catch(() => {})
      // Sleep in small slices so the loop notices a new generation promptly.
      // Anchor the cadence to the cycle start: a poll now finishes in well
      // under a second, so the effective interval stays 5 s instead of
      // drifting to 5 s + handshake time (which is how it reached 8-13 s).
      const deadline = startedAt + GPU_POLL_MS
      while (generation === gpuLoopGeneration && !gpuStopped && Date.now() < deadline) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 250)
          // Never hold an otherwise-idle process (tests, a headless boot) open
          // just because the monitor is waiting for its next poll.
          if (typeof timer.unref === 'function') timer.unref()
        })
      }
    }
  }
  const firstPoll = setTimeout(() => { pollGpuAll().catch(() => {}) }, 500)
  if (typeof firstPoll.unref === 'function') firstPoll.unref()
  loop().catch((e) => logBoth('gpu poll loop crashed: ' + (e?.message ?? e)))
}
function stopGpuLoop() {
  gpuStopped = true
  gpuLoopGeneration++
  closeGpuConnections()
  // Final flush so dispose/reload captures the samples since the last tick.
  saveGpuHistory().catch(() => {})
}

/* ------------------------------------------------------------------- HTTP */

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  if (size === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/**
 * One tiny POST /messages: the only way to prove a hand-set model id really is
 * callable, because an endpoint may rotate /models or not list the id at all.
 */
async function testModelCall(baseURL, server, modelId) {
  const started = Date.now()
  try {
    const response = await fetch(baseURL + '/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': server.apiKey || 'local',
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model: modelId, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
      signal: AbortSignal.timeout(30000),
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      return {
        ok: false,
        error: 'HTTP ' + response.status + (detail === '' ? '' : '：' + detail.slice(0, 300)),
        latencyMs: Date.now() - started,
      }
    }
    // Do not read the body: an SSE endpoint may keep the stream open, and the
    // status code alone is what this probe needs.
    try { await response.body?.cancel() } catch { /* ignore */ }
    return { ok: true, latencyMs: Date.now() - started }
  } catch (error) {
    return { ok: false, error: error?.message ?? String(error), latencyMs: Date.now() - started }
  }
}

async function testConnection(server, passwordOverride) {
  const started = Date.now()
  let password = passwordOverride
  if (typeof password !== 'string' || password === '') password = await getPassword(server.id)
  let baseURL
  if (server.connection === 'ssh') {
    if (password === '') return { ok: false, error: '还没有保存 SSH 密码' }
    const original = password
    await setPassword(server.id, original)
    try {
      closeTunnel(server.id)
      baseURL = await ensureTunnel(server)
    } catch (error) {
      return { ok: false, error: error.message ?? String(error) }
    }
  } else {
    if (!/^https?:\/\//i.test(server.remoteBaseURL)) return { ok: false, error: 'Base URL 无效' }
    baseURL = server.remoteBaseURL.replace(/\/+$/, '')
  }
  const pinnedModel = server.models.find(model => model.pinned === true && model.id.trim() !== '')
  let models = []
  let listError = null
  try {
    const response = await fetch(baseURL + '/models', {
      headers: { 'x-api-key': server.apiKey || 'local', 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) {
      listError = '模型端点返回 HTTP ' + response.status
    } else {
      const payload = await response.json().catch(() => null)
      models = Array.isArray(payload?.data) ? payload.data.map(item => String(item?.id ?? '')).filter(Boolean) : []
      recordHistory(server, models)
    }
  } catch (error) {
    listError = '读取 ' + baseURL + '/models 失败：' + (error?.message ?? error)
  }
  // A pinned id is verified by actually calling it; /models is advisory then.
  if (pinnedModel !== undefined) {
    const call = await testModelCall(baseURL, server, pinnedModel.id)
    if (!call.ok) {
      return {
        ok: false,
        models,
        baseURL,
        model: pinnedModel.id,
        checkedModel: true,
        error: '模型「' + pinnedModel.id + '」调用失败：' + call.error,
        latencyMs: Date.now() - started,
      }
    }
    return {
      ok: true,
      models,
      baseURL,
      model: pinnedModel.id,
      checkedModel: true,
      callable: true,
      latencyMs: Date.now() - started,
    }
  }
  if (listError !== null) return { ok: false, error: listError, latencyMs: Date.now() - started }
  return { ok: true, models, baseURL, latencyMs: Date.now() - started }
}

/**
 * Same-origin fence for the plugin's own HTTP surface. DSH plugin routes are
 * registered outside the web app's login middleware, and this one can edit
 * credentials, so it must reuse the host's admission check. Deployments that
 * expose neither `requestRejection` nor `admit` (older builds) fall back to
 * allowing the request, matching the plugins that predate the fence API.
 */
function fenced(req) {
  const connection = connectionService
  if (connection === undefined || connection === null) return true
  try {
    if (typeof connection.requestRejection === 'function') {
      return connection.requestRejection(req) === undefined
    }
    if (typeof connection.admit === 'function') {
      const verdict = connection.admit(req)
      return !(verdict !== null && typeof verdict === 'object' && 'rejection' in verdict)
    }
  } catch (error) {
    logBoth('fence check failed: ' + (error?.message ?? error))
  }
  return true
}

/**
 * Host-side view of client bundle composition. This is the only way to see
 * whether the plugin's client half reached the boot graph at all: the desktop
 * shell loads bundles through its own carrier and reports failures only to the
 * renderer console.
 */
function clientDiagnostics() {
  const out = { hasClientModules: false, graphError: null, loaderError: null, entries: [], graphEntries: [], batches: [], ours: null }
  try {
    const clientModules = serviceOf(ctxRef, 'clientModules')
    out.hasClientModules = clientModules !== undefined && clientModules !== null
    if (out.hasClientModules && typeof clientModules.graph === 'function') {
      const graph = clientModules.graph()
      out.rev = graph?.rev ?? null
      out.graphEntries = (graph?.entries ?? []).map(entry => ({
        id: entry.id,
        rev: entry.rev ?? null,
        url: entry.url ?? null,
        inject: entry.inject ?? null,
        external: entry.external ?? null,
      }))
      out.batches = (graph?.batches ?? []).map(batch => ({ phase: batch.phase, url: batch.url, entries: batch.entries }))
      out.ours = typeof clientModules.clientPath === 'function'
        ? (clientModules.clientPath('dsh-remote-model') ?? null)
        : null
    }
  } catch (error) {
    out.graphError = error?.stack ?? String(error)
  }
  try {
    const loader = serviceOf(ctxRef, 'loader')
    out.loaderEntries = [...(loader?.entries?.() ?? [])].map(entry => {
      let baseUrl = null
      try { baseUrl = entry.parent?.tree?.ctx?.baseUrl ?? null } catch { baseUrl = null }
      return {
        name: entry.options?.name ?? null,
        id: entry.options?.id ?? null,
        disabled: entry.disabled === true,
        hasFiber: entry.fiber !== undefined,
        baseUrl,
      }
    })
    out.oursLoaderEntries = out.loaderEntries.filter(entry => String(entry.name).includes('remote'))
  } catch (error) {
    out.loaderError = error?.stack ?? String(error)
  }
  return out
}

async function handle(req, res) {
  if (!fenced(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const route = url.pathname.slice(ROUTE_PREFIX.length) || '/'
  try {
    if (req.method === 'GET' && route === '/diag') {
      const connection = connectionService
      return sendJson(res, 200, {
        ok: true,
        build: BUILD,
        hasConnection: connection !== undefined && connection !== null,
        hasRequestRejection: typeof connection?.requestRejection === 'function',
        hasAdmit: typeof connection?.admit === 'function',
        client: clientDiagnostics(),
        clientLog: clientLog.slice(-40),
      })
    }
    if (req.method === 'GET' && route === '/gpu-state') {
      return sendJson(res, 200, { ok: true, snapshot: gpuSnapshot })
    }
    if (req.method === 'GET' && route === '/gpu-history') {
      const windowKey = url.searchParams.get('window') ?? '30m'
      const spanMs = GPU_HISTORY_WINDOWS[windowKey] ?? GPU_HISTORY_WINDOWS['30m']
      const since = Date.now() - spanMs
      // Labels are per port: one host can run several logical servers whose
      // labels differ (e.g. 124:8001 qwen38 vs 124:8004 qwen4).
      const labelByPort = new Map()
      for (const s of deriveGpuServers()) {
        for (const p of s.ports) labelByPort.set(s.host + ':' + p.port, p.label)
      }
      const series = []
      for (const [key, points] of gpuHistory) {
        const [host, port, gpuPart] = key.split(':')
        if (gpuPart === undefined) continue
        const label = labelByPort.get(host + ':' + port)
        if (label === undefined) continue
        series.push({
          host,
          port: Number(port),
          gpu: gpuPart === 'x' ? null : Number(gpuPart),
          label,
          points: points.filter((p) => p.t >= since),
        })
      }
      return sendJson(res, 200, { ok: true, window: windowKey, series })
    }
    if (req.method === 'POST' && route === '/gpu-refresh') {
      pollGpuAll().catch((e) => gpuLogLine('manual refresh failed: ' + (e?.message ?? e)))
      return sendJson(res, 202, { ok: true, queued: true })
    }
    if (req.method === 'GET' && route === '/response-history') {
      const requested = url.searchParams.get('window') ?? '30m'
      // Echo the window actually applied, so a typo cannot make the client's
      // chart axis claim a range the host never filtered for.
      const windowKey = Object.prototype.hasOwnProperty.call(RESPONSE_HISTORY_WINDOWS, requested)
        ? requested : '30m'
      const spanMs = RESPONSE_HISTORY_WINDOWS[windowKey]
      const since = Date.now() - spanMs
      const series = store.servers
        .filter(server => server.connection === 'direct')
        .map(server => ({
          id: server.id,
          label: serverName(server),
          points: responseSeries(server.id, since),
        }))
      return sendJson(res, 200, { ok: true, window: windowKey, intervalMs: RESPONSE_PROBE_INTERVAL_MS, series })
    }
    if (req.method === 'POST' && route === '/response-probe') {
      const body = await readJson(req)
      const id = typeof body?.id === 'string' ? body.id : ''
      const server = findServer(id)
      if (server === undefined) return sendJson(res, 404, { ok: false, error: '服务器不存在' })
      if (server.connection !== 'direct') {
        return sendJson(res, 400, { ok: false, error: '只有 HTTP 直连服务器需要响应探测（SSH 服务器看 GPU 监控）' })
      }
      const point = await probeResponse(server)
      return sendJson(res, 200, { ok: point !== null && point.ok, point, health: healthView(server.id) })
    }
    if (req.method === 'POST' && route === '/client-log') {
      const body = await readJson(req)
      recordClientStage({
        stage: typeof body?.stage === 'string' ? body.stage.slice(0, 200) : 'unknown',
        detail: body?.detail ?? null,
      })
      return sendJson(res, 200, { ok: true })
    }
    if (req.method === 'GET' && (route === '/state' || route === '/')) {
      const servers = []
      for (const server of store.servers) {
        const entry = healthView(server.id)
        servers.push({
          ...server,
          hasPassword: await hasPassword(server.id),
          provider: PROVIDER_PREFIX + server.id,
          mismatch: mismatchOf(server, entry.models),
        })
      }
      return sendJson(res, 200, {
        ok: true,
        dataDir,
        servers,
        tunnels: Object.fromEntries(store.servers.map(server => [server.id, tunnelView(server.id)])),
        health: Object.fromEntries(store.servers.map(server => [server.id, healthView(server.id)])),
        history: historyView(),
        modelSpeeds: speedView(),
        providers: store.servers.filter(server => server.enabled && registered.has(server.id)).map(server => PROVIDER_PREFIX + server.id),
        log: logRing.slice(-40),
      })
    }

    if (req.method === 'GET' && route === '/history') {
      return sendJson(res, 200, { ok: true, history: historyView() })
    }

    if (req.method === 'POST' && route === '/history/connect') {
      const body = await readJson(req)
      const wanted = typeof body?.id === 'string' && body.id !== '' ? body.id : null
      const targets = wanted === null ? history.slice() : history.filter(entry => entry.key === wanted)
      if (wanted !== null && targets.length === 0) {
        return sendJson(res, 404, { ok: false, error: '历史连接不存在' })
      }
      const results = []
      for (const entry of targets) {
        const server = findServer(entry.serverId)
          ?? store.servers.find(candidate => historyKey(candidate) === entry.key)
        if (server === undefined) {
          results.push({ key: entry.key, ok: false, error: '服务器已从设置中删除，需要重新添加并填写密码' })
          continue
        }
        const outcome = await probeServer(server, true)
        results.push({
          key: entry.key,
          id: server.id,
          ok: outcome.state === 'online',
          error: outcome.error ?? null,
          tunnel: tunnelView(server.id),
          health: outcome,
        })
      }
      return sendJson(res, 200, { ok: true, results })
    }

    if (req.method === 'POST' && route === '/servers') {
      const body = await readJson(req)
      const raw = Array.isArray(body?.servers) ? body.servers : []
      const blank = blankModelIds(raw)
      if (blank.length > 0) return sendJson(res, 400, { ok: false, errors: blank })
      const incoming = raw.map(normalizeServer)
      const errors = validateServers(incoming)
      if (errors.length > 0) return sendJson(res, 400, { ok: false, errors })
      // Display names are derived, never hand-set: 模型ID-服务器IP-远端模型端口.
      for (const server of incoming) server.label = serverName(server)
      const before = new Map(store.servers.map(server => [server.id, server]))
      for (const server of incoming) {
        const previous = before.get(server.id)
        if (previous && JSON.stringify(previous) !== JSON.stringify(server)) {
          // Rebuild the listener as well: localPort or the remote endpoint may have changed.
          releaseTunnel(server.id)
        }
      }
      for (const id of before.keys()) {
        if (incoming.some(server => server.id === id)) continue
        releaseTunnel(id)
        releaseServer(id)
        await setPassword(id, '')
      }
      store.servers = incoming
      await persistStore(incoming)
      for (const server of incoming) {
        if (server.enabled) registerServer(server)
        else releaseServer(server.id)
      }
      // A full save may also carry display-name edits: refresh the registry
      // snapshot for providers whose label or model names changed.
      for (const server of incoming) {
        const previous = before.get(server.id)
        if (previous === undefined || !server.enabled) continue
        if (previous.label !== server.label
          || JSON.stringify(previous.models) !== JSON.stringify(server.models)) {
          refreshProviderDisplay(server.id)
        }
      }
      for (const server of incoming) {
        if (server.enabled && server.connection === 'ssh' && await hasPassword(server.id)) {
          ensureTunnel(server).catch(() => { /* status is reported by /state */ })
        }
      }
      for (const server of incoming) probeServer(server).catch(() => { /* surfaced by the next /state */ })
      logBoth('saved ' + incoming.length + ' server(s)')
      return sendJson(res, 200, { ok: true, warnings: saveWarnings(incoming) })
    }

    if (req.method === 'POST' && route === '/models/sync') {
      const body = await readJson(req)
      const id = String(body?.id ?? '')
      const server = findServer(id)
      if (server === undefined) return sendJson(res, 404, { ok: false, error: '服务器不存在：' + id })
      const entry = healthView(server.id)
      if (entry.state !== 'online' || entry.models.length === 0) {
        return sendJson(res, 409, {
          ok: false,
          error: '「' + serverName(server) + '」还没探测成功，无法知道远端真实的模型名。先点「测试连接/重连」。',
        })
      }
      const plan = planModelSync(server, entry.models, entry.meta)
      if (plan.changes.length === 0) {
        return sendJson(res, 200, { ok: true, changes: [], models: server.models })
      }
      if (body?.apply === false) {
        return sendJson(res, 200, { ok: true, changes: plan.changes, models: plan.models })
      }
      const next = { ...server, models: plan.models, maxTokens: plan.models[0]?.maxTokens ?? server.maxTokens }
      store.servers = store.servers.map(candidate => (candidate.id === server.id ? next : candidate))
      await persistStore(store.servers)
      refreshProviderDisplay(server.id)
      logBoth('synced model ids on ' + server.id + ': ' + plan.changes.join('; '))
      probeServer(next, true).catch(() => { /* the next /state reports it */ })
      return sendJson(res, 200, { ok: true, changes: plan.changes, models: plan.models })
    }

    if (req.method === 'POST' && route === '/rename') {
      const body = await readJson(req)
      const id = String(body?.id ?? '')
      const server = findServer(id)
      if (server === undefined) return sendJson(res, 404, { ok: false, error: '服务器不存在：' + id })
      const next = { ...server, models: server.models.map(model => ({ ...model })) }
      if (typeof body?.label === 'string') {
        const label = body.label.trim()
        if (label === '') return sendJson(res, 400, { ok: false, error: '服务器显示名称不能为空' })
        if (label.length > 80) return sendJson(res, 400, { ok: false, error: '服务器显示名称不能超过 80 个字符' })
        next.label = label
      }
      // Model display names are derived (模型ID-服务器IP-端口) and never taken
      // from the request; a legacy `models` array is tolerated and ignored.
      if (JSON.stringify(next) === JSON.stringify(server)) return sendJson(res, 200, { ok: true, server })
      store.servers = store.servers.map(candidate => (candidate.id === id ? next : candidate))
      await persistStore(store.servers)
      logBoth('renamed provider ' + PROVIDER_PREFIX + id + ' → ' + next.label)
      refreshProviderDisplay(id)
      return sendJson(res, 200, { ok: true, server: next })
    }

    if (req.method === 'POST' && route === '/password') {
      const body = await readJson(req)
      const id = String(body?.id ?? '')
      if (findServer(id) === undefined) return sendJson(res, 404, { ok: false, error: '服务器不存在' })
      const saved = await setPassword(id, typeof body?.password === 'string' ? body.password : '')
      closeTunnel(id)
      const server = findServer(id)
      if (server?.enabled && server.connection === 'ssh' && saved) {
        ensureTunnel(server).catch(() => { /* reported by /state */ })
      }
      if (server) probeServer(server).catch(() => { /* reported by /state */ })
      return sendJson(res, 200, { ok: true, hasPassword: saved })
    }

    if (req.method === 'POST' && route === '/test') {
      const body = await readJson(req)
      if (body?.server === undefined) return sendJson(res, 400, { ok: false, error: '缺少 server' })
      const server = normalizeServer(body.server)
      const result = await testConnection(server, typeof body.password === 'string' ? body.password : undefined)
      return sendJson(res, 200, result)
    }

    if (req.method === 'POST' && route === '/tunnel') {
      const body = await readJson(req)
      const id = String(body?.id ?? '')
      const server = findServer(id)
      if (server === undefined) return sendJson(res, 404, { ok: false, error: '服务器不存在' })
      if (body?.action === 'close') {
        closeTunnel(id)
        return sendJson(res, 200, { ok: true, tunnel: tunnelView(id) })
      }
      if (server.connection !== 'ssh') return sendJson(res, 400, { ok: false, error: '直连模式不需要隧道' })
      try {
        await ensureTunnel(server)
        return sendJson(res, 200, { ok: true, tunnel: tunnelView(id) })
      } catch (error) {
        return sendJson(res, 200, { ok: false, error: error.message ?? String(error), tunnel: tunnelView(id) })
      }
    }

    if (req.method === 'POST' && route === '/probe') {
      const body = await readJson(req)
      const id = typeof body?.id === 'string' ? body.id : ''
      if (id !== '') {
        const server = findServer(id)
        if (server === undefined) return sendJson(res, 404, { ok: false, error: '服务器不存在' })
        await probeServer(server, true)
      } else {
        await probeAll(true)
      }
      return sendJson(res, 200, {
        ok: true,
        health: Object.fromEntries(store.servers.map(server => [server.id, healthView(server.id)])),
      })
    }

    return sendJson(res, 404, { ok: false, error: 'not found' })
  } catch (error) {
    logBoth('api ' + route + ' failed: ' + (error?.message ?? error))
    return sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
  }
}

/* ------------------------------------------------------------------ apply */

export function apply(ctx, config) {
  ctxRef = ctx
  eventCtx = rootContextOf(ctx) ?? ctx
  // Resolve through the ROOT context: DSH's loader may run `apply` inside a
  // short-lived context that is already inactive by the time a request lands
  // (observed live: "cannot get required service \"llm\" in inactive context"
  // on every settings-page save). The root context never goes inactive.
  llmService = serviceOf(ctx, 'llm')
  connectionService = serviceOf(ctx, 'connection')
  const overrides = config && typeof config === 'object' ? config : {}
  if (typeof overrides.dataDir === 'string' && overrides.dataDir.trim() !== '') {
    // Optional escape hatch for unusual home layouts and tests.
    dataDir = overrides.dataDir.trim()
  }
  if (Number.isFinite(overrides.historyPersistMs) && overrides.historyPersistMs >= 0) {
    historyPersistDelayMs = Number(overrides.historyPersistMs)
  }
  // Short-link protection knobs (see CHANGELOG 0.4.2).
  if (Number.isFinite(overrides.queueTimeoutMs) && overrides.queueTimeoutMs >= 0) {
    tunnelQueueTimeoutMs = Number(overrides.queueTimeoutMs)
  }
  if (Number.isFinite(overrides.reconnectMaxMs) && overrides.reconnectMaxMs >= 100) {
    tunnelReconnectMaxMs = Number(overrides.reconnectMaxMs)
  }
  if (Number.isFinite(overrides.retryWaitMs) && overrides.retryWaitMs >= 0) {
    tunnelRetryWaitMs = Number(overrides.retryWaitMs)
  }
  // Test-only: replace the GPU sampler's SSH transport with canned output.
  if (typeof overrides.gpuExec === 'function') gpuExecOverride = overrides.gpuExec

  // The GPU load monitor is independent of the model-provider store: start it
  // unconditionally so it keeps working even if the store fails to load.
  // Restore the persisted trend history first so the page shows data from
  // before the last reload/restart (up to the 2 h span).
  loadGpuHistory()
    .then(() => startGpuLoop())
    .catch((error) => {
      logBoth('gpu history load failed: ' + (error?.message ?? error))
      startGpuLoop()
    })

  const ready = loadStore()
    .then(async () => {
      await loadHistory()
      refreshSpeeds()
      for (const server of store.servers) if (server.enabled) registerServer(server)
      for (const server of store.servers) {
        if (server.enabled && server.connection === 'ssh' && await hasPassword(server.id)) {
          ensureTunnel(server).catch(error => logBoth('prewarm ' + server.id + ' failed: ' + error.message))
        }
      }
      startProber(overrides.probeIntervalMs)
      startResponseProber(overrides.responseProbeIntervalMs)
      const firstProbe = setTimeout(() => { probeAll(false).catch(() => {}) }, 3000)
      if (typeof firstProbe.unref === 'function') firstProbe.unref()
    })
    .catch(error => logBoth('startup failed: ' + (error?.message ?? error)))

  // Route registration itself must not wait for disk IO: the settings page
  // should answer /state even while the store is still loading.
  const registerRoute = () => ctx.webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler: handle })
  try {
    if (typeof ctx.effect === 'function') ctx.effect(registerRoute, 'dsh-remote-model: settings api')
    else registerRoute()
  } catch (error) {
    if (/duplicate/i.test(String(error?.message))) {
      // A previous fiber of this plugin leaked the route (its disposer was
      // never scoped). Refuse to fail activation: the old handler keeps
      // serving until the app restarts with this build.
      logBoth('route ' + ROUTE_PREFIX + ' already registered by a previous instance; '
        + 'restart DSH to activate build ' + BUILD)
    } else {
      throw error
    }
  }

  const dispose = () => {
    stopProber()
    stopResponseProber()
    stopGpuLoop()
    closeAllTunnels()
    ctxRef = null
    eventCtx = null
  }
  if (typeof ctx.effect === 'function') ctx.effect(() => dispose, 'dsh-remote-model: tunnels')
  else if (typeof ctx.on === 'function') ctx.on('dispose', dispose)

  ready.then(() => {
    ctx.logger?.info?.('[remote-model] ' + store.servers.length + ' server(s), providers: '
      + store.servers.filter(server => server.enabled).map(server => PROVIDER_PREFIX + server.id).join(', '))
  })
}
