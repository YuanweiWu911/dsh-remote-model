/**
 * GPU sampling test: the sampler is fed canned SSH output through the
 * `gpuExec` override, so the port -> PID -> GPU mapping can be asserted
 * without a real host.
 *
 * Covers the two regressions fixed in 0.4.4:
 *  - one label per PORT: a host running two logical servers (124:8001 qwen38
 *    and 124:8004 qwen4) must not leak the later server's label onto the
 *    earlier server's cards;
 *  - a service that owns several GPUs yields one entry per GPU instead of only
 *    the last row nvidia-smi reported.
 *
 * Run: node test/gpu-sampling.mjs
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fsp from 'node:fs/promises'
import assert from 'node:assert/strict'

const plugin = await import('../index.js')

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-remote-model-gpu-'))

const mkServer = (id, host, port, model) => ({
  id,
  label: model + '-' + host + '-' + port,
  enabled: true,
  connection: 'ssh',
  sshHost: host,
  sshPort: 22,
  sshUser: 'user',
  remoteHost: '127.0.0.1',
  remotePort: port,
  models: [{ id: model, name: model }],
})

await fsp.writeFile(path.join(tmp, 'servers.json'), JSON.stringify({
  version: 1,
  servers: [
    mkServer('s1', '192.168.1.124', 8001, 'qwen38-gguf'),
    mkServer('s2', '192.168.1.124', 8002, 'qwen38-gguf'),
    mkServer('s4', '192.168.1.124', 8004, 'qwen4-gguf'),
    mkServer('s6', '192.168.1.124', 8005, 'qwen38-gguf'),
    mkServer('s3', '192.168.1.125', 8001, 'qwen38-gguf'),
    mkServer('s5', '192.168.1.125', 8002, 'qwen38-gguf'),
  ],
}))

// Canned nvidia-smi / llama.cpp output. PID 1111 owns BOTH GPUs (one
// compute-apps row per GPU), while 2222/3333 own one GPU each.
const canned = [
  '##GPU',
  '0, NVIDIA GeForce RTX 4090, 12288 MiB, 24564 MiB, 32 %, GPU-aaaa',
  '1, NVIDIA GeForce RTX 4090, 23000 MiB, 24564 MiB, 93 %, GPU-bbbb',
  '##APP',
  '1111, GPU-aaaa, 12288 MiB',
  '1111, GPU-bbbb, 12288 MiB',
  '2222, GPU-aaaa, 20480 MiB',
  '3333, GPU-bbbb, 23000 MiB',
  '##PROC',
  ' 1111 /usr/local/bin/llama-server --host 0.0.0.0 --port 8004 -m qwen4.gguf',
  ' 2222 /usr/local/bin/llama-server --host 0.0.0.0 --port 8001 -m qwen38.gguf',
  ' 3333 /usr/local/bin/llama-server --host 0.0.0.0 --port 8002 -m qwen38.gguf',
  // An on-demand wrapper also carries --port 8002; it is NOT in the
  // compute-apps table, so the mapping must still pick the backend PID 3333.
  ' 3330 /usr/bin/python3 -B /home/ywwu/scripts/llama_on_demand.py /home/ywwu/llama.cpp/build/bin/llama-server --port 8002',
  '##S8001',
  '[{"is_processing": false}]',
  '##S8002',
  '[{"is_processing": true}]',
  '##S8004',
  '[{"is_processing": true}]',
  '##S8005',
  '[]',
  '##P8005',
  '{"is_sleeping": true}',
].join('\n')

const gpuExec = async () => ({ ok: true, out: canned })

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
    // Mailbox effect: run now, keep the returned disposer for teardown.
    const cleanup = callback()
    if (typeof cleanup === 'function') disposers.push(cleanup)
  },
  logger: { info() {} },
}

plugin.apply(ctx, { dataDir: tmp, gpuExec })
assert.ok(handler !== null, 'route registered')

const server = http.createServer((req, res) => handler(req, res))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + server.address().port + '/dsh-remote-model/api'
const api = async (route) => (await fetch(base + route)).json()

// The first GPU poll fires 500 ms after activation; poll instead of sleeping.
let snapshot = null
for (let attempt = 0; attempt < 100; attempt += 1) {
  const payload = await api('/gpu-state')
  snapshot = payload.snapshot
  if (snapshot && Array.isArray(snapshot.servers) && snapshot.servers.length === 2
    && snapshot.servers.every((s) => s.models.length > 0)) break
  await new Promise((resolve) => setTimeout(resolve, 50))
}

assert.ok(snapshot && snapshot.servers.length === 2, 'two hosts sampled: ' + JSON.stringify(snapshot))
const host124 = snapshot.servers.find((s) => s.host === '192.168.1.124')
const host125 = snapshot.servers.find((s) => s.host === '192.168.1.125')
assert.ok(host124 && host125, 'both hosts present')

// One entry for 8001, one for 8002, one standby 8005, and TWO for the
// 2-GPU service on 8004.
assert.equal(host124.models.length, 5, '124 entries: ' + JSON.stringify(host124.models.map((m) => [m.port, m.gpu?.index])))
const m8001 = host124.models.filter((m) => m.port === 8001)
const m8002 = host124.models.filter((m) => m.port === 8002)
const m8004 = host124.models.filter((m) => m.port === 8004)
const m8005 = host124.models.filter((m) => m.port === 8005)
assert.equal(m8001.length, 1, '8001 has one entry')
assert.equal(m8002.length, 1, '8002 has one entry')
assert.equal(m8005.length, 1, '8005 has one entry')
assert.equal(m8004.length, 2, '8004 (2-GPU service) has two entries, not one: ' + JSON.stringify(m8004))
assert.deepEqual(m8004.map((m) => m.gpu.index).sort(), [0, 1], '8004 maps to GPU0 and GPU1')
assert.equal(m8002[0].gpu && m8002[0].gpu.index, 1, '8002 maps to the backend GPU despite the wrapper PID line')
assert.equal(m8005[0].state, 'standby', '8005 ([]) with /props is_sleeping=true is standby, not fault')
assert.equal(m8005[0].gpu, null, 'standby 8005 has no GPU yet')

// Per-port labels: the 8001/8002 cards must NOT carry the qwen4 label of 8004.
assert.equal(m8001[0].label, 'qwen38-gguf-192.168.1.124-8001')
assert.equal(m8002[0].label, 'qwen38-gguf-192.168.1.124-8002')
for (const m of m8004) assert.equal(m.label, 'qwen4-gguf-192.168.1.124-8004')
assert.equal(host124.models[0].model, 'qwen38-gguf', 'model name comes from its own server')

const history = await api('/gpu-history?window=10m')
const seriesOf = (host, port, gpu) => history.series.find((s) => s.host === host && s.port === port && s.gpu === gpu)
for (const [port, gpu] of [[8001, 0], [8002, 1], [8004, 0], [8004, 1], [8005, null]]) {
  const found = seriesOf('192.168.1.124', port, gpu)
  assert.ok(found, 'history series missing for 124:' + port + ':gpu' + gpu + ' — keys: '
    + history.series.map((s) => s.host + ':' + s.port + ':' + s.gpu).join(', '))
  assert.ok(found.points.length > 0, 'series has points: ' + port + ':gpu' + gpu)
}
assert.equal(history.series.filter((s) => s.port === 8004).length, 2, '8004 keeps one history series per GPU')

server.close()
for (const cleanup of disposers.reverse()) {
  try { cleanup() } catch { /* best effort teardown */ }
}
await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
console.log('gpu sampling ok — per-port labels and multi-GPU cards verified')
process.exitCode = 0
