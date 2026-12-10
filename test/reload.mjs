/**
 * Regression test for in-process reloads.
 *
 * A Cordis context proxy starts throwing "inactive context" once its fiber is
 * disposed, and a stale fiber may still own the plugin's HTTP route. The host
 * half therefore captures the `llm`/`connection` service objects at apply time
 * and tolerates a duplicate route registration instead of failing activation.
 *
 * Run: node test/reload.mjs
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fsp from 'node:fs/promises'
import assert from 'node:assert/strict'

const plugin = await import('../index.js')

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-remote-model-reload-'))

const adapters = new Map()
let handler = null
const disposers = []

const llm = {
  registerAdapter(ids, adapter) {
    for (const id of ids) adapters.set(id, adapter)
  },
}

function makeContext() {
  // DSH may run apply inside a context that is already inactive when the next
  // request lands, so the fiber-local service must throw while the root's works.
  return {
    root: { llm, connection: undefined },
    get llm() {
      throw new Error('cannot get required service "llm" in inactive context')
    },
    get connection() {
      throw new Error('cannot get required service "connection" in inactive context')
    },
    webServer: {
      register(route) {
        if (handler !== null) throw new Error('webserver: duplicate prefix route "/dsh-remote-model/api"')
        handler = route.handler
        return () => { handler = null }
      },
    },
    effect(callback) {
      const result = callback()
      if (typeof result === 'function') disposers.push(result)
    },
    logger: { info() {} },
  }
}

// First activation.
plugin.apply(makeContext(), { dataDir: tmp })
assert.ok(handler !== null, 'route registered on first apply')

const hostServer = http.createServer((req, res) => handler(req, res))
await new Promise(resolve => hostServer.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + hostServer.address().port + '/dsh-remote-model/api'

async function api(route, init) {
  const response = await fetch(base + route, { headers: { 'content-type': 'application/json' }, ...init })
  return { status: response.status, body: await response.json() }
}

// Second activation while the first fiber still owns the route: must not throw,
// and saving a server must go through the captured service, not ctx.llm.
plugin.apply(makeContext(), { dataDir: tmp })
assert.ok(handler !== null, 'route still served after second apply')

const saved = await api('/servers', {
  method: 'POST',
  body: JSON.stringify({
    servers: [{
      id: 'reload', name: 'Reload', enabled: true, connection: 'direct',
      remoteBaseURL: 'http://127.0.0.1:1/v1', apiKey: 'local',
      models: [{ id: 'm', contextWindow: 8192, maxTokens: 1024 }],
    }],
  }),
})
assert.equal(saved.status, 200)
const stateAfter = await api('/state')
assert.deepEqual(stateAfter.body.providers, ['remote-reload'])
assert.ok(adapters.has('remote-reload'), 'adapter registered through the captured llm service')

// Disposing the fiber releases the route, so a later activation binds cleanly.
for (const dispose of disposers.splice(0)) dispose()
assert.equal(handler, null)
plugin.apply(makeContext(), { dataDir: tmp })
assert.ok(handler !== null, 'route re-registered after dispose')

hostServer.close()
console.log('reload smoke ok — adapters:', [...adapters.keys()].join(','))
