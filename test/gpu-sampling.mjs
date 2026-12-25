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
 * 0.4.8 adds the strata regression: a Python wrapper (strata.py serve) owns
 *  --port, and its CHILD (strata-glimmer, no --port of its own) is the process
 *  that actually occupies the GPU. The mapping must walk the process tree.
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
    mkServer('s7', '192.168.1.125', 8008, 'glimmer-gsq-rco-iq3_s'),
  ],
}))

// Canned nvidia-smi / llama.cpp / strata output. PID 1111 owns BOTH GPUs (one
// compute-apps row per GPU), while 2222/3333 own one GPU each and 4176566
// (strata-glimmer, a child of the strata.py serve wrapper) owns GPU2.
const canned = [
  '##GPU',
  '0, NVIDIA GeForce RTX 4090, 12288 MiB, 24564 MiB, 32 %, GPU-aaaa',
  '1, NVIDIA GeForce RTX 4090, 23000 MiB, 24564 MiB, 93 %, GPU-bbbb',
  '2, NVIDIA GeForce RTX 4090, 16334 MiB, 24564 MiB, 45 %, GPU-cccc',
  '##APP',
  '1111, GPU-aaaa, 12288 MiB',
  '1111, GPU-bbbb, 12288 MiB',
  '2222, GPU-aaaa, 20480 MiB',
  '3333, GPU-bbbb, 23000 MiB',
  '4176566, GPU-cccc, 16334 MiB',
  '##PROC',
  // Full process tree: pid, ppid, args.
  ' 1111 1 /usr/local/bin/llama-server --host 0.0.0.0 --port 8004 -m qwen4.gguf',
  ' 2222 1 /usr/local/bin/llama-server --host 0.0.0.0 --port 8001 -m qwen38.gguf',
  ' 3333 3330 /usr/local/bin/llama-server --host 0.0.0.0 --port 8002 -m qwen38.gguf',
  // An on-demand wrapper also carries --port 8002; it is NOT in the
  // compute-apps table, so the mapping must still pick the backend PID 3333.
  ' 3330 1 /usr/bin/python3 -B /home/ywwu/scripts/llama_on_demand.py /home/ywwu/llama.cpp/build/bin/llama-server --port 8002',
  // strata: the Python wrapper owns --port 8008; its child strata-glimmer
  // carries NO --port and is the only one in the compute-apps table.
  ' 4176542 1 /home/ywwu/.local/share/strata/terminal/0.1.93/python/bin/python3.12 /home/ywwu/.local/share/strata/terminal/0.1.93/python/strata.py serve --profile /home/ywwu/strata/strata-glimmer-gsq-rco-iq3_s.json --host 0.0.0.0 --port 8008',
  ' 4176566 4176542 /home/ywwu/.local/share/strata/components/shapes/glimmer/engine/0.1.93-linux-x86_64-cuda-cuda13/strata-glimmer --serve --model /media/ywwu/data/Muse-Glimmer-1.5-30B-GSQ-RCO-IQ3_S.gguf --ctx 131072 --parallel 1 --kv auto --vision-mode gpu',
  '##S8001',
  '[{"is_processing": false}]',
  '##S8002',
  '[{"is_processing": true}]',
  '##S8004',
  '[{"is_processing": true}]',
  '##S8008',
  '[{"id": 0, "n_ctx": 131072, "is_processing": false, "n_prompt_tokens": 86999}]',
  '##S8005',
  '[]',
  '##P8005',
  '{"is_sleeping": true}',
  '##P8008',
  '{"is_sleeping": false, "model_alias": "glimmer-gsq-rco-iq3_s"}',
].join('\n')

const cmds = []
let lastCmd = null
const gpuExec = async (_host, cmd) => {
  cmds.push(cmd)
  lastCmd = cmd
  return { ok: true, out: canned }
}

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

// strata: the 8008 wrapper's CHILD owns GPU2 — the mapping must walk the
// process tree even though strata-glimmer carries no --port of its own.
const m8008 = host125.models.filter((m) => m.port === 8008)
assert.equal(m8008.length, 1, '8008 has one entry: ' + JSON.stringify(host125.models.map((m) => [m.port, m.gpu?.index])))
assert.equal(m8008[0].gpu && m8008[0].gpu.index, 2, '8008 maps to the child process GPU (index 2)')
assert.equal(m8008[0].state, 'idle', '8008 (strata /slots answered) is idle, not fault')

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
const s8008 = seriesOf('192.168.1.125', 8008, 2)
assert.ok(s8008 && s8008.points.length > 0, 'history series for 125:8008:gpu2 (strata child mapping)')

// 0.4.8: the sampling command carries the full process tree and the
// x-api-key header (default 'local') so auth-gated endpoints answer.
assert.ok(lastCmd, 'sampling command captured')
assert.ok(lastCmd.includes('ps -ww -eo pid,ppid,args'), 'PROC section uses the full process tree: ' + lastCmd)
assert.ok(lastCmd.includes('x-api-key: local'), 'curl sends the x-api-key header: ' + lastCmd)
// The command must interpolate REAL ports — a regression to number-only
// port lists produced `##Sundefined` / `http://127.0.0.1:undefined/slots`
// and silently broke every /slots and /props section.
for (const cmd of cmds) {
  assert.ok(!cmd.includes('undefined'), 'no undefined interpolation in sampling command: ' + cmd)
}
assert.ok(cmds.some((c) => c.includes('##S8008') && c.includes('http://127.0.0.1:8008/slots')),
  'a command probes 8008 with its real section marker and URL: ' + cmds.join(' | '))
assert.ok(cmds.some((c) => c.includes('##S8001') && c.includes('http://127.0.0.1:8001/slots')),
  'a command probes 8001 with its real section marker and URL: ' + cmds.join(' | '))

server.close()
for (const cleanup of disposers.reverse()) {
  try { cleanup() } catch { /* best effort teardown */ }
}
await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
console.log('gpu sampling ok — per-port labels and multi-GPU cards verified')
process.exitCode = 0
