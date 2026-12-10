/**
 * Boot test: a history.json written by a previous run must be loaded on the
 * next activation, so the "auto-connect" buttons survive a DSH restart.
 *
 * Run: node test/boot.mjs
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fsp from 'node:fs/promises'
import assert from 'node:assert/strict'

const plugin = await import('../index.js')

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-remote-model-boot-'))
const seeded = {
  version: 1,
  history: [{
    key: 'ssh|192.168.182.124|22|ywwu|8001',
    firstOkAt: 1000,
    lastOkAt: 2000,
    okCount: 4,
    serverId: 'lab124',
    label: '实验室 4090',
    connection: 'ssh',
    sshHost: '192.168.182.124',
    sshPort: 22,
    sshUser: 'ywwu',
    remotePort: 8001,
    models: ['qwen38'],
  }],
}
await fsp.writeFile(path.join(tmp, 'history.json'), JSON.stringify(seeded), { mode: 0o600 })

let handler = null
const ctx = {
  root: { llm: { registerAdapter() {} }, connection: undefined },
  webServer: {
    register(route) {
      handler = route.handler
      return () => { handler = null }
    },
  },
  effect(callback) { callback() },
  logger: { info() {} },
}

plugin.apply(ctx, { dataDir: tmp, historyPersistMs: 60000 })
assert.ok(handler !== null, 'route registered')

const server = http.createServer((req, res) => handler(req, res))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + server.address().port + '/dsh-remote-model/api'

const api = async (route) => {
  const response = await fetch(base + route)
  return { status: response.status, body: await response.json() }
}

// The store loads asynchronously; poll briefly instead of sleeping blindly.
let state = null
for (let attempt = 0; attempt < 50; attempt += 1) {
  state = (await api('/state')).body
  if (Array.isArray(state.history) && state.history.length > 0) break
  await new Promise(resolve => setTimeout(resolve, 20))
}

assert.ok(state, 'GET /state works')
assert.equal(state.history.length, 1, 'seeded history is loaded: ' + JSON.stringify(state.history))
assert.equal(state.history[0].key, seeded.history[0].key)
assert.equal(state.history[0].label, '实验室 4090')
assert.equal(state.history[0].okCount, 4)

const listed = await api('/history')
assert.equal(listed.body.history.length, 1)

// No stored password for this server, so reconnecting must fail with a clear
// message instead of hanging or throwing.
const connect = await fetch(base + '/history/connect', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ id: seeded.history[0].key }),
})
const outcome = await connect.json()
assert.equal(outcome.results.length, 1)
assert.equal(outcome.results[0].ok, false)
assert.match(String(outcome.results[0].error), /密码|password|服务器已从设置中删除/i)

server.close()
console.log('boot smoke ok — history entries: ' + state.history.length)
process.exitCode = 0
