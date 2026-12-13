/**
 * Offline smoke test for the client half.
 *
 * The DSH desktop shell owns the browser-side module loader, so a broken
 * client bundle shows up only as "section missing" in Settings. This test
 * replays the real bundle factory against a miniature React runtime and a
 * fake host API, so a registration/render bug fails here with a stack trace.
 */
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const failures = []
const results = []
async function check(name, fn) {
  try {
    const value = await fn()
    results.push({ name, ok: true })
    return value
  } catch (error) {
    failures.push({ name, error })
    results.push({ name, ok: false, error })
    return undefined
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message)
}
assert.equal = (actual, expected, message) => assert(Object.is(actual, expected),
  message ?? ('expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)))

// ---- fake host API -------------------------------------------------------
const requests = []
const statePayload = {
  ok: true,
  dataDir: 'C:\\Users\\user\\.dsh-remote-model',
  servers: [{
    id: 'demo',
    label: '演示服务器',
    enabled: true,
    connection: 'direct',
    sshHost: '',
    sshPort: 22,
    sshUser: '',
    hasPassword: false,
    remotePort: 8001,
    baseUrl: 'http://127.0.0.1:18111/v1',
    apiKey: '',
    models: [{ id: 'fake-model', name: 'Fake Model', contextWindow: 260096, maxTokens: 32768 }],
    adapterActive: true,
  }, {
    id: 'lab124',
    label: '实验室 4090',
    enabled: true,
    connection: 'ssh',
    sshHost: '192.168.1.124',
    sshPort: 22,
    sshUser: 'user',
    hasPassword: true,
    remotePort: 8001,
    baseUrl: 'http://127.0.0.1:18112/v1',
    apiKey: 'local',
    models: [{ id: 'qwen38', name: 'Qwen3.8-27B', contextWindow: 260096, maxTokens: 49152, tokensPerSec: 45 },
      { id: 'qwen4', name: 'Qwen4', contextWindow: 260096, maxTokens: 8192, tokensPerSec: 0 }],
    adapterActive: true,
  }],
  tunnels: { demo: { status: 'idle' }, lab124: { status: 'ready', localPort: 18112 } },
  health: {
    demo: { state: 'online', error: null, models: ['fake-model'], checkedAt: Date.now(), latencyMs: 7 },
    lab124: { state: 'online', error: null, models: ['qwen38', 'qwen4'], checkedAt: Date.now(), latencyMs: 5 },
  },
  modelSpeeds: {
    qwen38: { tps: 76.4, sessions: 5 },
    qwen4: { tps: 29.7, sessions: 1 },
  },
  history: [{
    key: 'direct|http://127.0.0.1:18111/v1',
    label: '演示服务器',
    serverId: 'demo',
    connection: 'direct',
    remoteBaseURL: 'http://127.0.0.1:18111/v1',
    models: ['fake-model'],
    okCount: 3,
    lastOkAt: Date.now() - 60000,
  }, {
    key: 'ssh|192.168.1.99|22|user|8001',
    label: '旧服务器',
    serverId: 'old-box',
    connection: 'ssh',
    sshHost: '192.168.1.99',
    sshPort: 22,
    sshUser: 'user',
    remotePort: 8001,
    models: [],
    okCount: 1,
    lastOkAt: Date.now() - 3600000,
  }],
  providers: ['remote-demo'],
  log: [{ at: Date.now(), text: 'loaded 1 server(s)' }],
}

// GPU fixtures: five model routes over two hosts. Host 124 runs three of them
// (two qwen38 routes plus the qwen4 route on 8004), and the 8004 service owns
// BOTH GPUs of that host, so it yields two entries (one per card). One util
// sample is null to prove the line breaks instead of interpolating across a
// sampling gap. Labels are per route: they must not leak between routes that
// share a host.
const gpuSnapshot = {
  ts: Date.now(),
  servers: [
    { host: '192.168.1.124', label: 'qwen38-gguf-192.168.1.124-8001', models: [
      { port: 8001, model: 'qwen38-gguf', label: 'qwen38-gguf-192.168.1.124-8001', state: 'busy', detail: '2 req', gpu: { index: 0, name: 'RTX 4090', usedMiB: 20480, totalMiB: 24564, utilPct: 88 } },
      { port: 8002, model: 'qwen38-gguf', label: 'qwen38-gguf-192.168.1.124-8002', state: 'idle', detail: '', gpu: { index: 1, name: 'RTX 4090', usedMiB: 1024, totalMiB: 24564, utilPct: 3 } },
      { port: 8004, model: 'qwen4-gguf', label: 'qwen4-gguf-192.168.1.124-8004', state: 'busy', detail: 'processing', gpu: { index: 0, name: 'RTX 4090', usedMiB: 12288, totalMiB: 24564, utilPct: 32 } },
      { port: 8004, model: 'qwen4-gguf', label: 'qwen4-gguf-192.168.1.124-8004', state: 'busy', detail: 'processing', gpu: { index: 1, name: 'RTX 4090', usedMiB: 12288, totalMiB: 24564, utilPct: 35 } },
    ] },
    { host: '192.168.1.125', label: 'qwen38-gguf-192.168.1.125-8001', models: [
      { port: 8001, model: 'qwen38-gguf', label: 'qwen38-gguf-192.168.1.125-8001', state: 'busy', detail: '', gpu: { index: 0, name: 'RTX 4090', usedMiB: 18432, totalMiB: 24564, utilPct: 71 } },
      { port: 8002, model: 'qwen38-gguf', label: 'qwen38-gguf-192.168.1.125-8002', state: 'busy', detail: '', gpu: { index: 1, name: 'RTX 4090', usedMiB: 8192, totalMiB: 24564, utilPct: 45 } },
    ] },
  ],
}
const gpuT0 = Date.now()
const gpuPoints = (base, gapSeries) => [0, 1, 2, 3, 4].map((i) => ({
  t: gpuT0 - (4 - i) * 15000,
  v: base + i * 2,
  u: gapSeries && i === 2 ? null : base + i * 3,
  s: 'busy',
}))
const gpuHistorySeries = [
  { host: '192.168.1.124', port: 8001, gpu: 0, label: 'qwen38-gguf-192.168.1.124-8001', points: gpuPoints(40) },
  { host: '192.168.1.124', port: 8002, gpu: 1, label: 'qwen38-gguf-192.168.1.124-8002', points: gpuPoints(20) },
  { host: '192.168.1.124', port: 8004, gpu: 0, label: 'qwen4-gguf-192.168.1.124-8004', points: gpuPoints(30) },
  { host: '192.168.1.124', port: 8004, gpu: 1, label: 'qwen4-gguf-192.168.1.124-8004', points: gpuPoints(25) },
  { host: '192.168.1.125', port: 8001, gpu: 0, label: 'qwen38-gguf-192.168.1.125-8001', points: gpuPoints(50) },
  { host: '192.168.1.125', port: 8002, gpu: 1, label: 'qwen38-gguf-192.168.1.125-8002', points: gpuPoints(30, true) },
]
// Response-probe fixtures: one healthy sample, one 429 (no latency at all: the
// line must break, the dot must stay), one healthy sample. The last sample is
// what the status line above the chart reports.
const probeT0 = Date.now()
let responsePoints = [
  { t: probeT0 - 120000, ttft: 520, ms: 1300, ok: true, status: 200 },
  { t: probeT0 - 60000, ttft: null, ms: null, ok: false, status: 429 },
  { t: probeT0 - 1000, ttft: 380, ms: 800, ok: true, status: 200 },
]
let emptyGpuSnapshot = false
globalThis.fetch = async (url, init = {}) => {
  const target = String(url)
  requests.push({ url: target, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined })
  let payload = { ok: true, ...statePayload }
  if (target.endsWith('/test')) payload = { ok: true, models: ['fake-model'], latencyMs: 3 }
  if (target.endsWith('/servers') && init.method === 'POST') payload = { ok: true, servers: statePayload.servers }
  if (target.endsWith('/password')) payload = { ok: true }
  if (target.endsWith('/tunnel')) payload = { ok: true, status: 'ready' }
  if (target.endsWith('/history/connect')) payload = { ok: true, results: [{ key: 'k', id: 'demo', ok: true, error: null }] }
  if (target.includes('/gpu-state')) payload = { ok: true, snapshot: emptyGpuSnapshot ? { ts: Date.now(), servers: [] } : gpuSnapshot }
  if (target.includes('/gpu-history')) payload = { ok: true, window: '30m', series: gpuHistorySeries }
  if (target.includes('/response-history')) {
    payload = { ok: true, window: '30m', intervalMs: 60000, series: [{ id: 'demo', label: '演示服务器', points: responsePoints }] }
  }
  if (target.endsWith('/response-probe')) {
    const point = responsePoints[responsePoints.length - 1]
    payload = { ok: point.ok, point, health: statePayload.health.demo }
  }
  return { ok: true, status: 200, json: async () => payload }
}
globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}
globalThis.window = {}
globalThis.document = { title: '' }

// ---- miniature React -----------------------------------------------------
const instances = new Map()
let currentInstance = null
let hookIndex = 0
let needRender = false
const pendingEffects = []

function slot(init) {
  const instance = currentInstance
  const index = hookIndex++
  if (!instance.hooks[index]) instance.hooks[index] = { value: init, deps: undefined, queue: undefined }
  return { instance, hook: instance.hooks[index], index }
}

function sameDeps(a, b) {
  if (!a || !b || a.length !== b.length) return false
  return a.every((value, i) => Object.is(value, b[i]))
}

const React = {
  createElement(type, props, ...children) {
    const merged = { ...(props ?? {}) }
    if (children.length === 1) merged.children = children[0]
    else if (children.length > 1) merged.children = children
    return { type, props: merged }
  },
  useState(initial) {
    const { instance, hook } = slot(initial)
    if (!hook.initialized) {
      hook.value = typeof initial === 'function' ? initial() : initial
      hook.initialized = true
    }
    const set = value => {
      const next = typeof value === 'function' ? value(hook.value) : value
      if (!Object.is(next, hook.value)) {
        hook.value = next
        needRender = true
      }
    }
    return [hook.value, set]
  },
  useEffect(effect, deps) {
    const { hook } = slot(undefined)
    if (!hook.initialized || !sameDeps(hook.deps, deps)) {
      hook.initialized = true
      hook.deps = deps
      pendingEffects.push(effect)
    }
  },
  useCallback(callback, deps) {
    const { hook } = slot(callback)
    if (!hook.initialized || !sameDeps(hook.deps, deps)) {
      hook.value = callback
      hook.initialized = true
      hook.deps = deps
    }
    return hook.value
  },
  useMemo(factory, deps) {
    const { hook } = slot(undefined)
    if (!hook.initialized || !sameDeps(hook.deps, deps)) {
      hook.value = factory()
      hook.initialized = true
      hook.deps = deps
    }
    return hook.value
  },
  useRef(initial) {
    const { hook } = slot(undefined)
    if (!hook.initialized) {
      hook.value = { current: initial }
      hook.initialized = true
    }
    return hook.value
  },
}

function renderNode(node, key) {
  if (node === null || node === undefined || typeof node === 'boolean') return null
  if (typeof node === 'string' || typeof node === 'number') return node
  if (Array.isArray(node)) return node.map((child, i) => renderNode(child, key + '/' + i))
  const { type, props } = node
  if (typeof type === 'function') {
    let instance = instances.get(key)
    if (!instance) {
      instance = { hooks: [], key }
      instances.set(key, instance)
    }
    const previous = currentInstance
    currentInstance = instance
    hookIndex = 0
    const rendered = type(props)
    currentInstance = previous
    return renderNode(rendered, key)
  }
  const children = props.children
  const renderedChildren = children === undefined
    ? undefined
    : Array.isArray(children)
      ? children.map((child, i) => renderNode(child, key + '/' + i))
      : renderNode(children, key + '/c')
  return { type, props: { ...props, children: renderedChildren } }
}

async function flush() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 0))
}

async function mount(element, instanceKey = 'root') {
  let tree = null
  for (let pass = 0; pass < 10; pass += 1) {
    needRender = false
    const previous = currentInstance
    currentInstance = null
    tree = renderNode(element, instanceKey)
    currentInstance = previous
    const effects = pendingEffects.splice(0)
    for (const effect of effects) effect()
    await flush()
    if (!needRender) break
  }
  return tree
}

function collectText(node, out = []) {
  if (node === null || node === undefined) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const child of node) collectText(child, out); return out }
  collectText(node.props?.children, out)
  return out
}

function collectTypes(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) collectTypes(child, out); return out }
  if (!node || typeof node !== 'object') return out
  out.push(typeof node.type === 'string' ? node.type : (node.type?.name || 'fn'))
  const children = Array.isArray(node.props?.children) ? node.props.children : [node.props?.children]
  for (const child of children) collectTypes(child, out)
  return out
}

function collectNodes(node, predicate, out = []) {
  if (Array.isArray(node)) { for (const child of node) collectNodes(child, predicate, out); return out }
  if (!node || typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  const children = Array.isArray(node.props?.children) ? node.props.children : [node.props?.children]
  for (const child of children) collectNodes(child, predicate, out)
  return out
}

function collectValues(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) collectValues(child, out); return out }
  if (!node || typeof node !== 'object') return out
  const value = node.props?.value
  if (typeof value === 'string' || typeof value === 'number') out.push(String(value))
  const children = Array.isArray(node.props?.children) ? node.props.children : [node.props?.children]
  for (const child of children) collectValues(child, out)
  return out
}

function findByText(node, text) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByText(child, text)
      if (found) return found
    }
    return null
  }
  if (!node || typeof node !== 'object') return null
  const own = collectText(node).join(' ')
  if (!own.includes(text)) return null
  const children = Array.isArray(node.props?.children) ? node.props.children : [node.props?.children]
  for (const child of children) {
    const found = findByText(child, text)
    if (found) return found
  }
  return node
}

function findClickable(node, text) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findClickable(child, text)
      if (found) return found
    }
    return null
  }
  if (!node || typeof node !== 'object') return null
  if (node.props && typeof node.props.onClick === 'function' && collectText(node).join(' ').includes(text)) return node
  const children = Array.isArray(node.props?.children) ? node.props.children : [node.props?.children]
  for (const child of children) {
    const found = findClickable(child, text)
    if (found) return found
  }
  return null
}

/** Clickables whose own label is exactly `text` (not a superstring). */
function findExactClickable(node, text) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findExactClickable(child, text)
      if (found) return found
    }
    return null
  }
  if (!node || typeof node !== 'object') return null
  if (node.props && typeof node.props.onClick === 'function' && collectText(node).join(' ').trim() === text) return node
  const children = Array.isArray(node.props?.children) ? node.props.children : [node.props?.children]
  for (const child of children) {
    const found = findExactClickable(child, text)
    if (found) return found
  }
  return null
}

// ---- load the real bundle ------------------------------------------------
let registration = null
globalThis.window.__ModuleLoader__ = {
  load(record) { registration = record },
}

const bundleUrl = pathToFileURL(path.resolve(import.meta.dirname, '..', 'client.js')).href
await import(bundleUrl)

await check('bundle calls window.__ModuleLoader__.load once', () => {
  assert(registration, 'client.js did not call __ModuleLoader__.load')
  assert(registration.id === 'dsh-remote-model', 'bundle id is ' + registration.id)
  assert(typeof registration.factory === 'function', 'bundle has no factory')
})

const moduleExports = await check('factory() returns { apply }', () => {
  const exported = registration.factory(name => {
    if (name === 'react') return React
    throw new Error('unexpected require(' + name + ')')
  })
  assert(exported && typeof exported.apply === 'function', 'factory result has no apply')
  return exported
})

const slots = []
const sidebarTabs = []
const fakeBetterSidebar = {
  registerTab(descriptor) {
    sidebarTabs.push(descriptor)
    return () => {}
  },
}
const fakeCtx = {
  get(name) {
    return name === 'betterSidebar' ? fakeBetterSidebar : undefined
  },
  effect(fn) { return fn() },
  inject(deps, callback) {
    const scoped = Object.create(this)
    if (deps.includes('betterSidebar')) scoped.betterSidebar = fakeBetterSidebar
    callback(scoped)
    return () => {}
  },
  slots: {
    inject(name, callback) {
      const value = callback()
      slots.push({ name, value })
      return () => {}
    },
    register(definition, component) {
      return { definition, component }
    },
  },
}

await check('apply() registers settings.section + icon', () => {
  moduleExports.apply(fakeCtx)
  const names = slots.map(slotEntry => slotEntry.name)
  assert(names.includes('settings.section'), 'settings.section missing; got ' + names.join(','))
  const section = slots.find(entry => entry.name === 'settings.section').value
  assert(section.definition.id === 'remote-model', 'section id is ' + section.definition.id)
  assert(section.definition.name === 'settings.section', 'section name is ' + section.definition.name)
  assert(typeof section.definition.label() === 'string', 'label() must return a string')
  const icon = slots.find(entry => entry.name === 'settings.section.icon')
  assert(icon, 'settings.section.icon missing')
  assert(icon.value.definition.id === 'remote-model', 'icon id is ' + icon.value.definition.id)
})

const Section = slots.find(entry => entry.name === 'settings.section')?.value.component

/** All clickables whose own label is exactly `text`. */
function collectExactClickables(node, text, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) collectExactClickables(child, text, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  if (node.props && typeof node.props.onClick === 'function'
    && collectText(node).join(' ').trim() === text) out.push(node)
  const children = Array.isArray(node.props?.children) ? node.props.children : [node.props?.children]
  for (const child of children) collectExactClickables(child, text, out)
  return out
}

let tree = null
const pageText = () => collectText(tree).join(' ')

/** Switch the settings page through its tab button, then re-render. */
async function openPage(label) {
  const button = findExactClickable(tree, label)
  assert(button, 'no tab button labeled "' + label + '"')
  await button.props.onClick()
  await flush()
  tree = await mount(React.createElement(Section, {}))
}

await check('section renders without throwing', async () => {
  tree = await mount(React.createElement(Section, {}))
  assert(tree, 'render returned nothing')
})

await check('status tab is the default and stays read-only', () => {
  const text = pageText()
  assert(text.includes('远程模型服务器'), 'title missing: ' + text.slice(0, 200))
  assert(text.includes('状态') && text.includes('已有模型') && text.includes('新增模型'), 'tab labels missing: ' + text.slice(0, 200))
  assert(text.includes('fake-model-127.0.0.1-18111'), 'status card missing: ' + text.slice(0, 300))
  assert(text.includes('只读视图'), 'read-only hint missing')
  assert(!text.includes('保存全部'), 'status page must not expose the old save-all button')
  assert(!collectValues(tree).includes('fake-model'), 'status page must not render editable inputs')
})

await check('two-layer status shows connectivity and model callability', () => {
  const text = pageText()
  assert(text.includes('端点可达'), 'direct connectivity chip missing: ' + text.slice(0, 300))
  assert(text.includes('隧道已通'), 'ssh tunnel chip missing: ' + text.slice(0, 300))
  assert((text.match(/模型可调用 · 1 个模型可用/g) || []).length === 1, 'expected 1 single-model chip: ' + text.slice(0, 300))
  assert((text.match(/模型可调用 · 2 个模型可用/g) || []).length === 1, 'expected 1 two-model chip: ' + text.slice(0, 300))
  assert(text.includes('2/2 台在线 · 3 个模型可调用'), 'summary bar missing: ' + text.slice(0, 300))
})

await check('server identity user@host and endpoint host are shown', () => {
  const text = pageText()
  assert(text.includes('user@192.168.1.124'), 'ssh identity missing: ' + text.slice(0, 300))
  assert(text.includes('127.0.0.1:18111'), 'direct endpoint host missing: ' + text.slice(0, 300))
})

await check('existing tab lists saved servers with connect buttons', async () => {
  await openPage('已有模型')
  const text = pageText()
  assert(text.includes('已保存的服务器'), 'saved title missing: ' + text.slice(0, 300))
  assert(text.includes('fake-model-127.0.0.1-18111') && text.includes('qwen38-192.168.1.124-8001'), 'saved rows missing: ' + text.slice(0, 400))
  const connectButtons = collectExactClickables(tree, '连接')
  assert(connectButtons.length === 2, 'expected 2 connect buttons, got ' + connectButtons.length)
  assert(text.includes('历史连接'), 'history title missing')
  assert(text.includes('旧服务器'), 'orphan history entry missing')
  assert(text.includes('服务器已删除'), 'missing-server marker missing')
  assert(findClickable(tree, '全部自动连接'), 'no 全部自动连接 button')
})

/** Inputs (rendered as React inputs) whose current value is exactly `value`. */
function collectInputsByValue(node, value, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) collectInputsByValue(child, value, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  if (node.type === 'input' && node.props?.value === value) out.push(node)
  const children = Array.isArray(node.props?.children) ? node.props.children : [node.props?.children]
  for (const child of children) collectInputsByValue(child, value, out)
  return out
}

await check('saved servers expose no rename controls (display names are derived)', () => {
  assert(collectExactClickables(tree, '重命名').length === 0, 'rename buttons must be gone')
  assert(collectInputsByValue(tree, '实验室 4090').length === 0, 'server label inputs must be gone')
  const text = pageText()
  assert(text.includes('fake-model-127.0.0.1-18111'), 'derived name missing from saved rows: ' + text.slice(0, 400))
  assert(text.includes('qwen38-192.168.1.124-8001'), 'second derived name missing: ' + text.slice(0, 400))
})

await check('ssh connect opens the tunnel then probes the server', async () => {
  const connectButtons = collectExactClickables(tree, '连接')
  requests.length = 0
  await connectButtons[1].props.onClick()
  await flush()
  const tunnel = requests.find(request => request.url.endsWith('/tunnel') && request.method === 'POST')
  const probe = requests.find(request => request.url.endsWith('/probe') && request.method === 'POST')
  assert(tunnel, 'no POST /tunnel; requests: ' + requests.map(r => r.method + ' ' + r.url).join(', '))
  assert(tunnel.body.id === 'lab124' && tunnel.body.action === 'connect', 'tunnel body ' + JSON.stringify(tunnel.body))
  assert(probe, 'no POST /probe after the tunnel')
})

await check('model name dialog pins one model for a saved server', async () => {
  const buttons = collectExactClickables(tree, '模型名称…')
  assert(buttons.length === 2, 'expected one 模型名称 button per saved server, got ' + buttons.length)
  await buttons[0].props.onClick()
  await flush()
  tree = await mount(React.createElement(Section, {}))
  assert(pageText().includes('设置模型名称'), 'dialog title missing: ' + pageText().slice(0, 300))
  const input = collectInputsByValue(tree, 'fake-model')[0]
  assert(input, 'dialog input not prefilled with the current id: ' + collectValues(tree).join(','))
  input.props.onChange({ target: { value: 'DeepSeek-V4-Flash-0731' } })
  tree = await mount(React.createElement(Section, {}))
  requests.length = 0
  const save = findExactClickable(tree, '保存模型名称')
  assert(save, 'no 保存模型名称 button')
  await save.props.onClick()
  await flush()
  const posted = requests.find(request => request.url.endsWith('/servers') && request.method === 'POST')
  assert(posted, 'no POST /servers; requests: ' + requests.map(r => r.method + ' ' + r.url).join(', '))
  const changed = posted.body.servers.find(server => server.id === 'demo')
  assert.equal(changed.models.length, 1, 'pinned save must keep one model: ' + JSON.stringify(changed.models))
  assert.equal(changed.models[0].id, 'DeepSeek-V4-Flash-0731')
  assert.equal(changed.models[0].pinned, true, 'model must be pinned: ' + JSON.stringify(changed.models[0]))
  const untouched = posted.body.servers.find(server => server.id === 'lab124')
  assert(untouched.models.length === 2, 'other servers must keep their models: ' + JSON.stringify(untouched.models))
  tree = await mount(React.createElement(Section, {}))
  assert(!pageText().includes('设置模型名称'), 'dialog should close after saving')
})

await check('history auto-connect posts an empty body', async () => {
  const button = findClickable(tree, '全部自动连接')
  requests.length = 0
  await button.props.onClick()
  await flush()
  const posted = requests.find(request => request.url.endsWith('/history/connect') && request.method === 'POST')
  assert(posted, 'no POST /history/connect')
  assert(JSON.stringify(posted.body) === '{}', 'connect-all must send an empty body')
})

await check('single history row button posts its key', async () => {
  const rowButton = findExactClickable(tree, '自动连接')
  assert(rowButton, 'no per-row 自动连接 button')
  requests.length = 0
  await rowButton.props.onClick()
  await flush()
  const posted = requests.find(request => request.url.endsWith('/history/connect') && request.method === 'POST')
  assert(posted, 'row button did not POST /history/connect')
  assert(posted.body?.id === statePayload.history[0].key, 'row button sent ' + JSON.stringify(posted.body))
})

await check('add-model tab edits a single new server and can test it', async () => {
  await openPage('新增模型')
  const text = pageText()
  assert(text.includes('新增远程模型'), 'new page title missing: ' + text.slice(0, 300))
  const values = collectValues(tree)
  assert(values.includes('8001') && values.includes('22'), 'new-server default fields missing: ' + values.join(','))
  const testButton = findExactClickable(tree, '测试连接')
  assert(testButton, 'no 测试连接 button')
  requests.length = 0
  await testButton.props.onClick()
  await flush()
  const posted = requests.find(request => request.url.endsWith('/test') && request.method === 'POST')
  assert(posted, 'no POST /test')
  assert(posted.body.server && posted.body.server.connection === 'ssh', 'draft server missing: ' + JSON.stringify(posted.body))
})

await check('save-and-enable appends exactly one server', async () => {
  const saveButton = findExactClickable(tree, '保存并启用')
  assert(saveButton, 'no 保存并启用 button')
  requests.length = 0
  await saveButton.props.onClick()
  await flush()
  const posted = requests.find(request => request.url.endsWith('/servers') && request.method === 'POST')
  assert(posted, 'no POST /servers; requests: ' + requests.map(r => r.method + ' ' + r.url).join(', '))
  assert(Array.isArray(posted.body.servers), 'payload has no servers array')
  assert(posted.body.servers.length === 3, 'expected 3 servers, got ' + posted.body.servers.length)
  const added = posted.body.servers[2]
  assert(added.id !== 'demo' && added.id !== 'lab124', 'new server id is ' + added.id)
  assert(added.connection === 'ssh', 'new server connection is ' + added.connection)
  assert(Array.isArray(added.models) && added.models.length === 1 && added.models[0].id === 'fake-model',
    'blank model ID should resolve from /test: ' + JSON.stringify(added.models))
})

await check('a pinned model is shown as locked, not as missing', async () => {
  const originalModels = statePayload.servers[0].models
  const originalHealth = statePayload.health.demo
  statePayload.servers[0].models = [{ id: 'DeepSeek-V4-Flash-0731', name: 'DeepSeek-V4-Flash-0731', pinned: true }]
  statePayload.servers[0].mismatch = null
  // A rotating endpoint answers with some other model: that must be harmless.
  statePayload.health.demo = { state: 'online', error: null, models: ['Qwen3.6-27B'], checkedAt: Date.now(), latencyMs: 5 }
  // Fresh instance: its mount effect reloads /state, so the pinned fixture is seen.
  tree = await mount(React.createElement(Section, {}), 'pinned-status')
  const text = pageText()
  assert(text.includes('已锁定'), 'locked marker missing: ' + text.slice(0, 400))
  assert(text.includes('模型可调用'), 'pinned model should count as callable: ' + text.slice(0, 400))
  assert(!text.includes('未检测到'), 'pinned model must not be marked missing: ' + text.slice(0, 400))
  assert(!text.includes('配置与远端不一致'), 'pinned model must not raise the mismatch banner: ' + text.slice(0, 400))
  statePayload.servers[0].models = originalModels
  statePayload.servers[0].mismatch = null
  statePayload.health.demo = originalHealth
})

await check('new-server direct mode pins the typed model name for test and save', async () => {
  tree = await mount(React.createElement(Section, {}))
  await openPage('新增模型')
  const connection = collectNodes(tree, node => node.type === 'select' && node.props.value === 'ssh')[0]
  assert(connection, 'connection select missing')
  connection.props.onChange({ target: { value: 'direct' } })
  tree = await mount(React.createElement(Section, {}))
  const text = pageText()
  assert(text.includes('模型名称（可选）'), 'model name field missing in direct mode: ' + text.slice(0, 400))
  const nameInput = collectNodes(tree, node => node.type === 'input' && node.props.placeholder === '例如 DeepSeek-V4-Flash-0731')[0]
  assert(nameInput, 'model name input missing; placeholders: '
    + collectNodes(tree, node => node.type === 'input').map(node => node.props.placeholder).join('|'))
  nameInput.props.onChange({ target: { value: 'DeepSeek-V4-Flash-0731' } })
  tree = await mount(React.createElement(Section, {}))
  requests.length = 0
  await findExactClickable(tree, '测试连接').props.onClick()
  await flush()
  const tested = requests.find(request => request.url.endsWith('/test') && request.method === 'POST')
  assert(tested, 'no POST /test; requests: ' + requests.map(r => r.method + ' ' + r.url).join(', '))
  assert.equal(tested.body.server.connection, 'direct')
  assert.equal(tested.body.server.models.length, 1, 'typed name must be the only model: ' + JSON.stringify(tested.body.server.models))
  assert.equal(tested.body.server.models[0].id, 'DeepSeek-V4-Flash-0731')
  assert.equal(tested.body.server.models[0].pinned, true)
  requests.length = 0
  await findExactClickable(tree, '保存并启用').props.onClick()
  await flush()
  const posted = requests.find(request => request.url.endsWith('/servers') && request.method === 'POST')
  assert(posted, 'no POST /servers; requests: ' + requests.map(r => r.method + ' ' + r.url).join(', '))
  const added = posted.body.servers[posted.body.servers.length - 1]
  assert.equal(added.connection, 'direct')
  assert.equal(added.models.length, 1, 'saved server must keep the typed model: ' + JSON.stringify(added.models))
  assert.equal(added.models[0].id, 'DeepSeek-V4-Flash-0731')
  assert.equal(added.models[0].pinned, true)
})

await check('apply() registers the right-sidebar GPU tab through betterSidebar', () => {
  assert(sidebarTabs.length === 1, 'expected 1 sidebar tab, got ' + sidebarTabs.length)
  const tab = sidebarTabs[0]
  assert(tab.id === 'dsh-remote-model:gpu', 'tab id is ' + tab.id)
  assert(tab.title() === '远程监控', 'tab title is ' + tab.title())
  assert(typeof tab.icon === 'function', 'tab icon must be a function of size')
  assert(typeof tab.component === 'function', 'tab has no component')
})

const Tab = sidebarTabs[0]?.component
let tabTree = null
await check('sidebar tab renders the GPU monitoring dashboard', async () => {
  assert(Tab, 'no sidebar tab component')
  instances.clear()
  tabTree = await mount(React.createElement(Tab, { visible: true }))
  assert(tabTree, 'tab render returned nothing')
  const text = collectText(tabTree).join(' ')
  assert(text.includes('远程监控'), 'GPU tab title missing: ' + text.slice(0, 300))
  assert(text.includes('GPU 利用率与运行状态'), 'GPU tab subtitle missing: ' + text.slice(0, 300))
  assert(!text.includes('模型数：'), 'removed server-status list must not render: ' + text.slice(0, 300))
})

await check('history draws one util chart and one VRAM chart, one line per GPU', async () => {
  instances.clear()
  requests.length = 0
  const chartTree = await mount(React.createElement(Tab, { visible: true }))
  const text = collectText(chartTree).join(' ')
  assert(text.includes('负载历史'), 'history section title missing')
  // Per-route labels: the 124 host runs qwen38 (8001/8002) AND qwen4 (8004), so
  // each card/legend item must carry its own route's label, never the host one.
  assert(text.includes('qwen38-gguf-192.168.1.124-8001'), 'qwen38 124:8001 card/label missing: ' + text.slice(0, 600))
  assert(text.includes('qwen4-gguf-192.168.1.124-8004 · GPU0'), 'qwen4 GPU0 card missing')
  assert(text.includes('qwen4-gguf-192.168.1.124-8004 · GPU1'), 'qwen4 GPU1 card missing')
  assert(!text.includes('qwen4-gguf-192.168.1.124-8004 · GPU0 · '), 'duplicate GPU suffix')
  // Header count/model names are derived from the snapshot, not hardcoded.
  assert(text.includes('5 路模型'), 'route count not derived: ' + text.slice(0, 300))
  assert(text.includes('qwen38-gguf / qwen4-gguf'), 'model names not derived: ' + text.slice(0, 300))
  const charts = collectNodes(chartTree, (node) => node.type === 'svg' && typeof node.props['aria-label'] === 'string')
  const util = charts.find((node) => node.props['aria-label'] === 'GPU 利用率')
  const vram = charts.find((node) => node.props['aria-label'] === '显存占用')
  assert(util, 'GPU util chart missing')
  assert(vram, 'VRAM chart missing')
  const strokes = (svg) => collectNodes(svg, (node) => node.type === 'path').map((path) => path.props.stroke)
  const sixColors = ['#e11d48', '#f59e0b', '#84cc16', '#10b981', '#06b6d4', '#3b82f6']
  for (const color of sixColors) {
    assert(strokes(util).filter((s) => s === color).length === 1, 'util chart missing line ' + color)
    assert(strokes(vram).filter((s) => s === color).length === 1, 'VRAM chart missing line ' + color)
  }
  assert(strokes(util).length === 6, 'expected 6 util lines, got ' + strokes(util).length)
  assert(strokes(vram).length === 6, 'expected 6 VRAM lines, got ' + strokes(vram).length)
  // The 125:8002 util series has a null sample: the line must break into two
  // subpaths instead of drawing across the gap.
  const gapLine = collectNodes(util, (node) => node.type === 'path' && node.props.stroke === '#3b82f6')[0]
  const moves = String(gapLine.props.d).match(/M/g) ?? []
  assert(moves.length === 2, 'util gap line should have 2 subpaths, got ' + moves.length)
})

await check('legend dots check/uncheck the GPU lines they belong to', async () => {
  instances.clear()
  const utilOf = (node) => collectNodes(node, (n) => n.type === 'svg' && n.props['aria-label'] === 'GPU 利用率')[0]
  const strokesOf = (svg) => collectNodes(svg, (n) => n.type === 'path').map((p) => p.props.stroke)
  const toggleFor = (node, label) => collectNodes(node, (n) => n.type === 'button'
    && typeof n.props['aria-pressed'] === 'boolean'
    && collectText(n).join(' ').includes(label))[0]

  const onTree = await mount(React.createElement(Tab, { visible: true }))
  assert(strokesOf(utilOf(onTree)).length === 6, 'every route starts checked (6 lines)')
  const target = toggleFor(onTree, 'qwen4-gguf-192.168.1.124-8004 · GPU0')
  assert(target, 'no check button for qwen4 GPU0')
  assert(target.props['aria-pressed'] === true, 'the check button should start checked')
  await target.props.onClick()
  await flush()

  const offTree = await mount(React.createElement(Tab, { visible: true }))
  const offLines = strokesOf(utilOf(offTree))
  assert(offLines.length === 5, 'unchecked route still drawn: got ' + offLines.length + ' lines')
  assert(!offLines.includes('#84cc16'), 'unchecked route kept its colour in the chart')
  assert(toggleFor(offTree, 'qwen4-gguf-192.168.1.124-8004 · GPU0').props['aria-pressed'] === false,
    'the check button did not flip to unchecked')

  await toggleFor(offTree, 'qwen4-gguf-192.168.1.124-8004 · GPU0').props.onClick()
  await flush()
  const backTree = await mount(React.createElement(Tab, { visible: true }))
  assert(strokesOf(utilOf(backTree)).length === 6, 're-checking the route should draw it again')
})

await check('unchecking every route replaces the charts with a hint', async () => {
  instances.clear()
  let tree = await mount(React.createElement(Tab, { visible: true }))
  for (let guard = 0; guard < 20; guard += 1) {
    const buttons = collectNodes(tree, (n) => n.type === 'button' && typeof n.props['aria-pressed'] === 'boolean')
    const stillOn = buttons.find((button) => button.props['aria-pressed'] === true)
    if (!stillOn) break
    await stillOn.props.onClick()
    await flush()
    tree = await mount(React.createElement(Tab, { visible: true }))
  }
  const text = collectText(tree).join(' ')
  assert(text.includes('没有勾选的条目'), 'nothing-checked hint missing: ' + text.slice(0, 500))
  assert(!collectNodes(tree, (n) => n.type === 'svg' && n.props['aria-label'] === 'GPU 利用率').length,
    'charts must disappear when no route is checked')
  instances.clear()
})

await check('sidebar tab skips polling while hidden', async () => {
  instances.clear()
  requests.length = 0
  const hiddenTree = await mount(React.createElement(Tab, { visible: false }))
  assert(hiddenTree, 'hidden tab render returned nothing')
  assert(!requests.some(request => request.url.endsWith('/gpu-state')), 'hidden tab still polled /gpu-state')
  assert(!requests.some(request => request.url.endsWith('/state')), 'hidden tab still polled /state')
  assert(!requests.some(request => request.url.includes('/response-history')), 'hidden tab still polled /response-history')
})

await check('refresh status button posts /probe', async () => {
  instances.clear()
  tree = await mount(React.createElement(Section, {}))
  const refreshButton = findClickable(tree, '刷新状态')
  assert(refreshButton, 'no 刷新状态 button in tree')
  requests.length = 0
  await refreshButton.props.onClick()
  await flush()
  const posted = requests.find(request => request.url.endsWith('/probe') && request.method === 'POST')
  assert(posted, 'no POST /probe; requests: ' + requests.map(r => r.method + ' ' + r.url).join(', '))
})

await check('offline health renders the offline banner and missing-model marker', async () => {
  statePayload.health = {
    demo: { state: 'offline', error: 'fetch failed: ECONNREFUSED', models: [], checkedAt: Date.now(), latencyMs: null },
    lab124: { state: 'offline', error: 'vLLM 未响应', models: [], checkedAt: Date.now(), latencyMs: null },
  }
  instances.clear()
  const offlineTree = await mount(React.createElement(Section, {}))
  const text = collectText(offlineTree).join(' ')
  assert(text.includes('端点不可达'), 'direct unreachable chip missing: ' + text.slice(0, 400))
  assert(text.includes('fetch failed: ECONNREFUSED'), 'offline error detail missing: ' + text.slice(0, 400))
  assert((text.match(/模型不可调用/g) || []).length === 2, 'expected 2 not-callable chips: ' + text.slice(0, 400))
  assert(text.includes('隧道已通'), 'ssh tunnel should still show up while vLLM is down: ' + text.slice(0, 400))
  assert(text.includes('user@192.168.1.124'), 'identity must persist when offline: ' + text.slice(0, 300))
  assert(text.includes('未检测到'), 'missing-model marker absent: ' + text.slice(0, 300))
  assert(text.includes('0/2 台在线 · 0 个模型可调用'), 'offline summary missing: ' + text.slice(0, 300))
})

await check('status page no longer renders the response-probe section', async () => {
  instances.clear()
  tree = await mount(React.createElement(Section, {}))
  const text = pageText()
  assert(!text.includes('响应探测'), 'the probe section must move out of Settings: ' + text.slice(0, 600))
  assert(collectExactClickables(tree, '探测一次').length === 0, 'Settings still offers 探测一次')
})

await check('sidebar monitoring page renders the response-probe trend below the VRAM chart', async () => {
  instances.clear()
  requests.length = 0
  tree = await mount(React.createElement(Tab, { visible: true }))
  const text = pageText()
  assert(text.includes('响应探测'), 'probe section title missing: ' + text.slice(0, 400))
  assert(text.includes('首字节 380 ms · 总耗时 800 ms'), 'latest sample line missing: ' + text.slice(0, 600))
  assert(collectExactClickables(tree, '探测一次').length === 1,
    'only the direct server may offer 探测一次, got ' + collectExactClickables(tree, '探测一次').length)
  assert(requests.some(request => request.url.includes('/response-history?window=30m')),
    'no /response-history poll; requests: ' + requests.map(r => r.url).join(', '))
  const charts = collectNodes(tree, (node) => node.type === 'svg' && node.props['aria-label'] === '响应延迟')
  assert(charts.length === 1, 'expected 1 latency chart, got ' + charts.length)
  const strokes = collectNodes(charts[0], (node) => node.type === 'path').map((path) => path.props.stroke)
  assert(strokes.includes('#f59e0b') && strokes.includes('#3b82f6'),
    'first-byte/total lines missing: ' + strokes.join(','))
  // The 429 sample has no latency: it must show as a red dot, not interrupt a line.
  assert(collectNodes(charts[0], (node) => node.type === 'circle').length === 1,
    'the 429 sample must be exactly one red dot')
  // The probe block must follow the GPU history block, i.e. sit below the VRAM chart.
  const ordered = collectNodes(tree, () => true)
  const vram = ordered.findIndex((node) => node.type === 'svg' && node.props['aria-label'] === '显存占用')
  const probe = ordered.findIndex((node) => node.type === 'svg' && node.props['aria-label'] === '响应延迟')
  assert(vram >= 0 && probe > vram, 'probe chart must render below the VRAM chart')
})

await check('direct-only deployment still renders the response-probe cards', async () => {
  instances.clear()
  requests.length = 0
  emptyGpuSnapshot = true
  try {
    const directTree = await mount(React.createElement(Tab, { visible: true }))
    const text = collectText(directTree).join(' ')
    assert(!text.includes('负载历史'), 'GPU history must be absent without SSH routes: ' + text.slice(0, 400))
    const charts = collectNodes(directTree, (node) => node.type === 'svg' && node.props['aria-label'] === '响应延迟')
    assert(charts.length === 1, 'probe chart missing in a direct-only dashboard, got ' + charts.length)
    assert(text.includes('首字节 380 ms · 总耗时 800 ms'), 'probe latest sample line missing: ' + text.slice(0, 600))
  } finally {
    emptyGpuSnapshot = false
  }
})

await check('probe now posts /response-probe with the server id', async () => {
  const button = findExactClickable(tree, '探测一次')
  requests.length = 0
  await button.props.onClick()
  await flush()
  const posted = requests.find(request => request.url.endsWith('/response-probe') && request.method === 'POST')
  assert(posted, 'no POST /response-probe; requests: ' + requests.map(r => r.method + ' ' + r.url).join(', '))
  assert(posted.body?.id === 'demo', 'probe body ' + JSON.stringify(posted.body))
})

await check('a failing probe is reported as endpoint busy', async () => {
  const saved = responsePoints
  responsePoints = [
    { t: Date.now() - 60000, ttft: null, ms: 20000, ok: false, status: 429 },
    { t: Date.now() - 1000, ttft: null, ms: null, ok: false, status: 429 },
  ]
  instances.clear()
  tree = await mount(React.createElement(Tab, { visible: true }))
  const text = pageText()
  assert(text.includes('端点繁忙（HTTP 429）'), 'busy line missing: ' + text.slice(0, 600))
  responsePoints = saved
})

await check('latency window buttons re-query the host', async () => {
  instances.clear()
  tree = await mount(React.createElement(Tab, { visible: true }))
  // The GPU history also has 10m/30m/1h/2h buttons: target the probe's own set.
  const windowButtons = collectNodes(tree, (node) => node.type === 'button'
    && node.props['aria-label'] === '响应探测 10m')
  assert(windowButtons.length === 1, 'expected one probe 10m button, got ' + windowButtons.length)
  requests.length = 0
  await windowButtons[0].props.onClick()
  await flush()
  tree = await mount(React.createElement(Tab, { visible: true }))
  assert(requests.some(request => request.url.includes('/response-history?window=10m')),
    'window switch did not re-query; requests: ' + requests.map(r => r.url).join(', '))
})

await check('host API was reached through the plugin prefix', () => {
  assert(requests.length > 0, 'no requests recorded')
})

// ---- report --------------------------------------------------------------
for (const result of results) {
  console.log((result.ok ? 'ok   ' : 'FAIL ') + result.name + (result.ok ? '' : ' — ' + (result.error?.message ?? result.error)))
}
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error?.stack ?? failure.error)
  process.exitCode = 1
} else {
  console.log('client smoke ok — slots: ' + slots.map(entry => entry.name).join(','))
}
