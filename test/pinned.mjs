/**
 * Offline test for pinned model names (the "模型名称（可选）" path).
 *
 * A pinned model ID is the user's answer to an endpoint whose /models list
 * rotates one arbitrary model per request (NTSC's tcluster does this). The
 * checks below boot the plugin against such an endpoint and verify:
 *   - saving a pinned name keeps exactly that name, no auto-import, no warning
 *   - repeated probes and /models/sync never rewrite the pinned ID
 *   - the "configured model not on the remote list" mismatch stays quiet
 *   - /test really calls the pinned model through POST /messages
 *   - a failing pinned call reports the model in the error
 *   - unpinned servers keep the legacy "rename the stale ID" behaviour
 *
 * Run: node test/pinned.mjs
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fsp from 'node:fs/promises'
import assert from 'node:assert/strict'

const plugin = await import('../index.js')

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-remote-model-pinned-'))

/* --------------------------------------------------------- fake endpoint */

const ROTATION = ['DeepSeek-V4-Flash-0731', 'Qwen3.6-27B', 'Qwen3-VL-8B-Instruct']
let modelsCalls = 0
const messagesSeen = []

const modelServer = http.createServer((req, res) => {
  if (req.url.endsWith('/models')) {
    // Rotate one model per request, like tcluster.ntsc.ac.cn does.
    const id = ROTATION[modelsCalls % ROTATION.length]
    modelsCalls += 1
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id }] }))
    return
  }
  if (req.url.endsWith('/messages') && req.method === 'POST') {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(raw) } catch { /* keep {} */ }
      messagesSeen.push(body)
      if (body.model === 'deepseek-bad') {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ type: 'error', error: { message: 'model not found' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end('event: message_stop\ndata: {}\n\n')
    })
    return
  }
  res.writeHead(404)
  res.end()
})
await new Promise(resolve => modelServer.listen(0, '127.0.0.1', resolve))
const modelPort = modelServer.address().port
const baseURL = 'http://127.0.0.1:' + modelPort + '/v1'

/* ------------------------------------------------------------ fake cordis */

let hostHandler = null
const ctx = {
  llm: { registerAdapter() {} },
  webServer: { register(route) { hostHandler = route.handler } },
  effect(callback) { callback() },
  logger: { info() {} },
}
plugin.apply(ctx, { dataDir: tmp, probeIntervalMs: 600000 })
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

const pinned = {
  id: 'srv-pinned',
  label: 'NTSC',
  enabled: true,
  connection: 'direct',
  remoteBaseURL: baseURL,
  apiKey: 'secret',
  models: [{ id: 'DeepSeek-V4-Flash-0731', name: 'DeepSeek-V4-Flash-0731', pinned: true }],
}

/* 1) saving a pinned name keeps it and does not warn about the remote list */
const saved = await api('/servers', { method: 'POST', body: JSON.stringify({ servers: [pinned] }) })
assert.equal(saved.status, 200, JSON.stringify(saved.body))
assert.ok(!JSON.stringify(saved.body).includes('不在远端列表'), 'pinned save must not warn: ' + JSON.stringify(saved.body))

let body = await state()
let server = body.servers.find(entry => entry.id === 'srv-pinned')
assert.equal(server.models.length, 1, 'pinned save must not import extra models: ' + JSON.stringify(server.models))
assert.equal(server.models[0].id, 'DeepSeek-V4-Flash-0731')
assert.equal(server.models[0].pinned, true)
assert.equal(server.mismatch, null, 'pinned model must not be reported as missing')

/* 2) repeated probes on the rotating endpoint never rewrite the pinned ID */
const served = new Set()
for (let round = 0; round < 4; round += 1) {
  await api('/probe', { method: 'POST', body: JSON.stringify({ id: 'srv-pinned' }) })
  const current = await state()
  const entry = current.servers.find(candidate => candidate.id === 'srv-pinned')
  assert.equal(entry.models.length, 1, 'round ' + round + ': models changed to ' + JSON.stringify(entry.models))
  assert.equal(entry.models[0].id, 'DeepSeek-V4-Flash-0731', 'round ' + round + ': pinned ID was rewritten')
  assert.equal(entry.mismatch, null, 'round ' + round + ': mismatch appeared')
  const health = current.health['srv-pinned']
  assert.equal(health.state, 'online', 'round ' + round + ': ' + JSON.stringify(health))
  served.add(health.models[0])
}
assert.ok(served.size > 1, 'the fake endpoint should have rotated its /models list, saw: ' + [...served].join(','))

/* 3) /models/sync keeps the pinned entry untouched */
const sync = await api('/models/sync', { method: 'POST', body: JSON.stringify({ id: 'srv-pinned' }) })
assert.equal(sync.status, 200, JSON.stringify(sync.body))
assert.deepEqual(sync.body.changes, [], 'sync must not change pinned models: ' + JSON.stringify(sync.body.changes))
body = await state()
server = body.servers.find(entry => entry.id === 'srv-pinned')
assert.equal(server.models[0].id, 'DeepSeek-V4-Flash-0731')

/* 4) /test calls the pinned model through POST /messages */
messagesSeen.length = 0
const good = await api('/test', {
  method: 'POST',
  body: JSON.stringify({ server: { ...pinned, models: [{ id: 'deepseek-good', name: 'deepseek-good', pinned: true }] } }),
})
assert.equal(good.status, 200, JSON.stringify(good.body))
assert.equal(good.body.ok, true, JSON.stringify(good.body))
assert.equal(good.body.checkedModel, true)
assert.equal(good.body.callable, true)
assert.equal(good.body.model, 'deepseek-good')
assert.equal(messagesSeen.length, 1, 'expected one /messages call, saw ' + messagesSeen.length)
assert.equal(messagesSeen[0].model, 'deepseek-good')
assert.ok(messagesSeen[0].max_tokens > 0 && messagesSeen[0].max_tokens <= 16, 'tiny probe budget, got ' + messagesSeen[0].max_tokens)
assert.ok(Array.isArray(messagesSeen[0].messages) && messagesSeen[0].messages.length === 1)

/* 5) a failing pinned call names the model in the error */
const bad = await api('/test', {
  method: 'POST',
  body: JSON.stringify({ server: { ...pinned, models: [{ id: 'deepseek-bad', name: 'deepseek-bad', pinned: true }] } }),
})
assert.equal(bad.status, 200, JSON.stringify(bad.body))
assert.equal(bad.body.ok, false, JSON.stringify(bad.body))
assert.ok(/deepseek-bad/.test(bad.body.error ?? ''), 'error should name the model: ' + bad.body.error)
assert.ok(/400/.test(bad.body.error ?? ''), 'error should carry the status: ' + bad.body.error)

/* 6) unpinned servers still get their stale ID renamed from /models */
const legacy = {
  id: 'srv-auto',
  label: 'Auto',
  enabled: true,
  connection: 'direct',
  remoteBaseURL: baseURL,
  apiKey: 'local',
  models: [{ id: 'stale-name', name: 'stale-name' }],
}
const savedLegacy = await api('/servers', {
  method: 'POST',
  body: JSON.stringify({ servers: [pinned, legacy] }),
})
assert.equal(savedLegacy.status, 200, JSON.stringify(savedLegacy.body))
body = await state()
const auto = body.servers.find(entry => entry.id === 'srv-auto')
assert.equal(auto.models.length, 1, 'auto import replaced, not appended: ' + JSON.stringify(auto.models))
assert.ok(ROTATION.includes(auto.models[0].id), 'legacy stale name should be renamed to a served one, got ' + auto.models[0].id)
assert.equal(auto.models[0].pinned, false)

hostServer.close()
await new Promise(resolve => modelServer.close(resolve))
console.log('pinned model ok — pinned id kept across', served.size, 'rotations; /test called', messagesSeen.length, 'model(s)')
