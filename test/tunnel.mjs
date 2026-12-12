/**
 * Offline SSH-tunnel smoke test for dsh-remote-model.
 *
 * Spins up an in-process ssh2 server (password auth) that forwards direct-tcpip
 * channels to a fake Anthropic-compatible vLLM server, points a plugin server at
 * it, and streams a completion through the real tunnel code path. This proves
 * the plugin needs no passwordless SSH setup.
 *
 * Run: node test/tunnel.mjs
 */
import http from 'node:http'
import net from 'node:net'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import fsp from 'node:fs/promises'
import assert from 'node:assert/strict'
import ssh2 from 'ssh2'
const { Server } = ssh2

const plugin = await import('../index.js')
const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-remote-model-tunnel-'))

/* --------------------------------------------------- fake model endpoint */

const modelServer = http.createServer((req, res) => {
  if (req.url.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'tunnel-model' }] }))
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (event) => res.write('data: ' + JSON.stringify(event) + '\n\n')
  send({ type: 'message_start', message: { usage: { input_tokens: 3, output_tokens: 0 } } })
  send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'via tunnel' } })
  send({ type: 'content_block_stop', index: 0 })
  send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } })
  send({ type: 'message_stop' })
  res.end()
})
await new Promise(resolve => modelServer.listen(0, '127.0.0.1', resolve))
const modelPort = modelServer.address().port

/* ------------------------------------------------------------ fake sshd */

const { privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
})

let authAttempts = 0
const sshConnections = new Set()
const sshServer = new Server({ hostKeys: [privateKey] }, client => {
  sshConnections.add(client)
  client.on('close', () => sshConnections.delete(client))
  client.on('authentication', (auth) => {
    authAttempts += 1
    if (auth.method === 'password' && auth.username === 'tester' && auth.password === 'pw') auth.accept()
    else if (auth.method === 'none') auth.reject(['password'])
    else auth.reject()
  })
  client.on('ready', () => {
    client.on('tcpip', (accept) => {
      const stream = accept()
      const socket = net.connect(modelPort, '127.0.0.1')
      socket.on('error', () => stream.close())
      stream.on('error', () => socket.destroy())
      socket.pipe(stream).pipe(socket)
    })
  })
})
await new Promise(resolve => sshServer.listen(0, '127.0.0.1', resolve))
const sshPort = sshServer.address().port

/* ---------------------------------------------------------- fake cordis */

const adapters = new Map()
let hostHandler = null
plugin.apply({
  llm: { registerAdapter(ids, adapter) { for (const id of ids) adapters.set(id, adapter) } },
  webServer: { register(route) { hostHandler = route.handler } },
  effect(callback) { callback() },
  logger: { info() {} },
}, { dataDir: tmp })

const hostServer = http.createServer((req, res) => hostHandler(req, res))
await new Promise(resolve => hostServer.listen(0, '127.0.0.1', resolve))
const host = 'http://127.0.0.1:' + hostServer.address().port + '/dsh-remote-model/api'
const api = async (route, body) => {
  const response = await fetch(host + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

for (let attempt = 0; attempt < 50; attempt += 1) {
  const result = await api('/state')
  if (result.status === 200) break
  await new Promise(resolve => setTimeout(resolve, 50))
}

const server = {
  id: 'sshtest',
  label: 'SSH box',
  enabled: true,
  connection: 'ssh',
  sshHost: '127.0.0.1',
  sshPort,
  sshUser: 'tester',
  remoteHost: '127.0.0.1',
  remotePort: modelPort,
  remoteBaseURL: '',
  apiKey: 'local',
  thinkingMode: 'auto',
  thinkingLevel: 'medium',
  maxTokens: 2048,
  models: [{ id: 'tunnel-model', name: 'Tunnel model', contextWindow: 32768, maxTokens: 2048 }],
}

assert.equal((await api('/servers', { servers: [server] })).body.ok, true)

/* -------------------------------------------------- wrong password first */

const wrong = await api('/test', { server, password: 'nope' })
assert.equal(wrong.body.ok, false, 'wrong password must fail')
assert.match(String(wrong.body.error), /密码|auth|SSH|all configured authentication/i)

await api('/password', { id: 'sshtest', password: 'pw' })

/* --------------------------------------------------------- real tunnel */

const tested = await api('/test', { server })
assert.equal(tested.body.ok, true, JSON.stringify(tested.body))
assert.deepEqual(tested.body.models, ['tunnel-model'])
assert.match(String(tested.body.baseURL), /^http:\/\/127\.0\.0\.1:\d+\/v1$/)

const state = (await api('/state')).body
assert.equal(state.tunnels.sshtest.status, 'ready')

const adapter = adapters.get('remote-sshtest')
const events = []
for await (const event of adapter.stream({
  model: 'tunnel-model',
  maxTokens: 64,
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
})) events.push(event)
assert.equal(events.filter(event => event.type === 'text-delta').map(event => event.text).join(''), 'via tunnel')
assert.deepEqual(events.at(-1), { type: 'finish', reason: { kind: 'stop' } })

/* ------------------------------------------- link flap must not break calls */

const beforeFlap = (await api('/state')).body.tunnels.sshtest
assert.equal(beforeFlap.status, 'ready')
assert.ok(beforeFlap.localPort > 0, 'the tunnel must expose its stable local port')

// Kill the SSH transport under the plugin: the loopback port must keep
// accepting, the request must queue, and the reconnect must carry it through.
for (const connection of sshConnections) connection.end()
await new Promise(resolve => setTimeout(resolve, 150))

const queued = net.connect(beforeFlap.localPort, '127.0.0.1')
await new Promise((resolve, reject) => {
  queued.once('connect', resolve)
  queued.once('error', reject)
})
queued.destroy()

const flapEvents = []
for await (const event of adapter.stream({
  model: 'tunnel-model',
  maxTokens: 64,
  messages: [{ role: 'user', content: [{ type: 'text', text: 'after the flap' }] }],
})) flapEvents.push(event)
assert.equal(flapEvents.filter(event => event.type === 'text-delta').map(event => event.text).join(''), 'via tunnel')

const afterFlap = (await api('/state')).body.tunnels.sshtest
assert.equal(afterFlap.status, 'ready')
assert.equal(afterFlap.baseURL, beforeFlap.baseURL, 'the base URL must stay stable across a flap')
assert.equal(afterFlap.localPort, beforeFlap.localPort, 'the local port must stay stable across a flap')
assert.ok(afterFlap.drops >= 1, 'the flap must be counted as a drop')

// Closing the tunnel stops the forward and reports idle.
const closed = await api('/tunnel', { id: 'sshtest', action: 'close' })
assert.equal(closed.body.ok, true)
assert.equal(closed.body.tunnel.status, 'idle')

modelServer.close()
hostServer.close()
sshServer.close()
console.log('tunnel smoke ok — auth attempts:', authAttempts)
process.exit(0)
