/**
 * Offline test for "the configured model id is not the id the endpoint serves",
 * the failure mode that produced
 *   HTTP 404 {"error":{"message":"The model `model-1` does not exist."}}
 * while the plugin kept reporting the server as online.
 *
 * Verifies:
 *   - a blank model id is refused at save time (no invented `model-N`)
 *   - duplicate model ids inside one server are refused
 *   - a 1:1 drift is repaired by the probe itself and persisted to disk
 *   - llama.cpp's meta.n_ctx (no max_model_len) also feeds the auto-sync
 *   - an ambiguous drift is reported as `mismatch` and fixed by POST /models/sync,
 *     keeping display names and taking contextWindow from max_model_len
 *   - an endpoint 404 now reads "模型名不匹配", not "check your SSH password"
 *   - saving duplicated display labels yields a warning, not a silent save
 *
 * Run: node test/naming.mjs
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fsp from 'node:fs/promises'
import assert from 'node:assert/strict'

const plugin = await import('../index.js')

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-remote-model-naming-'))

/* ------------------------------------------------------ fake endpoints */

function sse(res) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const send = (event, data) => res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n')
  send('message_start', { type: 'message_start', message: { id: 'msg_1', usage: { input_tokens: 3 } } })
  send('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } })
  send('content_block_stop', { type: 'content_block_stop', index: 0 })
  send('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } })
  send('message_stop', { type: 'message_stop' })
  res.end()
}

/** Serves exactly one model, the way the 124:8001 vLLM did. */
const singleServer = http.createServer((req, res) => {
  if (req.url.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'qwen38', root: '/models/Qwen3.8-27B-FP8', max_model_len: 262144 }] }))
    return
  }
  sse(res)
})
await new Promise(resolve => singleServer.listen(0, '127.0.0.1', resolve))
const singlePort = singleServer.address().port

/** Serves the llama.cpp shape: no max_model_len, only meta.n_ctx. */
const ctxServer = http.createServer((req, res) => {
  if (req.url.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'qwen38-gguf', meta: { n_ctx: 262144, n_ctx_train: 262144 } }] }))
    return
  }
  res.writeHead(404)
  res.end()
})
await new Promise(resolve => ctxServer.listen(0, '127.0.0.1', resolve))
const ctxServerPort = ctxServer.address().port

/** Serves two models and rejects an unknown model name exactly like vLLM. */
let lastMessageBody = null
const multiServer = http.createServer((req, res) => {
  let body = ''
  req.on('data', chunk => { body += chunk })
  req.on('end', () => {
    if (req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [
          { id: 'alpha', max_model_len: 65536 },
          { id: 'beta', max_model_len: 8192 },
        ],
      }))
      return
    }
    if (req.url.endsWith('/messages')) {
      let model = ''
      try {
        lastMessageBody = JSON.parse(body)
        model = lastMessageBody.model
      } catch { model = '' }
      if (model !== 'alpha' && model !== 'beta') {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ type: 'error', error: { type: 'NotFoundError', message: 'The model `' + model + '` does not exist.' } }))
        return
      }
      sse(res)
      return
    }
    res.writeHead(404)
    res.end()
  })
})
await new Promise(resolve => multiServer.listen(0, '127.0.0.1', resolve))
const multiPort = multiServer.address().port

/* ---------------------------------------------------------- fake cordis */

const adapters = new Map()
let hostHandler = null
const ctx = {
  emit() {},
  llm: {
    registerAdapter(ids, adapter) {
      for (const id of ids) adapters.set(id, adapter)
      return { replace() {} }
    },
  },
  webServer: { register(route) { hostHandler = route.handler } },
  effect(callback) { callback() },
  logger: { info() {} },
}

plugin.apply(ctx, { dataDir: tmp, probeIntervalMs: 60000 })
assert.ok(hostHandler !== null, 'host route registered')

const hostServer = http.createServer((req, res) => hostHandler(req, res))
await new Promise(resolve => hostServer.listen(0, '127.0.0.1', resolve))
const host = 'http://127.0.0.1:' + hostServer.address().port + '/dsh-remote-model/api'

async function api(route, init) {
  const response = await fetch(host + route, { headers: { 'content-type': 'application/json' }, ...init })
  return { status: response.status, body: await response.json() }
}

async function state() {
  const result = await api('/state')
  assert.equal(result.status, 200, JSON.stringify(result.body))
  return result.body
}

function direct(id, label, port, models) {
  return {
    id,
    label,
    enabled: true,
    connection: 'direct',
    remoteBaseURL: 'http://127.0.0.1:' + port + '/v1',
    apiKey: 'local',
    models,
  }
}

/* ---------------------------------------- 1. blank id is refused ---------- */

const blank = await api('/servers', {
  method: 'POST',
  body: JSON.stringify({ servers: [direct('gap', 'Gap', multiPort, [{ id: '  ', name: '未命名' }])] }),
})
assert.equal(blank.status, 400, JSON.stringify(blank.body))
assert.match(blank.body.errors.join('；'), /模型 ID/, blank.body.errors.join('；'))

/* ------------------------------------ 2. duplicate ids are refused -------- */

const duplicate = await api('/servers', {
  method: 'POST',
  body: JSON.stringify({
    servers: [direct('dup', 'Dup', multiPort, [{ id: 'alpha' }, { id: 'alpha' }])],
  }),
})
assert.equal(duplicate.status, 400, JSON.stringify(duplicate.body))
assert.match(duplicate.body.errors.join('；'), /重复/, duplicate.body.errors.join('；'))

/* ------------------------- 3. probe repairs a 1:1 drift by itself --------- */

const saved = await api('/servers', {
  method: 'POST',
  body: JSON.stringify({
    servers: [direct('solo', '124-qwen38-8bit', singlePort, [
      { id: 'model-1', name: '本地显示名', contextWindow: 131072, maxTokens: 8192 },
    ])],
  }),
})
assert.equal(saved.status, 200, JSON.stringify(saved.body))

// Saving re-probes in the background; wait for that probe to repair the id.
let current = null
let solo = null
let soloHealth = null
for (let attempt = 0; attempt < 100; attempt += 1) {
  current = await state()
  solo = current.servers.find(server => server.id === 'solo')
  if (solo !== undefined && solo.models[0].id === 'qwen38' && current.health.solo.state === 'online') {
    soloHealth = current.health.solo
    break
  }
  await new Promise(resolve => setTimeout(resolve, 30))
}
assert.ok(soloHealth !== null, 'the probe repaired the configured id')
// Display names are derived from the endpoint, never stored/edited by hand.
const soloListed = await adapters.get('remote-solo').listModels('remote-solo')
assert.equal(soloListed[0].name, 'qwen38-127.0.0.1-' + singlePort, JSON.stringify(soloListed))
assert.equal(solo.mismatch, null, 'no mismatch once repaired')
assert.equal(soloHealth.reconciled?.from, 'model-1', JSON.stringify(soloHealth))
assert.equal(soloHealth.reconciled?.to, 'qwen38', JSON.stringify(soloHealth))
assert.equal(soloHealth.meta.qwen38.maxModelLen, 262144)
assert.equal(solo.models[0].maxTokens, 262144, 'max output follows max_model_len, not the manual 8192')
assert.equal(solo.models[0].contextWindow, 262144, 'context window follows max_model_len on a plain probe')

const onDisk = JSON.parse(await fsp.readFile(path.join(tmp, 'servers.json'), 'utf8'))
assert.equal(onDisk.servers[0].models[0].id, 'qwen38', 'repaired id is persisted')
assert.equal(onDisk.servers[0].models[0].maxTokens, 262144, 'auto-set max output is persisted')
assert.equal(onDisk.servers[0].models[0].contextWindow, 262144, 'auto-set context window is persisted')

/* -------- 3b. llama.cpp meta.n_ctx (no max_model_len) also auto-syncs ----- */

const savedCtx = await api('/servers', {
  method: 'POST',
  body: JSON.stringify({
    servers: [
      direct('solo', '124-qwen38-8bit', singlePort, [
        { id: 'qwen38', name: '本地显示名', contextWindow: 131072, maxTokens: 8192 },
      ]),
      direct('ctxonly', 'llama.cpp 风格端点', ctxServerPort, [
        { id: 'qwen38-gguf', name: 'Qwen3.8-27B', contextWindow: 131072, maxTokens: 32768 },
      ]),
    ],
  }),
})
assert.equal(savedCtx.status, 200, JSON.stringify(savedCtx.body))

let ctxonly = null
for (let attempt = 0; attempt < 100; attempt += 1) {
  current = await state()
  ctxonly = current.servers.find(server => server.id === 'ctxonly')
  if (ctxonly !== undefined && current.health.ctxonly?.meta['qwen38-gguf']?.maxModelLen === 262144) break
  await new Promise(resolve => setTimeout(resolve, 30))
}
assert.equal(ctxonly?.models[0].contextWindow, 262144, 'llama.cpp meta.n_ctx syncs the context window')
assert.equal(ctxonly?.models[0].maxTokens, 262144, 'llama.cpp meta.n_ctx syncs the max output')
assert.equal(current.health.ctxonly?.meta['qwen38-gguf']?.maxModelLen, 262144, JSON.stringify(current.health.ctxonly))

const ctxOnDisk = JSON.parse(await fsp.readFile(path.join(tmp, 'servers.json'), 'utf8'))
const ctxOnDiskServer = ctxOnDisk.servers.find(server => server.id === 'ctxonly')
assert.equal(ctxOnDiskServer.models[0].contextWindow, 262144, 'meta.n_ctx sync is persisted')
assert.equal(ctxOnDiskServer.models[0].maxTokens, 262144, 'meta.n_ctx max output is persisted')

/* ------------------- 4. ambiguous drift: mismatch + /models/sync --------- */

await api('/servers', {
  method: 'POST',
  body: JSON.stringify({
    servers: [
      direct('solo', '124-qwen38-8bit', singlePort, [
        { id: 'qwen38', name: '本地显示名', contextWindow: 131072, maxTokens: 8192 },
      ]),
      direct('pair', 'Pair', multiPort, [
        { id: 'first', name: '一号', contextWindow: 131072, maxTokens: 4096 },
        { id: 'second', name: '二号', contextWindow: 131072, maxTokens: 4096 },
      ]),
    ],
  }),
})
await api('/probe', { method: 'POST', body: JSON.stringify({ id: 'pair' }) })

current = await state()
const pair = current.servers.find(server => server.id === 'pair')
assert.deepEqual(pair.mismatch, { missing: ['first', 'second'], extra: ['alpha', 'beta'] })
assert.equal(pair.models[0].id, 'first', 'an ambiguous drift is not renamed behind the user back')

const dryRun = await api('/models/sync', { method: 'POST', body: JSON.stringify({ id: 'pair', apply: false }) })
assert.equal(dryRun.status, 200, JSON.stringify(dryRun.body))
assert.ok(dryRun.body.changes.length >= 2, JSON.stringify(dryRun.body.changes))
assert.ok(dryRun.body.changes.some(change => change.includes('最大输出')), JSON.stringify(dryRun.body.changes))
current = await state()
assert.equal(current.servers.find(server => server.id === 'pair').models[0].id, 'first', 'dry run changes nothing')

const synced = await api('/models/sync', { method: 'POST', body: JSON.stringify({ id: 'pair' }) })
assert.equal(synced.status, 200, JSON.stringify(synced.body))
assert.ok(synced.body.changes.some(change => change.includes('first -> alpha')), JSON.stringify(synced.body.changes))
assert.ok(synced.body.changes.some(change => change.includes('second -> beta')), JSON.stringify(synced.body.changes))

current = await state()
const syncedPair = current.servers.find(server => server.id === 'pair')
assert.deepEqual(syncedPair.models.map(model => model.id), ['alpha', 'beta'])
const pairListed = await adapters.get('remote-pair').listModels('remote-pair')
assert.deepEqual(pairListed.map(model => model.name), [
  'alpha-127.0.0.1-' + multiPort,
  'beta-127.0.0.1-' + multiPort,
], JSON.stringify(pairListed))
assert.equal(syncedPair.models[0].contextWindow, 65536, 'context window follows max_model_len')
assert.equal(syncedPair.models[1].contextWindow, 8192, 'context window follows max_model_len')
assert.equal(syncedPair.models[0].maxTokens, 65536, 'max output follows max_model_len')
assert.equal(syncedPair.models[1].maxTokens, 8192, 'max output follows max_model_len')
assert.equal(syncedPair.mismatch, null)

/* ------------------ 5. a 404 reads as a naming problem, not a tunnel ----- */

const adapter = adapters.get('remote-pair')
assert.ok(adapter !== undefined, 'provider registered')
const events = []
let failure = null
try {
  for await (const event of adapter.stream({
    model: 'bogus',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  })) events.push(event)
} catch (error) {
  failure = error
}
assert.ok(failure !== null, 'a missing model must fail')
assert.match(failure.message, /模型名不匹配/, failure.message)
assert.match(failure.message, /远端实际提供：alpha, beta/, failure.message)
assert.doesNotMatch(failure.message, /SSH 密码/, failure.message)

/* ---------------- 5b. each model's auto max output rides the request ------ */

lastMessageBody = null
const okEvents = []
for await (const event of adapter.stream({
  model: 'beta',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
})) okEvents.push(event)
assert.ok(lastMessageBody !== null, 'the request reached the endpoint')
assert.equal(lastMessageBody.model, 'beta')
assert.equal(lastMessageBody.max_tokens, 8192, 'beta carries its own max_model_len, not alpha\'s 65536')

/* ------------------------------ 6. duplicate display labels warn --------- */

const warned = await api('/servers', {
  method: 'POST',
  body: JSON.stringify({
    servers: [
      direct('twin-a', '双胞胎', multiPort, [{ id: 'alpha' }]),
      direct('twin-b', '双胞胎', multiPort, [{ id: 'alpha' }]),
    ],
  }),
})
assert.equal(warned.status, 200, JSON.stringify(warned.body))
assert.ok(Array.isArray(warned.body.warnings), JSON.stringify(warned.body))
assert.ok(
  warned.body.warnings.some(warning => warning.includes('显示名称')),
  JSON.stringify(warned.body.warnings),
)

singleServer.close()
multiServer.close()
hostServer.close()
console.log('naming ok — ' + tmp)
process.exit(0)
