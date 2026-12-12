/**
 * Offline smoke test for dsh-remote-model (direct HTTP mode).
 *
 * Boots the plugin's own host surface in front of a fake Anthropic-compatible
 * vLLM endpoint, saves a server through the same API the settings page uses,
 * then streams a completion through the adapter and checks the SSE mapping.
 *
 * Run: node test/smoke.mjs
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fsp from 'node:fs/promises'
import assert from 'node:assert/strict'

const plugin = await import('../index.js')

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-remote-model-test-'))

/* --------------------------------------------------- fake model endpoint */

const requests = []
const modelServer = http.createServer((req, res) => {
  let body = ''
  req.on('data', chunk => { body += chunk })
  req.on('end', () => {
    requests.push({ url: req.url, headers: req.headers, body })
    if (req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'fake-model' }, { id: 'fake-model-2' }] }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (event) => res.write('data: ' + JSON.stringify(event) + '\n\n')
    send({ type: 'message_start', message: { usage: { input_tokens: 11, output_tokens: 0 } } })
    send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } })
    send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' remote' } })
    send({ type: 'content_block_stop', index: 0 })
    send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } })
    send({ type: 'message_stop' })
    res.end()
  })
})
await new Promise(resolve => modelServer.listen(0, '127.0.0.1', resolve))
const modelPort = modelServer.address().port

/* ---------------------------------------------------------- fake cordis */

const adapters = new Map()
const adapterReplacements = []
const adapterDisposals = []
const emittedEvents = []
let hostHandler = null
// The real DSH attachment store hands adapters the bytes for an ImageBlock's
// attachment reference; this stub mirrors readImageRequest's contract.
const imageReads = []
const imageBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const ctx = {
  emit(event, ...args) {
    emittedEvents.push({ event, args })
  },
  attachments: {
    async readImageRequest(ref, target, signal) {
      imageReads.push({ ref, target, aborted: signal?.aborted === true })
      if (ref.attachmentId === 'unreadable') throw new Error('ATTACHMENT_NOT_FOUND: bytes are gone')
      return {
        variantId: 'v1',
        attachment: ref,
        data: imageBytes,
        mediaType: ref.mediaType ?? 'image/png',
        bytes: imageBytes.length,
        width: ref.width,
        height: ref.height,
        depth: 'uchar',
        space: 'srgb',
        hasAlpha: false,
      }
    },
  },
  llm: {
    registerAdapter(ids, adapter) {
      for (const id of ids) adapters.set(id, adapter)
      // Mirror the real registry handle: it is the disposer, and replace()
      // re-reads providerInfo(). Disposing withdraws the routes.
      const handle = () => {
        for (const id of ids) adapters.delete(id)
        adapterDisposals.push(ids.slice())
      }
      handle.replace = next => {
        adapterReplacements.push({ ids: next, info: next.map(id => adapters.get(id)?.providerInfo(id)) })
      }
      return handle
    },
  },
  webServer: {
    register(route) {
      hostHandler = route.handler
    },
  },
  effect(callback) { callback() },
  logger: { info() {} },
}

/* ------------------------------------ fake dsh-context speed history */

const ctxStorage = path.join(tmp, 'dsh-context', 'overview-cache.v3')
await fsp.mkdir(ctxStorage, { recursive: true })
await fsp.writeFile(path.join(ctxStorage, 'shard-00.json'), JSON.stringify({
  format: 3,
  savedAt: Date.now(),
  sessions: {
    s1: { materialization: { values: { contextTimeline: { model: 'qwen38', timing: { speedMs: 1000, speedTokens: 76 } } } } },
    s2: { materialization: { values: { contextTimeline: { model: 'qwen38', timing: { speedMs: 3000, speedTokens: 230 } } } } },
    s3: { materialization: { values: { contextTimeline: { model: 'deepseek-flash', timing: { speedMs: 100, speedTokens: 10 } } } } },
  },
}))
process.env.DSH_REMOTE_MODEL_CONTEXT_STORAGE = ctxStorage

plugin.apply(ctx, { dataDir: tmp, historyPersistMs: 50 })
assert.ok(hostHandler !== null, 'host route registered')

const hostServer = http.createServer((req, res) => hostHandler(req, res))
await new Promise(resolve => hostServer.listen(0, '127.0.0.1', resolve))
const host = 'http://127.0.0.1:' + hostServer.address().port + '/dsh-remote-model/api'

async function api(route, init) {
  const response = await fetch(host + route, {
    headers: { 'content-type': 'application/json' },
    ...init,
  })
  return { status: response.status, body: await response.json() }
}

// The store loads from disk asynchronously; wait until /state answers.
let state = null
for (let attempt = 0; attempt < 50; attempt += 1) {
  const result = await api('/state')
  if (result.status === 200 && Array.isArray(result.body.servers)) { state = result.body; break }
  await new Promise(resolve => setTimeout(resolve, 50))
}
assert.ok(state !== null, 'GET /state works')
assert.equal(state.servers.length, 0)

/* ------------------------------------------------ speed history (dsh-context) */

// Let the background refresh (setImmediate at apply time) finish first.
await new Promise(resolve => setImmediate(resolve))
await new Promise(resolve => setImmediate(resolve))
state = (await api('/state')).body
assert.ok(state.modelSpeeds?.qwen38, 'modelSpeeds missing qwen38: ' + JSON.stringify(state.modelSpeeds))
assert.equal(state.modelSpeeds.qwen38.tps, 76.5, 'measured tps = (76+230) tokens / 4s: ' + JSON.stringify(state.modelSpeeds))
assert.equal(state.modelSpeeds.qwen38.sessions, 2)
assert.equal(state.modelSpeeds['deepseek-flash'].tps, 100)
assert.equal(state.modelSpeeds['deepseek-flash'].sessions, 1)

/* ---------------------------------------------------------------- save it */

const server = {
  id: 'fake',
  label: 'Fake lab',
  enabled: true,
  connection: 'direct',
  sshHost: '',
  sshPort: 22,
  sshUser: '',
  remoteHost: '127.0.0.1',
  remotePort: 8001,
  remoteBaseURL: 'http://127.0.0.1:' + modelPort + '/v1',
  apiKey: 'secret-key',
  thinkingMode: 'disabled',
  thinkingLevel: 'medium',
  maxTokens: 4096,
  temperature: 0.2,
  models: [{ id: 'fake-model', name: 'Fake', contextWindow: 65536, maxTokens: 4096 }],
}

const invalid = await api('/servers', { method: 'POST', body: JSON.stringify({ servers: [{ ...server, id: 'Bad ID', sshHost: 'x' }] }) })
assert.equal(invalid.status, 400, 'invalid ids are rejected')
assert.ok(Array.isArray(invalid.body.errors) && invalid.body.errors.length > 0)

const saved = await api('/servers', { method: 'POST', body: JSON.stringify({ servers: [server] }) })
assert.equal(saved.status, 200, JSON.stringify(saved.body))
assert.equal(saved.body.ok, true)

state = (await api('/state')).body
assert.equal(state.servers.length, 1)
assert.equal(state.providers[0], 'remote-fake')
assert.equal(adapters.has('remote-fake'), true, 'adapter registered after save')

/* -------------------------------------------------------------- rename */

const renameReplacementsBefore = adapterReplacements.length
const renameEventsBefore = emittedEvents.length
const renamed = await api('/rename', {
  method: 'POST',
  body: JSON.stringify({ id: 'fake', label: 'Fake lab (short)', models: [{ id: 'fake-model', name: 'Short' }] }),
})
assert.equal(renamed.status, 200, JSON.stringify(renamed.body))
assert.equal(renamed.body.server.label, 'Fake lab (short)')
// Model display names are derived (模型ID-服务器IP-端口); the legacy `models`
// array in the request is tolerated but ignored.
assert.equal(renamed.body.server.models[0].name, 'Fake')

state = (await api('/state')).body
assert.equal(state.servers[0].label, 'Fake lab (short)', 'renamed label in /state')
assert.equal(state.servers[0].models[0].name, 'Fake')
// /rename now only stores the legacy label; the provider group name is always
// derived from the first model id plus host/port. The registry still re-reads
// providerInfo() because the stored label changed.
assert.equal(adapterReplacements.length, renameReplacementsBefore + 1, 'rename replaces the provider route')
assert.deepEqual(adapterReplacements.at(-1).ids, ['remote-fake'])
assert.deepEqual(adapterReplacements.at(-1).info, [{ id: 'remote-fake', name: 'fake-model-127.0.0.1-' + modelPort }])
const renameEvents = emittedEvents.slice(renameEventsBefore)
assert.ok(renameEvents.some(entry => entry.event === 'llm/models-updated'
  && entry.args[0] === 'remote-fake'), 'llm/models-updated must be emitted: ' + JSON.stringify(renameEvents))
// An unchanged rename is a no-op (no second replace).
const noop = await api('/rename', { method: 'POST', body: JSON.stringify({ id: 'fake', label: 'Fake lab (short)' }) })
assert.equal(noop.status, 200)
assert.equal(adapterReplacements.length, renameReplacementsBefore + 1, 'unchanged rename must not replace again')
// Unknown ids and blank names are rejected.
assert.equal((await api('/rename', { method: 'POST', body: JSON.stringify({ id: 'nope' }) })).status, 404)
assert.equal((await api('/rename', { method: 'POST', body: JSON.stringify({ id: 'fake', label: '   ' }) })).status, 400)
const renamedOnDisk = JSON.parse(await fsp.readFile(path.join(tmp, 'servers.json'), 'utf8'))
assert.equal(renamedOnDisk.servers[0].label, 'Fake lab (short)', 'rename persisted')

// The full settings form can carry the same display-name edits: saving it
// must refresh the provider metadata as well (this used to keep stale names).
const formRefreshBefore = adapterReplacements.length
const formSaved = await api('/servers', {
  method: 'POST',
  body: JSON.stringify({ servers: [{ ...server, label: 'Fake lab (form)' }] }),
})
assert.equal(formSaved.status, 200, JSON.stringify(formSaved.body))
assert.equal(adapterReplacements.length, formRefreshBefore + 1, 'form save refreshes changed display names')
assert.equal(adapterReplacements.at(-1).info[0].name, 'fake-model-127.0.0.1-' + modelPort)
// Display names are derived server-side: a hand-set label in the payload is
// replaced by 模型ID-服务器IP-远端模型端口 on save.
const derivedState = (await api('/state')).body
assert.equal(derivedState.servers[0].label, 'fake-model-127.0.0.1-' + modelPort, 'server display name is derived, not hand-set')

// Restore the original display names: later assertions (providerInfo) use them.
const restored = await api('/rename', {
  method: 'POST',
  body: JSON.stringify({ id: 'fake', label: 'Fake lab', models: [{ id: 'fake-model', name: 'Fake' }] }),
})
assert.equal(restored.status, 200)

/* ------------------------------------------------------------ test route */

const tested = await api('/test', { method: 'POST', body: JSON.stringify({ server }) })
assert.equal(tested.status, 200)
assert.equal(tested.body.ok, true, JSON.stringify(tested.body))
assert.deepEqual(tested.body.models, ['fake-model', 'fake-model-2'])

/* ------------------------------------------------------------- history */

state = (await api('/state')).body
assert.ok(Array.isArray(state.history), '/state carries history')
assert.equal(state.history.length, 1, 'successful /test is recorded: ' + JSON.stringify(state.history))
const entry = state.history[0]
assert.equal(entry.serverId, 'fake')
assert.equal(entry.connection, 'direct')
assert.deepEqual(entry.models, ['fake-model', 'fake-model-2'])
assert.ok(entry.okCount >= 1)
assert.equal(typeof entry.lastOkAt, 'number')
assert.ok(entry.lastOkAt > 0)

const historyList = await api('/history')
assert.equal(historyList.body.history.length, 1)

const reconnectOne = await api('/history/connect', { method: 'POST', body: JSON.stringify({ id: entry.key }) })
assert.equal(reconnectOne.status, 200)
assert.equal(reconnectOne.body.results.length, 1)
assert.equal(reconnectOne.body.results[0].ok, true, JSON.stringify(reconnectOne.body.results[0]))

const reconnectAll = await api('/history/connect', { method: 'POST', body: JSON.stringify({}) })
assert.equal(reconnectAll.body.results.length, 1)
assert.equal(reconnectAll.body.results[0].ok, true)

const missingHistory = await api('/history/connect', { method: 'POST', body: JSON.stringify({ id: 'direct|http://nope/v1' }) })
assert.equal(missingHistory.status, 404)
assert.equal(missingHistory.body.ok, false)

// The debounced writer must land history.json without credentials.
await new Promise(resolve => setTimeout(resolve, 400))
const historyOnDisk = JSON.parse(await fsp.readFile(path.join(tmp, 'history.json'), 'utf8'))
assert.equal(historyOnDisk.version, 1)
assert.equal(historyOnDisk.history.length, 1, JSON.stringify(historyOnDisk))
assert.equal(historyOnDisk.history[0].key, entry.key)
assert.equal(JSON.stringify(historyOnDisk).includes('secret-key'), false, 'history must not store api keys')

/* --------------------------------------------------------------- stream */

const adapter = adapters.get('remote-fake')
const models = await adapter.listModels('remote-fake')
assert.deepEqual(models, [{
  provider: 'remote-fake',
  id: 'fake-model',
  name: 'fake-model-127.0.0.1-' + modelPort,
  inputModalities: ['text', 'image'],
}])
const resolved = await adapter.resolveModel('remote-fake', 'fake-model')
assert.equal(resolved.context.contextWindow, 65536)
assert.equal(resolved.defaultMaxTokens, 4096)
assert.deepEqual(adapter.providerInfo('remote-fake'), { id: 'remote-fake', name: 'fake-model-127.0.0.1-' + modelPort })

const events = []
for await (const event of adapter.stream({
  model: 'fake-model',
  maxTokens: 128,
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  system: 'be brief',
  stop: ['STOP'],
  tools: [{ name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } }],
})) events.push(event)

const text = events.filter(event => event.type === 'text-delta').map(event => event.text).join('')
assert.equal(text, 'Hello remote')
assert.deepEqual(events.at(-1), { type: 'finish', reason: { kind: 'stop' } })
const usage = events.find(event => event.type === 'usage')
assert.deepEqual(usage.usage, { inputTokens: 11, outputTokens: 5, totalTokens: 16 })

const upstream = requests.find(request => request.url === '/v1/messages')
assert.ok(upstream !== undefined, 'upstream request captured')
assert.equal(upstream.headers['x-api-key'], 'secret-key')
const sent = JSON.parse(upstream.body)
assert.equal(sent.model, 'fake-model')
assert.equal(sent.max_tokens, 128)
assert.equal(sent.system, 'be brief')
assert.deepEqual(sent.thinking, { type: 'disabled' })
assert.deepEqual(sent.stop_sequences, ['STOP'])
assert.equal(sent.tools[0].name, 'read_file')
assert.equal(sent.tools[0].input_schema.type, 'object')
assert.equal(sent.messages[0].role, 'user')

// Without an explicit maxTokens the request carries the model's own value.
requests.length = 0
for await (const event of adapter.stream({
  model: 'fake-model',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
})) { /* drain */ }
const autoUpstream = requests.find(request => request.url === '/v1/messages')
assert.ok(autoUpstream !== undefined, 'second upstream request captured')
assert.equal(JSON.parse(autoUpstream.body).max_tokens, 4096, 'per-model max output is used without an explicit maxTokens')

/* ------------------------------------------- image blocks are resolved */
// DSH sends `{type:'image', attachment}`; the plugin must read the bytes from
// the attachment store and put the base64 Anthropic shape on the wire.
assert.deepEqual(resolved.inputModalities, ['text', 'image'], 'route advertises image input')
const attachment = {
  attachmentId: 'att-1',
  mediaType: 'image/png',
  bytes: imageBytes.length,
  width: 1,
  height: 1,
}
const expectedImage = {
  type: 'image',
  source: { type: 'base64', media_type: 'image/png', data: imageBytes.toString('base64') },
}
requests.length = 0
imageReads.length = 0
for await (const event of adapter.stream({
  model: 'fake-model',
  messages: [{
    role: 'user',
    content: [{ type: 'text', text: 'what is this?' }, { type: 'image', attachment }],
  }],
})) { /* drain */ }
const imageUpstream = requests.find(request => request.url === '/v1/messages')
assert.ok(imageUpstream !== undefined, 'image upstream request captured')
const imageSent = JSON.parse(imageUpstream.body)
assert.equal(imageSent.messages[0].content.length, 2, 'text + image blocks sent')
assert.deepEqual(imageSent.messages[0].content[1], expectedImage, 'attachment resolved to base64 image')
assert.equal(JSON.stringify(imageSent).includes('image not sent'), false, 'no placeholder for a readable image')
assert.deepEqual(imageReads.map(read => read.target), [{ width: 1, height: 1, maxBytes: imageBytes.length }],
  'target keeps the source dimensions')

// An image dropped by context compaction keeps a visible note instead of a
// corrupted request.
requests.length = 0
for await (const event of adapter.stream({
  model: 'fake-model',
  messages: [{ role: 'user', content: [{ type: 'image', offloaded: true, attachment }] }],
})) { /* drain */ }
const offloadedSent = JSON.parse(requests.find(request => request.url === '/v1/messages').body)
assert.equal(offloadedSent.messages[0].content[0].type, 'text')
assert.match(offloadedSent.messages[0].content[0].text, /dropped by context compaction/)

// An attachment the store cannot read degrades to a text note, not a crash.
requests.length = 0
for await (const event of adapter.stream({
  model: 'fake-model',
  messages: [{ role: 'user', content: [{ type: 'image', attachment: { ...attachment, attachmentId: 'unreadable' } }] }],
})) { /* drain */ }
const unreadableSent = JSON.parse(requests.find(request => request.url === '/v1/messages').body)
assert.equal(unreadableSent.messages[0].content[0].type, 'text')
assert.match(unreadableSent.messages[0].content[0].text, /attachment unreadable: ATTACHMENT_NOT_FOUND/)

// An image block with no attachment reference falls back to a text placeholder.
requests.length = 0
for await (const event of adapter.stream({
  model: 'fake-model',
  messages: [{ role: 'user', content: [{ type: 'image' }] }],
})) { /* drain */ }
const noSourceUpstream = requests.find(request => request.url === '/v1/messages')
assert.ok(noSourceUpstream !== undefined, 'no-source image upstream request captured')
const noSourceSent = JSON.parse(noSourceUpstream.body)
assert.equal(noSourceSent.messages[0].content[0].type, 'text', 'missing attachment falls back to text')
assert.match(noSourceSent.messages[0].content[0].text, /no attachment reference/)

/* -------------------------------------- thinking level → budget_tokens */
// budget_tokens is derived from the level picker, clamped to [1024, max_tokens-1].
async function streamThinking(overrides, options = {}) {
  await api('/servers', { method: 'POST', body: JSON.stringify({ servers: [{ ...server, ...overrides }] }) })
  requests.length = 0
  const current = adapters.get('remote-fake')
  for await (const event of current.stream({
    model: 'fake-model',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    ...options,
  })) { /* drain */ }
  const request = requests.find(item => item.url === '/v1/messages')
  assert.ok(request !== undefined, 'thinking upstream request captured')
  return JSON.parse(request.body)
}

assert.deepEqual((await streamThinking({ thinkingMode: 'enabled', thinkingLevel: 'low' })).thinking,
  { type: 'enabled', budget_tokens: 2048 }, 'low = 2048')
assert.equal((await streamThinking({ thinkingMode: 'enabled', thinkingLevel: 'high' })).thinking.budget_tokens,
  4095, 'high is clamped below the 4096 max output')
assert.equal((await streamThinking({ thinkingMode: 'enabled', thinkingLevel: 'extra' })).thinking.budget_tokens,
  4095, 'extra = max output - 1')
assert.equal((await streamThinking({ thinkingMode: 'enabled', thinkingLevel: 'low' }, { maxTokens: 1500 })).thinking.budget_tokens,
  1499, 'an explicit maxTokens shrinks the budget too')
assert.equal((await streamThinking({ thinkingMode: 'auto', thinkingLevel: 'extra' })).thinking,
  undefined, 'auto follows the server default and sends no thinking field')
await api('/servers', { method: 'POST', body: JSON.stringify({ servers: [server] }) })

/* -------------------------------------------- password round-trip (SSH) */

const pwServer = {
  ...server,
  id: 'sshbox',
  connection: 'ssh',
  sshHost: '127.0.0.1',
  sshPort: 2222,
  sshUser: 'tester',
  remoteBaseURL: '',
}
await api('/servers', { method: 'POST', body: JSON.stringify({ servers: [server, pwServer] }) })
const pwSaved = await api('/password', { method: 'POST', body: JSON.stringify({ id: 'sshbox', password: 'p@ss word' }) })
assert.equal(pwSaved.body.hasPassword, true)
state = (await api('/state')).body
const sshBox = state.servers.find(item => item.id === 'sshbox')
assert.equal(sshBox.hasPassword, true)
assert.equal(JSON.stringify(state).includes('p@ss word'), false, 'password never leaves the host')

// A bad SSH port must fail with an actionable error instead of hanging.
const badTest = await api('/test', {
  method: 'POST',
  body: JSON.stringify({ server: { ...pwServer, sshPort: 1 } }),
})
assert.equal(badTest.body.ok, false)
assert.match(String(badTest.body.error), /SSH|密码|超时|timed out|ECONN/i)

/* ------------------------------------------- delete / disable withdraws */

const disposalsBefore = adapterDisposals.length

// Disabling a server must withdraw its provider so the selector stops offering it.
const disabled = await api('/servers', { method: 'POST', body: JSON.stringify({ servers: [{ ...server, enabled: false }] }) })
assert.equal(disabled.status, 200, JSON.stringify(disabled.body))
assert.equal(adapters.has('remote-fake'), false, 'disabled server is released from the registry')
assert.ok(adapterDisposals.length > disposalsBefore, JSON.stringify(adapterDisposals))
assert.deepEqual(adapterDisposals.at(-1), ['remote-fake'])
let afterDisable = await api('/state')
assert.deepEqual(afterDisable.body.providers, [], 'disabled provider is not advertised')

// Re-enabling registers it again (the real registry frees the route on disposal).
const reEnabled = await api('/servers', { method: 'POST', body: JSON.stringify({ servers: [server] }) })
assert.equal(reEnabled.status, 200, JSON.stringify(reEnabled.body))
assert.equal(adapters.has('remote-fake'), true, 're-enabled server registers again')
assert.equal((await api('/state')).body.providers[0], 'remote-fake')

// Saving an empty list deletes the server: provider gone, secret gone, /test 404.
const removed = await api('/servers', { method: 'POST', body: JSON.stringify({ servers: [] }) })
assert.equal(removed.status, 200, JSON.stringify(removed.body))
assert.equal(adapters.has('remote-fake'), false, 'deleted server is released from the registry')
assert.deepEqual(adapterDisposals.at(-1), ['remote-fake'])
const afterDelete = await api('/state')
assert.deepEqual(afterDelete.body.servers, [])
assert.deepEqual(afterDelete.body.providers, [])
const secretsOnDisk = JSON.parse(await fsp.readFile(path.join(tmp, 'secrets.json'), 'utf8'))
assert.equal(secretsOnDisk.fake, undefined, 'the deleted server password is forgotten: ' + JSON.stringify(Object.keys(secretsOnDisk)))

// Cleanup
modelServer.close()
hostServer.close()
console.log('smoke ok — tmp dir:', tmp)
process.exit(0)
