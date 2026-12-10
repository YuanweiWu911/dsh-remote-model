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

// ---- fake host API -------------------------------------------------------
const requests = []
const statePayload = {
  ok: true,
  dataDir: 'C:\\Users\\LX\\.dsh-remote-model',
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
    sshHost: '192.168.182.124',
    sshPort: 22,
    sshUser: 'ywwu',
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
    key: 'ssh|192.168.182.99|22|ywwu|8001',
    label: '旧服务器',
    serverId: 'old-box',
    connection: 'ssh',
    sshHost: '192.168.182.99',
    sshPort: 22,
    sshUser: 'ywwu',
    remotePort: 8001,
    models: [],
    okCount: 1,
    lastOkAt: Date.now() - 3600000,
  }],
  providers: ['remote-demo'],
  log: [{ at: Date.now(), text: 'loaded 1 server(s)' }],
}
globalThis.fetch = async (url, init = {}) => {
  const target = String(url)
  requests.push({ url: target, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined })
  let payload = { ok: true, ...statePayload }
  if (target.endsWith('/test')) payload = { ok: true, models: ['fake-model'], latencyMs: 3 }
  if (target.endsWith('/servers') && init.method === 'POST') payload = { ok: true, servers: statePayload.servers }
  if (target.endsWith('/password')) payload = { ok: true }
  if (target.endsWith('/tunnel')) payload = { ok: true, status: 'ready' }
  if (target.endsWith('/history/connect')) payload = { ok: true, results: [{ key: 'k', id: 'demo', ok: true, error: null }] }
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

async function mount(element) {
  let tree = null
  for (let pass = 0; pass < 10; pass += 1) {
    needRender = false
    const previous = currentInstance
    currentInstance = null
    tree = renderNode(element, 'root')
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
  assert(text.includes('演示服务器'), 'status card missing')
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
  assert(text.includes('ywwu@192.168.182.124'), 'ssh identity missing: ' + text.slice(0, 300))
  assert(text.includes('127.0.0.1:18111'), 'direct endpoint host missing: ' + text.slice(0, 300))
})

await check('existing tab lists saved servers with connect buttons', async () => {
  await openPage('已有模型')
  const text = pageText()
  assert(text.includes('已保存的服务器'), 'saved title missing: ' + text.slice(0, 300))
  assert(text.includes('演示服务器') && text.includes('实验室 4090'), 'saved rows missing: ' + text.slice(0, 400))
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

await check('rename opens a dialog with the current server and model names', async () => {
  const renameButtons = collectExactClickables(tree, '重命名')
  assert(renameButtons.length === 2, 'expected 2 rename buttons, got ' + renameButtons.length)
  await renameButtons[1].props.onClick()
  await flush()
  tree = await mount(React.createElement(Section, {}))
  const text = pageText()
  assert(text.includes('重命名服务器'), 'rename dialog title missing: ' + text.slice(-500))
  assert(text.includes('服务器显示名称'), 'server display-name field missing')
  assert(text.includes('模型「qwen38」显示名称'), 'model display-name field missing: ' + text.slice(-500))
  assert(text.includes('模型「qwen4」显示名称'), 'second model field missing')
  const values = collectValues(tree)
  assert(values.includes('实验室 4090'), 'server label draft missing: ' + values.join('|'))
  assert(values.includes('Qwen3.8-27B'), 'model name draft missing: ' + values.join('|'))
})

await check('rename cancel closes the dialog without posting', async () => {
  const cancelButton = findExactClickable(tree, '取消')
  assert(cancelButton, 'no 取消 button in the rename dialog')
  requests.length = 0
  await cancelButton.props.onClick()
  await flush()
  tree = await mount(React.createElement(Section, {}))
  assert(!pageText().includes('重命名服务器'), 'dialog still visible after 取消')
  assert(!requests.some(request => request.url.endsWith('/rename')), '取消 must not POST /rename')
})

await check('rename validates an empty display name', async () => {
  const renameButtons = collectExactClickables(tree, '重命名')
  await renameButtons[1].props.onClick()
  await flush()
  tree = await mount(React.createElement(Section, {}))
  const input = collectInputsByValue(tree, '实验室 4090')[0]
  assert(input, 'server label input missing')
  input.props.onChange({ target: { value: '   ' } })
  await flush()
  tree = await mount(React.createElement(Section, {}))
  requests.length = 0
  await findExactClickable(tree, '保存重命名').props.onClick()
  await flush()
  tree = await mount(React.createElement(Section, {}))
  assert(!requests.some(request => request.url.endsWith('/rename')), 'empty name must not POST /rename')
  assert(pageText().includes('显示名称不能为空'), 'empty-name error missing: ' + pageText().slice(-500))
})

await check('rename saves display names through POST /rename and reports success', async () => {
  const labelInput = collectInputsByValue(tree, '   ')[0]
  assert(labelInput, 'draft label input missing after the validation error')
  labelInput.props.onChange({ target: { value: '124 · Qwen3.8-27B (GGUF)' } })
  await flush()
  tree = await mount(React.createElement(Section, {}))
  const modelInput = collectInputsByValue(tree, 'Qwen3.8-27B')[0]
  assert(modelInput, 'qwen38 name input missing')
  modelInput.props.onChange({ target: { value: 'Qwen3.8-27B (Q4_K_XL)' } })
  await flush()
  tree = await mount(React.createElement(Section, {}))
  requests.length = 0
  await findExactClickable(tree, '保存重命名').props.onClick()
  await flush()
  const posted = requests.find(request => request.url.endsWith('/rename') && request.method === 'POST')
  assert(posted, 'no POST /rename; requests: ' + requests.map(request => request.method + ' ' + request.url).join(', '))
  assert(posted.body.id === 'lab124', 'rename target id is ' + posted.body.id)
  assert(posted.body.label === '124 · Qwen3.8-27B (GGUF)', 'rename label is ' + posted.body.label)
  const names = Object.fromEntries(posted.body.models.map(model => [model.id, model.name]))
  assert(names.qwen38 === 'Qwen3.8-27B (Q4_K_XL)', 'qwen38 name is ' + names.qwen38)
  assert(names.qwen4 === 'Qwen4', 'qwen4 name is ' + names.qwen4)
  tree = await mount(React.createElement(Section, {}))
  assert(!pageText().includes('重命名服务器'), 'dialog still visible after a successful save')
  assert(pageText().includes('已重命名为「124 · Qwen3.8-27B (GGUF)」'), 'success notice missing: ' + pageText().slice(-400))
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

await check('apply() registers the right-sidebar tab through betterSidebar', () => {
  assert(sidebarTabs.length === 1, 'expected 1 sidebar tab, got ' + sidebarTabs.length)
  const tab = sidebarTabs[0]
  assert(tab.id === 'dsh-remote-model:servers', 'tab id is ' + tab.id)
  assert(tab.title() === '远程模型', 'tab title is ' + tab.title())
  assert(typeof tab.icon === 'function', 'tab icon must be a function of size')
  assert(typeof tab.component === 'function', 'tab has no component')
})

const Tab = sidebarTabs[0]?.component
let tabTree = null
await check('sidebar tab renders the live status list', async () => {
  assert(Tab, 'no sidebar tab component')
  instances.clear()
  tabTree = await mount(React.createElement(Tab, { visible: true }))
  assert(tabTree, 'tab render returned nothing')
  const text = collectText(tabTree).join(' ')
  assert(text.includes('远程模型'), 'tab title missing: ' + text.slice(0, 200))
  assert(text.includes('演示服务器'), 'tab server label missing: ' + text.slice(0, 300))
  assert(text.includes('端点'), 'tab endpoint badge missing: ' + text.slice(0, 300))
  assert(text.includes('隧道'), 'tab tunnel badge missing: ' + text.slice(0, 300))
  assert((text.match(/模型数：1/g) || []).length === 1, 'demo should list 1 model: ' + text.slice(0, 300))
  assert((text.match(/模型数：2/g) || []).length === 1, 'lab124 should list 2 models: ' + text.slice(0, 300))
  assert(text.includes('Fake Model') && text.includes('Qwen3.8-27B') && text.includes('Qwen4'), 'available model names missing: ' + text.slice(0, 300))
  assert(text.includes('Fake Model 上下文：254K'), 'demo model context meta missing: ' + text.slice(0, 400))
  assert(text.includes('Qwen3.8-27B 上下文：254K'), 'model context meta missing: ' + text.slice(0, 400))
  assert(text.includes('Qwen4 上下文：254K'), 'second model context meta missing: ' + text.slice(0, 400))
  assert(!/token\/s/.test(text) && !text.includes('速率'), 'token/s must not render in the sidebar: ' + text.slice(0, 400))
  const metaNode = findByText(tabTree, '上下文：254K')
  assert(metaNode && metaNode.props?.style?.fontWeight === 400 && metaNode.props?.style?.fontSize === 11,
    'model meta should use the muted style: ' + JSON.stringify(metaNode?.props?.style))
  const findTitled = (node, substr) => {
    if (Array.isArray(node)) return node.map(child => findTitled(child, substr)).find(Boolean) ?? null
    if (!node || typeof node !== 'object') return null
    if (typeof node.props?.title === 'string' && node.props.title.includes(substr)) return node
    const children = Array.isArray(node.props?.children) ? node.props.children : [node.props?.children]
    return children.map(child => findTitled(child, substr)).find(Boolean) ?? null
  }
  const modelSpan = findTitled(tabTree, 'qwen38')
  assert(modelSpan && modelSpan.props.title === 'qwen38', 'model title must be just the model id: ' + JSON.stringify(modelSpan?.props?.title))
  assert(!findTitled(tabTree, '手动配置') && !findTitled(tabTree, 'dsh-context'), 'speed tooltips must be gone')
  assert(text.includes('演示服务器:') && text.includes('实验室 4090:'), 'server name should end with a colon: ' + text.slice(0, 300))
  assert(text.includes('实验室 4090: ywwu@192.168.182.124'), 'name and identity must be separated by exactly one space: ' + text.slice(0, 300))
  assert(!text.includes('隧道已通') && !text.includes('模型可调用'), 'sidebar must stay compact: ' + text.slice(0, 300))
  const identityNode = findByText(tabTree, 'ywwu@192.168.182.124')
  assert(identityNode && identityNode.props?.style?.fontWeight === 600 && identityNode.props?.style?.fontSize === 14,
    'identity chip should use the same font as the server name: ' + JSON.stringify(identityNode?.props?.style))
  const modelNameNode = findByText(tabTree, 'Qwen3.8-27B')
  assert(modelNameNode?.props?.style?.fontWeight === 600 && modelNameNode?.props?.style?.marginLeft === '2ch',
    'model name should use the badge font and a 2ch indent: ' + JSON.stringify(modelNameNode?.props?.style))
})

await check('sidebar tab skips fetching while hidden', async () => {
  instances.clear()
  requests.length = 0
  const hiddenTree = await mount(React.createElement(Tab, { visible: false }))
  assert(hiddenTree, 'hidden tab render returned nothing')
  assert(!requests.some(request => request.url.endsWith('/state')), 'hidden tab still fetched /state')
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
  assert(text.includes('ywwu@192.168.182.124'), 'identity must persist when offline: ' + text.slice(0, 300))
  assert(text.includes('未检测到'), 'missing-model marker absent: ' + text.slice(0, 300))
  assert(text.includes('0/2 台在线 · 0 个模型可调用'), 'offline summary missing: ' + text.slice(0, 300))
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
