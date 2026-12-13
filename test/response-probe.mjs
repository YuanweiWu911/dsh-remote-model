/**
 * Response-probe test: the host half walks a real HTTP(S) direct endpoint, so
 * this test feeds it a local stand-in that streams Anthropic-style SSE for a
 * healthy call and answers 429 for a busy one. No tokens of a real model are
 * spent, but the code path (streamed request, TTFT, failure classification,
 * history window, server-type validation) is the production one.
 *
 * Run: node test/response-probe.mjs
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fsp from 'node:fs/promises'
import assert from 'node:assert/strict'

/** A fake model endpoint: `ok` streams one SSE frame after 25 ms, else 429. */
function fakeEndpoint(mode) {
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/messages')) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{"error":"not found"}')
      return
    }
    if (mode === 'busy') {
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end('{"error":"overloaded"}')
      return
    }
    const delay = Number(req.headers['x-fake-delay'] ?? 25)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    setTimeout(() => {
      res.write('event: message_start\ndata: {"type":"message_start","message":{"role":"assistant"}}\n\n')
      res.write('event: message_stop\ndata: {"type":"message_stop"}\n\n')
      res.end()
    }, delay)
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

const okServer = await fakeEndpoint('ok')
const busyServer = await fakeEndpoint('busy')
const okBase = 'http://127.0.0.1:' + okServer.address().port + '/v1'
const busyBase = 'http://127.0.0.1:' + busyServer.address().port + '/v1'

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-remote-model-probe-'))
const direct = (id, baseURL, model) => ({
  id,
  label: id,
  enabled: true,
  connection: 'direct',
  remoteBaseURL: baseURL,
  apiKey: 'test-key',
  models: [{ id: model, name: model, pinned: true }],
})
await fsp.writeFile(path.join(tmp, 'servers.json'), JSON.stringify({
  version: 1,
  servers: [
    direct('d1', okBase, 'fake-fast'),
    direct('d2', busyBase, 'fake-busy'),
    {
      id: 's1',
      label: 'ssh box',
      enabled: true,
      connection: 'ssh',
      sshHost: '192.0.2.1',
      sshPort: 22,
      sshUser: 'user',
      remotePort: 8001,
      models: [{ id: 'qwen38', name: 'qwen38' }],
    },
  ],
}))

const plugin = await import('../index.js')

let handler = null
const disposers = []
const ctx = {
  root: { llm: { registerAdapter() {} }, connection: undefined },
  webServer: {
    register(route) {
      handler = route.handler
      return () => { handler = null }
    },
  },
  effect(callback) {
    const cleanup = callback()
    if (typeof cleanup === 'function') disposers.push(cleanup)
  },
  logger: { info() {} },
}
// 0 disables automatic sampling: this test drives every probe explicitly.
plugin.apply(ctx, { dataDir: tmp, responseProbeIntervalMs: 0 })
assert.ok(handler !== null, 'route registered')

const server = http.createServer((req, res) => handler(req, res))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + server.address().port + '/dsh-remote-model/api'
const api = async (route, init) => (await fetch(base + route, init)).json()

// Activation loads servers.json asynchronously: wait for it before probing.
for (let attempt = 0; attempt < 100; attempt += 1) {
  const state = await api('/state')
  if (state && Array.isArray(state.servers) && state.servers.length === 3) break
  await new Promise((resolve) => setTimeout(resolve, 20))
}

async function probe(id) {
  return api('/response-probe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id }),
  })
}

// A healthy probe measures both phases and reports HTTP 200.
const healthy = await probe('d1')
assert.equal(healthy.ok, true, 'healthy probe: ' + JSON.stringify(healthy))
assert.ok(healthy.point && healthy.point.ok === true, 'point should be ok: ' + JSON.stringify(healthy.point))
assert.equal(healthy.point.status, 200)
assert.ok(Number.isFinite(healthy.point.ttft) && healthy.point.ttft >= 0, 'ttft measured: ' + JSON.stringify(healthy.point))
assert.ok(Number.isFinite(healthy.point.ms) && healthy.point.ms >= healthy.point.ttft,
  'total >= ttft: ' + JSON.stringify(healthy.point))

// One probe per server: the manual call still runs exactly one request.
const second = await probe('d1')
assert.equal(second.ok, true, 'repeat probe: ' + JSON.stringify(second))

// A 429 is recorded as a busy sample: no latency, but the status survives.
const busy = await probe('d2')
assert.equal(busy.ok, false, 'busy probe must report failure: ' + JSON.stringify(busy))
assert.equal(busy.point.status, 429)
assert.equal(busy.point.ok, false)
assert.equal(busy.point.ttft, null, 'a rejected request has no first byte')

// Only direct servers can be probed; SSH load comes from nvidia-smi instead.
const ssh = await probe('s1')
assert.equal(ssh.ok, false)
assert.match(String(ssh.error), /HTTP 直连/, 'ssh must be rejected: ' + JSON.stringify(ssh))

const missing = await probe('nope')
assert.equal(missing.ok, false)
assert.match(String(missing.error), /不存在/, 'unknown id must 404: ' + JSON.stringify(missing))

// History: one series per direct server, newest-last, window honoured.
const history = await api('/response-history?window=10m')
assert.equal(history.ok, true)
assert.equal(history.window, '10m')
assert.ok(Array.isArray(history.series))
const d1 = history.series.find((series) => series.id === 'd1')
const d2 = history.series.find((series) => series.id === 'd2')
assert.ok(d1 && d1.points.length >= 2, 'd1 history: ' + JSON.stringify(history.series))
assert.ok(d2 && d2.points.length >= 1, 'd2 history: ' + JSON.stringify(history.series))
assert.equal(history.series.length, 2, 'SSH server must not appear: ' + JSON.stringify(history.series.map((s) => s.id)))
assert.equal(d2.points[d2.points.length - 1].status, 429, 'busy sample kept in history')

const fallback = await api('/response-history?window=bogus')
assert.equal(fallback.window, '30m', 'unknown window falls back to 30m')

server.close()
for (const cleanup of disposers.reverse()) {
  try { cleanup() } catch { /* best effort teardown */ }
}
okServer.close()
busyServer.close()
await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
console.log('response probe ok — TTFT, 429 classification, history and validation verified')
process.exitCode = 0
