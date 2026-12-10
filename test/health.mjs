/**
 * Offline test for the health probe engine (GUI status iteration).
 *
 * Boots the plugin's host surface against a fake vLLM endpoint and verifies:
 *   - /state reports per-server health snapshots
 *   - a direct server probing a live endpoint becomes 'online' with models
 *   - POST /probe force-refreshes one server
 *   - when the endpoint dies the probe flips to 'offline' with an error
 *   - an SSH server without a saved password reports 'offline' cleanly
 *
 * Run: node test/health.mjs
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fsp from 'node:fs/promises'
import assert from 'node:assert/strict'

const plugin = await import('../index.js')

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-remote-model-health-'))

/* --------------------------------------------------- fake model endpoint */

const modelServer = http.createServer((req, res) => {
  if (req.url.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'fake-model' }, { id: 'fake-model-2' }] }))
    return
  }
  res.writeHead(404)
  res.end()
})
await new Promise(resolve => modelServer.listen(0, '127.0.0.1', resolve))
const modelPort = modelServer.address().port

/* ---------------------------------------------------------- fake cordis */

let hostHandler = null
const ctx = {
  llm: { registerAdapter() {} },
  webServer: { register(route) { hostHandler = route.handler } },
  effect(callback) { callback() },
  logger: { info() {} },
}

plugin.apply(ctx, { dataDir: tmp, probeIntervalMs: 5000 })
assert.ok(hostHandler !== null, 'host route registered')

const hostServer = http.createServer((req, res) => hostHandler(req, res))
await new Promise(resolve => hostServer.listen(0, '127.0.0.1', resolve))
const host = 'http://127.0.0.1:' + hostServer.address().port + '/dsh-remote-model/api'

async function api(route, init) {
  const response = await fetch(host + route, { headers: { 'content-type': 'application/json' }, ...init })
  return { status: response.status, body: await response.json() }
}

let state = null
for (let attempt = 0; attempt < 50; attempt += 1) {
  const result = await api('/state')
  if (result.status === 200 && Array.isArray(result.body.servers)) { state = result.body; break }
  await new Promise(resolve => setTimeout(resolve, 50))
}
assert.ok(state !== null, 'GET /state works')

const direct = {
  id: 'direct-1',
  label: 'Direct lab',
  enabled: true,
  connection: 'direct',
  remoteBaseURL: 'http://127.0.0.1:' + modelPort + '/v1',
  apiKey: 'local',
  models: [{ id: 'fake-model', name: 'Fake', contextWindow: 65536, maxTokens: 4096 }],
}
const sshNoPassword = {
  id: 'ssh-nopass',
  label: 'SSH no password',
  enabled: true,
  connection: 'ssh',
  sshHost: '127.0.0.1',
  sshPort: 22,
  sshUser: 'nobody',
  remoteHost: '127.0.0.1',
  remotePort: 8001,
  models: [{ id: 'qwen38', name: 'Qwen3.8-27B', contextWindow: 260096, maxTokens: 49152 }],
}

const saved = await api('/servers', { method: 'POST', body: JSON.stringify({ servers: [direct, sshNoPassword] }) })
assert.equal(saved.status, 200, JSON.stringify(saved.body))

async function waitFor(predicate, label, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const current = (await api('/state')).body
    if (predicate(current)) return current
    if (Date.now() > deadline) throw new Error('timeout waiting for ' + label)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

/* 1) /state carries a health block; live endpoint probes online */
const onlineState = await waitFor(
  body => body.health?.['direct-1']?.state === 'online',
  'direct-1 to go online')
assert.ok(onlineState.health, '/state has no health block')
assert.deepEqual(onlineState.health['direct-1'].models, ['fake-model', 'fake-model-2'])
assert.equal(typeof onlineState.health['direct-1'].checkedAt, 'number')
assert.ok((onlineState.health['direct-1'].latencyMs ?? 0) >= 0)

/* 2) SSH server without a saved password: offline with a clean reason */
const sshState = await waitFor(
  body => body.health?.['ssh-nopass']?.state === 'offline',
  'ssh-nopass to report offline')
assert.ok(/密码/.test(sshState.health['ssh-nopass'].error ?? ''), 'expected a password hint, got: ' + sshState.health['ssh-nopass'].error)

/* 3) force probe of one server through POST /probe */
const forced = await api('/probe', { method: 'POST', body: JSON.stringify({ id: 'direct-1' }) })
assert.equal(forced.status, 200, JSON.stringify(forced.body))
assert.equal(forced.body.health['direct-1'].state, 'online')

const missing = await api('/probe', { method: 'POST', body: JSON.stringify({ id: 'nope' }) })
assert.equal(missing.status, 404)

/* 4) endpoint dies -> next probe flips to offline with an error */
await new Promise(resolve => modelServer.close(resolve))
const after = await api('/probe', { method: 'POST', body: JSON.stringify({ id: 'direct-1' }) })
assert.equal(after.body.health['direct-1'].state, 'offline', JSON.stringify(after.body.health))
assert.ok(typeof after.body.health['direct-1'].error === 'string' && after.body.health['direct-1'].error.length > 0)

hostServer.close()
console.log('health probe ok — online models:',
  onlineState.health['direct-1'].models.join(','),
  '| offline reason:', after.body.health['direct-1'].error.slice(0, 60))
