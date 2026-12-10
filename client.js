/**
 * Client half of dsh-remote-model.
 *
 * Adds a "Remote models" section to the DSH Settings shell. The section is the
 * only management surface for the plugin: each remote server (IP, SSH user,
 * password, model port or direct Base URL) and its models are edited here, and
 * the page talks to the host half through /dsh-remote-model/api/*.
 *
 * Passwords are write-only in this UI: the host reports `hasPassword` but never
 * returns the stored secret.
 */
window.__ModuleLoader__.load({
  id: 'dsh-remote-model',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const API = '/dsh-remote-model/api'
    const NS = 'dsh-remote-model'

    // The desktop shell owns the client loader, so a failed registration would
    // otherwise be invisible. Report each stage to the host half; GET /diag on
    // /dsh-remote-model/api then lists what the browser actually reached.
    function reportClient(stage, detail) {
      try {
        fetch(API + '/client-log', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ stage, detail: detail ?? null }),
          keepalive: true,
        }).catch(() => {})
      } catch {}
    }
    reportClient('factory', { href: String(window?.location?.href ?? '') })

    const DICTS = {
      zh: {
        nav: '远程模型',
        title: '远程模型服务器',
        subtitle: '在这里登记远程服务器与模型。每台服务器生成一个 DSH provider（remote-<ID>），可同时使用多台服务器、多个模型。SSH 模式用密码登录并自动建立加密转发，不需要免密配置。',
        add: '新增服务器',
        save: '保存全部',
        saving: '保存中…',
        saved: '已保存，provider 已生效',
        savedWithWarnings: '已保存，但有 {{count}} 条提醒：{{detail}}',
        modelSync: '同步模型名',
        modelSyncBusy: '同步中…',
        modelSyncOk: '已同步：{{detail}}',
        modelSyncUpToDate: '模型名已与远端一致，无需同步',
        modelSyncFailed: '同步失败：{{message}}',
        mismatchLine: '模型 ID 与远端不一致：配置 {{configured}}，远端实际提供 {{served}}',
        mismatchHint: '「同步模型名」按远端 /v1/models 改写模型 ID（显示名称保留），并用端点报告的 max_model_len 修正上下文长度。',
        modelAliased: '旧会话里残留的模型名会自动映射到唯一模型，但仍建议同步一次。',
        unsaved: '有未保存的修改',
        test: '测试连接',
        testing: '测试中…',
        loadFailed: '读取配置失败：{{message}}',
        saveFailed: '保存失败：{{message}}',
        empty: '还没有服务器。点击「新增服务器」开始。',
        idLabel: 'ID',
        idHint: '小写字母、数字、减号；provider 为 remote-<ID>',
        labelLabel: '显示名称',
        enabledLabel: '启用',
        connectionLabel: '连接方式',
        connSsh: 'SSH 隧道（密码登录）',
        connDirect: '直接 HTTP',
        sshHostLabel: '服务器 IP / 主机名',
        sshPortLabel: 'SSH 端口',
        sshUserLabel: 'SSH 用户名',
        passwordLabel: 'SSH 密码',
        passwordSaved: '已保存（留空表示不修改）',
        passwordEmpty: '未设置',
        passwordPlaceholder: '输入密码后点「保存密码」',
        savePassword: '保存密码',
        clearPassword: '清除密码',
        remotePortLabel: '远端模型端口',
        remotePortHint: '服务器 127.0.0.1 上的 vLLM 端口，例如 8001',
        baseUrlLabel: 'Base URL',
        baseUrlHint: 'Anthropic 兼容端点，例如 http://10.0.0.5:8001/v1',
        apiKeyLabel: 'API Key（可选）',
        modelsLabel: '模型',
        modelId: '模型 ID',
        modelName: '名称',
        modelContext: '上下文窗口（自动）',
        modelContextHint: '插件自动读取远端模型参数（max_model_len）后设置，无需手填',
        modelMaxTokens: '最大输出（自动）',
        modelMaxTokensHint: '插件自动读取远端模型参数（max_model_len）后设置，无需手填',
        modelSpeed: '速率(token/s)',
        addModel: '添加模型',
        removeModel: '移除',
        removeServer: '删除服务器',
        removeOk: '已删除服务器「{{label}}」',
        confirmRemove: '确认删除服务器「{{label}}」？',
        rename: '重命名',
        renameServerTitle: '重命名服务器',
        renameHint: '只改显示名称：provider ID（remote-<ID>）和模型 ID 不变。保存后右侧栏与对话栏的模型选择器会同步刷新。',
        serverDisplayName: '服务器显示名称',
        modelDisplayName: '模型「{{id}}」显示名称',
        cancel: '取消',
        saveRename: '保存重命名',
        renameOk: '已重命名为「{{label}}」',
        renameFailed: '重命名失败：{{message}}',
        renameEmpty: '显示名称不能为空',
        thinkingLabel: '思考模式',
        thinkingAuto: '跟随 DSH',
        thinkingEnabled: '开启',
        thinkingDisabled: '关闭',
        thinkingLevelLabel: '思考档位',
        thinkingLevelLow: '低 · 轻思考，快答',
        thinkingLevelMedium: '中 · 日常',
        thinkingLevelHigh: '高 · 复杂推理',
        thinkingLevelExtra: '最高 · 硬核/最长',
        thinkingLevelHint: '按档位自动换算 budget_tokens（≥ 1024，且小于最大输出）',
        temperatureLabel: '温度（留空用服务端默认）',
        providerLabel: 'Provider',
        statusLabel: '隧道状态',
        statusIdle: '未连接',
        statusConnecting: '连接中…',
        statusReady: '已连接',
        statusError: '连接失败',
        tunnelConnect: '连接隧道',
        tunnelClose: '断开隧道',
        testOk: '连接成功，{{count}} 个模型：{{models}}（{{ms}}ms）',
        testNoModels: '连接成功，但没有读到模型列表（{{ms}}ms）',
        testFailed: '失败：{{message}}',
        logTitle: '最近日志',
        logEmpty: '暂无日志',
        footer: '配置保存在 ~/.dsh-remote-model，密码 AES-256-GCM 加密；模型请到「设置 → 模型」里选择 remote-<ID>。',
        sidebarTitle: '远程模型',
        sidebarEmpty: '还没有登记远程服务器。',
        sidebarConnTunnel: '隧道',
        sidebarConnEndpoint: '端点',
        sidebarModelCount: '模型数：{{n}}',
        sidebarCtx: '上下文：{{k}}',
        sidebarSpeed: '{{n}} token/s',
        sidebarMetaSep: '， ',
        sidebarNoModels: '暂无可用模型',
        speedTipManual: '按手动配置的典型输出速率显示',
        speedTipHistory: '实测速率：来自 dsh-context 历史记录（{{n}} 次会话，输出 token ÷ 生成耗时）',
        modelSpeedTip: '留空时，右侧栏显示该模型在 dsh-context 历史记录中的实测输出速率',
        sidebarRefresh: '刷新',
        disabled: '已停用',
        statusOnline: '在线 · 可调用',
        statusChecking: '检查中…',
        statusOffline: '离线',
        statusIdleDirect: '待检查',
        statusIdleNoPassword: '未设置 SSH 密码',
        statusDisabledText: '已停用',
        modelsAvailable: '{{n}} 个模型可用',
        noModelsReturned: '端点未返回模型列表',
        lastChecked: '最近检查 {{time}}',
        refreshStatus: '刷新状态',
        refreshing: '刷新中…',
        modelMissing: '未检测到',
        extraRemoteModels: '远端另有未登记模型',
        summaryOnline: '{{a}}/{{b}} 台在线 · {{n}} 个模型可调用',
        summaryNone: '暂无已启用的服务器',
        identityTitle: '连接标识',
        tunnelOnline: '隧道已通',
        tunnelIdle: '隧道未建立',
        tunnelDown: '隧道断开',
        endpointReachable: '端点可达',
        endpointUnreachable: '端点不可达',
        modelCallable: '模型可调用',
        modelNotCallable: '模型不可调用',
        modelChecking: '检查模型中…',
        awaitProbe: '待检查',
        historyTitle: '历史连接',
        historySubtitle: '成功连通过的服务器会自动记录（只记录地址与模型，不保存密码）。点「自动连接」可重新检测并恢复隧道。',
        historyEmpty: '还没有成功连接记录。保存服务器并「测试连接」成功后会自动出现在这里。',
        historyConnect: '自动连接',
        historyConnectAll: '全部自动连接',
        historyConnecting: '连接中…',
        historyLastOk: '最近成功 {{time}}',
        historyModels: '{{count}} 个模型',
        historyGone: '服务器已删除',
        historyNotConnected: '未连接',
        historyConnected: '已连接',
        historyConnectedMsg: '{{label}} 已重新连接',
        historyFailedMsg: '{{label}} 连接失败：{{message}}',
        sidebarConnect: '自动连接',
        tabStatus: '状态',
        tabExisting: '已有模型',
        tabNew: '新增模型',
        statusPageHint: '只读视图：实时展示每台远程服务器与模型的状态。接入或修改请使用「已有模型」「新增模型」页签。',
        existingPageHint: '点击「连接」立即开隧道并检测服务器；历史连接可一键恢复。',
        existingEmpty: '还没有已保存的远程模型，请到「新增模型」页签添加。',
        savedTitle: '已保存的服务器',
        connect: '连接',
        connecting: '连接中…',
        connectOk: '{{label}} 已连接',
        connectFailed: '{{label}} 连接失败：{{message}}',
        newPageTitle: '新增远程模型',
        newPageHint: '这个页签只编辑一台新服务器：填好参数、测试连接成功后保存即生效。',
        saveAndEnable: '保存并启用',
        savedServer: '已添加，provider 已生效',
        testHint: '测试只验证连通性，不会保存配置。',
      },
      en: {
        nav: 'Remote models',
        title: 'Remote model servers',
        subtitle: 'Register remote servers and their models. Each server becomes a DSH provider (remote-<ID>); several servers and several models can be used at once. SSH mode logs in with a password and opens its own forward, so no passwordless setup is needed.',
        add: 'Add server',
        save: 'Save all',
        saving: 'Saving…',
        saved: 'Saved; providers are live',
        savedWithWarnings: 'Saved, with {{count}} warning(s): {{detail}}',
        modelSync: 'Sync model ids',
        modelSyncBusy: 'Syncing…',
        modelSyncOk: 'Synced: {{detail}}',
        modelSyncUpToDate: 'Model ids already match the endpoint',
        modelSyncFailed: 'Sync failed: {{message}}',
        mismatchLine: 'Model ids disagree: configured {{configured}}, endpoint serves {{served}}',
        mismatchHint: '"Sync model ids" rewrites the ids from the endpoint /v1/models (display names kept) and fixes the context window from max_model_len.',
        modelAliased: 'Names left over in old sessions map to the single model automatically, but syncing once is still advised.',
        unsaved: 'Unsaved changes',
        test: 'Test connection',
        testing: 'Testing…',
        loadFailed: 'Could not load the configuration: {{message}}',
        saveFailed: 'Save failed: {{message}}',
        empty: 'No servers yet. Use "Add server" to start.',
        idLabel: 'ID',
        idHint: 'Lowercase letters, digits and dashes; provider is remote-<ID>',
        labelLabel: 'Display name',
        enabledLabel: 'Enabled',
        connectionLabel: 'Connection',
        connSsh: 'SSH tunnel (password login)',
        connDirect: 'Direct HTTP',
        sshHostLabel: 'Server IP / hostname',
        sshPortLabel: 'SSH port',
        sshUserLabel: 'SSH user',
        passwordLabel: 'SSH password',
        passwordSaved: 'Saved (leave blank to keep)',
        passwordEmpty: 'Not set',
        passwordPlaceholder: 'Type a password, then "Save password"',
        savePassword: 'Save password',
        clearPassword: 'Clear password',
        remotePortLabel: 'Remote model port',
        remotePortHint: 'vLLM port on the server loopback, e.g. 8001',
        baseUrlLabel: 'Base URL',
        baseUrlHint: 'Anthropic-compatible endpoint, e.g. http://10.0.0.5:8001/v1',
        apiKeyLabel: 'API key (optional)',
        modelsLabel: 'Models',
        modelId: 'Model ID',
        modelName: 'Name',
        modelContext: 'Context window (auto)',
        modelContextHint: 'set automatically from the endpoint max_model_len',
        modelMaxTokens: 'Max output (auto)',
        modelMaxTokensHint: 'set automatically from the endpoint max_model_len',
        modelSpeed: 'Speed (token/s)',
        addModel: 'Add model',
        removeModel: 'Remove',
        removeServer: 'Delete server',
        removeOk: 'Removed {{label}}',
        confirmRemove: 'Delete server "{{label}}"?',
        rename: 'Rename',
        renameServerTitle: 'Rename server',
        renameHint: 'Display names only: the provider ID (remote-<ID>) and model IDs stay the same. The right sidebar and the chat model selector refresh after saving.',
        serverDisplayName: 'Server display name',
        modelDisplayName: 'Display name of model "{{id}}"',
        cancel: 'Cancel',
        saveRename: 'Save rename',
        renameOk: 'Renamed to "{{label}}"',
        renameFailed: 'Rename failed: {{message}}',
        renameEmpty: 'Display name must not be empty',
        thinkingLabel: 'Thinking',
        thinkingAuto: 'Follow DSH',
        thinkingEnabled: 'Enabled',
        thinkingDisabled: 'Disabled',
        thinkingLevelLabel: 'Thinking level',
        thinkingLevelLow: 'Low · quick answer',
        thinkingLevelMedium: 'Medium · everyday',
        thinkingLevelHigh: 'High · deep reasoning',
        thinkingLevelExtra: 'Max · hardest/longest',
        thinkingLevelHint: 'budget_tokens is derived from the level (>= 1024 and below max output)',
        temperatureLabel: 'Temperature (blank = server default)',
        providerLabel: 'Provider',
        statusLabel: 'Tunnel',
        statusIdle: 'Idle',
        statusConnecting: 'Connecting…',
        statusReady: 'Connected',
        statusError: 'Failed',
        tunnelConnect: 'Connect tunnel',
        tunnelClose: 'Close tunnel',
        testOk: 'Connected; {{count}} model(s): {{models}} ({{ms}}ms)',
        testNoModels: 'Connected, but the model list was empty ({{ms}}ms)',
        testFailed: 'Failed: {{message}}',
        logTitle: 'Recent log',
        logEmpty: 'No log entries',
        footer: 'Configuration lives in ~/.dsh-remote-model; passwords are AES-256-GCM encrypted. Pick remote-<ID> under Settings → Models.',
        sidebarTitle: 'Remote models',
        sidebarEmpty: 'No remote servers registered yet.',
        sidebarConnTunnel: 'Tunnel',
        sidebarConnEndpoint: 'Endpoint',
        sidebarModelCount: 'Models: {{n}}',
        sidebarCtx: 'Context: {{k}}',
        sidebarSpeed: '{{n}} token/s',
        sidebarMetaSep: ', ',
        sidebarNoModels: 'No models available',
        speedTipManual: 'Typical output speed from the manual setting',
        speedTipHistory: 'Measured speed from dsh-context history ({{n}} session(s), output tokens ÷ generation time)',
        modelSpeedTip: 'When empty, the sidebar shows this model\'s speed measured in the dsh-context history',
        sidebarRefresh: 'Refresh',
        disabled: 'Disabled',
        statusOnline: 'Online · callable',
        statusChecking: 'Checking…',
        statusOffline: 'Offline',
        statusIdleDirect: 'Not checked yet',
        statusIdleNoPassword: 'SSH password not set',
        statusDisabledText: 'Disabled',
        modelsAvailable: '{{n}} model(s) available',
        noModelsReturned: 'Endpoint returned no model list',
        lastChecked: 'Checked {{time}}',
        refreshStatus: 'Refresh status',
        refreshing: 'Refreshing…',
        modelMissing: 'not detected',
        extraRemoteModels: 'Unregistered remote models',
        summaryOnline: '{{a}}/{{b}} server(s) online · {{n}} model(s) callable',
        summaryNone: 'No enabled servers yet',
        identityTitle: 'Connection identity',
        tunnelOnline: 'Tunnel up',
        tunnelIdle: 'Tunnel not up',
        tunnelDown: 'Tunnel down',
        endpointReachable: 'Endpoint reachable',
        endpointUnreachable: 'Endpoint unreachable',
        modelCallable: 'Models callable',
        modelNotCallable: 'Models not callable',
        modelChecking: 'Checking models…',
        awaitProbe: 'Awaiting probe',
        historyTitle: 'Connection history',
        historySubtitle: 'Successful connections are recorded automatically (address and models only, never passwords). "Auto-connect" re-checks and restores the tunnel.',
        historyEmpty: 'No successful connections yet. Save a server and pass "Test connection" to build history.',
        historyConnect: 'Auto-connect',
        historyConnectAll: 'Auto-connect all',
        historyConnecting: 'Connecting…',
        historyLastOk: 'last ok {{time}}',
        historyModels: '{{count}} models',
        historyGone: 'server deleted',
        historyNotConnected: 'not connected',
        historyConnected: 'connected',
        historyConnectedMsg: '{{label}} connected',
        historyFailedMsg: '{{label}} failed: {{message}}',
        sidebarConnect: 'Auto-connect',
        tabStatus: 'Status',
        tabExisting: 'Existing models',
        tabNew: 'Add model',
        statusPageHint: 'Read-only view of every remote server and model. Use the "Existing models" or "Add model" tab to manage them.',
        existingPageHint: 'Click "Connect" to open the tunnel and probe the server; history entries can be restored in one click.',
        existingEmpty: 'No saved remote models yet. Add one on the "Add model" tab.',
        savedTitle: 'Saved servers',
        connect: 'Connect',
        connecting: 'Connecting…',
        connectOk: '{{label}} connected',
        connectFailed: '{{label}} failed: {{message}}',
        newPageTitle: 'Add a remote model',
        newPageHint: 'This tab edits one new server only: fill in the connection, test it, then save to enable it.',
        saveAndEnable: 'Save and enable',
        savedServer: 'Added; providers are live',
        testHint: 'Testing only checks connectivity; nothing is saved.',
      },
    }

    const language = typeof navigator !== 'undefined' && typeof navigator.language === 'string'
      ? navigator.language.toLowerCase()
      : 'en'
    const active = language.startsWith('zh') ? 'zh' : 'en'

    function t(key, vars) {
      const dict = DICTS[active] ?? DICTS.en
      let text = dict[key] ?? DICTS.en[key] ?? key
      if (vars && typeof text === 'string') {
        for (const [name, value] of Object.entries(vars)) {
          text = text.split('{{' + name + '}}').join(String(value))
        }
      }
      return text
    }

    const COLORS = {
      text: 'var(--dsw-alias-label-primary, #111827)',
      secondary: 'var(--dsw-alias-label-secondary, #6b7280)',
      border: 'var(--dsw-alias-border-l1, #e5e7eb)',
      layer: 'var(--dsw-alias-bg-layer-1, #ffffff)',
      inset: 'var(--dsw-alias-bg-layer-2, #f9fafb)',
      primary: 'var(--dsw-alias-brand-primary, #2563eb)',
      danger: 'var(--dsw-alias-label-danger, #dc2626)',
      ok: 'var(--dsw-alias-label-success, #16a34a)',
      warn: 'var(--dsw-alias-label-warning, #d97706)',
    }

    const styles = {
      page: { color: COLORS.text, padding: '4px 2px 32px', lineHeight: 1.5, fontSize: 13 },
      header: { marginBottom: 16 },
      h1: { fontSize: 18, fontWeight: 600, margin: '0 0 6px' },
      subtitle: { color: COLORS.secondary, margin: 0, maxWidth: 760 },
      card: {
        border: '1px solid ' + COLORS.border,
        borderRadius: 12,
        background: COLORS.layer,
        padding: 16,
        marginBottom: 14,
      },
      cardHead: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' },
      cardTitle: { fontSize: 14, fontWeight: 600, margin: 0 },
      chip: {
        display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 8px',
        borderRadius: 999, fontSize: 11, background: COLORS.inset, color: COLORS.secondary,
      },
      statusBanner: {
        display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
        padding: '8px 10px', borderRadius: 8, marginBottom: 12,
        background: COLORS.inset, border: '1px solid ' + COLORS.border,
      },
      statusDot: { width: 10, height: 10, borderRadius: 999, display: 'inline-block', flex: '0 0 auto' },
      statusText: { fontSize: 13, fontWeight: 600 },
      statusDetail: { fontSize: 12, color: COLORS.secondary },
      modelChip: {
        display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 9px',
        borderRadius: 999, fontSize: 12, background: COLORS.layer, border: '1px solid ' + COLORS.border,
      },
      modelDot: { width: 7, height: 7, borderRadius: 999, display: 'inline-block', flex: '0 0 auto' },
      statusChip: {
        display: 'inline-flex', alignItems: 'center', gap: 6, padding: '2px 10px',
        borderRadius: 999, fontSize: 12, background: COLORS.layer, border: '1px solid ' + COLORS.border,
        minWidth: 0,
      },
      summaryBar: {
        display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
        marginBottom: 14, padding: '8px 12px', borderRadius: 8,
        background: COLORS.inset, border: '1px solid ' + COLORS.border,
      },
      summaryText: { fontSize: 13, fontWeight: 600 },
      historyBox: {
        border: '1px solid ' + COLORS.border, borderRadius: 10,
        background: COLORS.inset, padding: '10px 12px', marginBottom: 14,
      },
      historyRow: {
        display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
        padding: '6px 0', borderTop: '1px solid ' + COLORS.border,
      },
      historyLabel: { fontSize: 12.5, fontWeight: 600 },
      historyMeta: { fontSize: 11.5, color: COLORS.secondary, marginTop: 1 },
      dialogBackdrop: {
        position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(15,23,42,0.38)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
      },
      dialog: {
        width: 'min(560px, 94vw)', maxHeight: '86vh', overflow: 'auto',
        background: COLORS.layer, color: COLORS.text, border: '1px solid ' + COLORS.border,
        borderRadius: 12, padding: 16, boxShadow: '0 18px 48px rgba(15,23,42,0.24)',
      },
      dialogHead: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 },
      dialogTitle: { fontSize: 15, fontWeight: 600 },
      dialogActions: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 },
      sidebarPage: { color: COLORS.text, padding: '2px 2px 24px', fontSize: 12.5, lineHeight: 1.5 },
      sidebarHead: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 },
      sidebarTitle: { fontSize: 14, fontWeight: 600, margin: 0 },
      sidebarItem: {
        border: '1px solid ' + COLORS.border, borderRadius: 10,
        background: COLORS.layer, padding: '8px 10px', marginBottom: 8,
      },
      sideBadges: { display: 'flex', alignItems: 'center', gap: 14, marginTop: 2 },
      sideBadge: { display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 600 },
      sideDot: { width: 7, height: 7, borderRadius: 999, display: 'inline-block', flex: '0 0 auto' },
      sideModels: { display: 'flex', flexWrap: 'wrap', marginTop: 2 },
      sideModelName: {
        display: 'inline-block', fontSize: 11.5, fontWeight: 600,
        marginLeft: '2ch', lineHeight: 1.8,
      },
      sideModelMeta: {
        display: 'inline-block', fontSize: 11, fontWeight: 400,
        color: COLORS.secondary, marginLeft: 6, lineHeight: 1.8,
      },
      grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 },
      field: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 },
      label: { fontSize: 12, color: COLORS.secondary },
      hint: { fontSize: 11, color: COLORS.secondary },
      input: {
        width: '100%', boxSizing: 'border-box', padding: '6px 8px', fontSize: 13,
        color: COLORS.text, background: COLORS.layer,
        border: '1px solid ' + COLORS.border, borderRadius: 6, outline: 'none',
      },
      select: {
        width: '100%', boxSizing: 'border-box', padding: '6px 8px', fontSize: 13,
        color: COLORS.text, background: COLORS.layer,
        border: '1px solid ' + COLORS.border, borderRadius: 6,
      },
      row: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
      button: {
        padding: '5px 12px', fontSize: 12, borderRadius: 6, cursor: 'pointer',
        border: '1px solid ' + COLORS.border, background: COLORS.layer, color: COLORS.text,
      },
      primaryButton: {
        padding: '5px 14px', fontSize: 12, borderRadius: 6, cursor: 'pointer',
        border: '1px solid ' + COLORS.primary, background: COLORS.primary, color: '#fff',
      },
      dangerButton: {
        padding: '5px 12px', fontSize: 12, borderRadius: 6, cursor: 'pointer',
        border: '1px solid ' + COLORS.border, background: 'transparent', color: COLORS.danger,
      },
      modelsTable: { width: '100%', borderCollapse: 'collapse', marginTop: 4 },
      th: { textAlign: 'left', fontSize: 11, color: COLORS.secondary, fontWeight: 500, padding: '4px 6px' },
      td: { padding: '4px 6px', verticalAlign: 'middle' },
      notice: { padding: '8px 10px', borderRadius: 8, fontSize: 12, marginBottom: 12 },
      log: {
        fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: 11,
        background: COLORS.inset, borderRadius: 8, padding: 10, maxHeight: 160, overflow: 'auto',
        whiteSpace: 'pre-wrap', color: COLORS.secondary,
      },
      sectionTitle: { fontSize: 13, fontWeight: 600, margin: '14px 0 6px' },
      tabs: { display: 'flex', gap: 6, marginBottom: 14, borderBottom: '1px solid ' + COLORS.border },
      tab: {
        padding: '7px 12px', fontSize: 13, cursor: 'pointer', background: 'transparent',
        border: 'none', borderBottom: '2px solid transparent', color: COLORS.secondary,
      },
      tabActive: { color: COLORS.primary, borderBottomColor: COLORS.primary, fontWeight: 600 },
      h2: { fontSize: 15, fontWeight: 600, margin: '0 0 4px' },
    }

    function statusText(status) {
      if (status === 'ready') return t('statusReady')
      if (status === 'connecting') return t('statusConnecting')
      if (status === 'error') return t('statusError')
      return t('statusIdle')
    }

    function statusColor(status) {
      if (status === 'ready') return COLORS.ok
      if (status === 'error') return COLORS.danger
      return COLORS.secondary
    }

    const HEALTH_TONE = {
      online: { color: COLORS.ok, pulse: false },
      checking: { color: '#d97706', pulse: true },
      offline: { color: COLORS.danger, pulse: false },
      idle: { color: COLORS.secondary, pulse: false },
    }

    function healthOf(health, id) {
      const entry = health?.[id]
      if (entry && typeof entry.state === 'string') return entry
      return { state: 'idle', error: null, models: [], checkedAt: null, latencyMs: null }
    }

    /** Display identity: user@host for SSH, endpoint host for direct. */
    function serverIdentity(server) {
      if (server.connection === 'ssh') {
        const host = server.sshHost || ''
        if (!host) return ''
        const user = server.sshUser ? server.sshUser + '@' : ''
        const port = server.sshPort && server.sshPort !== 22 ? ':' + server.sshPort : ''
        return user + host + port
      }
      const base = server.baseUrl || server.remoteBaseURL || ''
      if (!base) return ''
      try { return new URL(base).host } catch (error) { return base }
    }

    /** Prefer the configured display name for a model id; fall back to the id. */
    function modelDisplayName(server, id) {
      const model = (server.models ?? []).find(m => m.id === id)
      return model && model.name !== '' ? model.name : id
    }

    /** Format a context window (in tokens) as a compact K/M string, e.g. 260096 -> '254K'. */
    function contextKText(tokens) {
      const n = Number(tokens)
      if (!Number.isFinite(n) || n <= 0) return ''
      const k = n / 1024
      if (k >= 1024) {
        const m = Math.round((k / 1024) * 10) / 10
        return (m % 1 === 0 ? String(m) : m) + 'M'
      }
      const r = Math.round(k * 10) / 10
      return (r % 1 === 0 ? String(r) : r) + 'K'
    }

    /** '上下文：254K' — only the parts configured for this model. */
    function modelMetaText(server, modelId) {
      const model = Array.isArray(server?.models) ? server.models.find(m => m && m.id === modelId) : null
      if (!model) return ''
      const parts = []
      const ctx = contextKText(model.contextWindow)
      if (ctx !== '') parts.push(t('sidebarCtx', { k: ctx }))
      return parts.join(t('sidebarMetaSep'))
    }

    /** Display identity for a stored history entry (no live server needed). */
    function historyIdentity(entry) {
      if (entry.connection === 'ssh') {
        const host = entry.sshHost || ''
        if (!host) return ''
        const user = entry.sshUser ? entry.sshUser + '@' : ''
        const port = entry.sshPort && entry.sshPort !== 22 ? ':' + entry.sshPort : ''
        return user + host + port
      }
      const base = entry.remoteBaseURL || ''
      if (!base) return ''
      try { return new URL(base).host } catch (error) { return base }
    }

    /** Layer 1 — is the remote server reachable (tunnel / network)? */
    function connectivityMeta(server, tunnel, entry) {
      if (server.enabled === false) return { tone: 'idle', text: t('statusDisabledText'), detail: '' }
      if (server.connection === 'ssh') {
        const st = tunnel?.status ?? 'idle'
        if (st === 'ready') return { tone: 'online', text: t('tunnelOnline'), detail: '' }
        if (st === 'connecting') return { tone: 'checking', text: t('statusChecking'), detail: '' }
        if (st === 'error') return { tone: 'offline', text: t('tunnelDown'), detail: tunnel.error ?? '' }
        return { tone: 'idle', text: t('tunnelIdle'), detail: '' }
      }
      if (entry.state === 'checking') return { tone: 'checking', text: t('modelChecking'), detail: '' }
      if (entry.state === 'online') return { tone: 'online', text: t('endpointReachable'), detail: '' }
      if (entry.state === 'offline') return { tone: 'offline', text: t('endpointUnreachable'), detail: entry.error ?? '' }
      return { tone: 'idle', text: t('awaitProbe'), detail: '' }
    }

    /** Layer 2 — is the remote model actually callable? */
    function modelMeta(server, entry) {
      if (server.enabled === false) return { tone: 'idle', text: t('statusDisabledText'), detail: '' }
      if (entry.state === 'checking') return { tone: 'checking', text: t('modelChecking'), detail: '' }
      if (entry.state === 'online') {
        const detail = entry.models.length > 0 ? t('modelsAvailable', { n: entry.models.length }) : t('noModelsReturned')
        return { tone: 'online', text: t('modelCallable') + ' · ' + detail, detail: '' }
      }
      if (entry.state === 'offline') return { tone: 'offline', text: t('modelNotCallable'), detail: entry.error ?? '' }
      return { tone: 'idle', text: t('awaitProbe'), detail: '' }
    }

    function summaryText(servers, health) {
      const enabled = servers.filter(server => server.enabled !== false)
      if (enabled.length === 0) return t('summaryNone')
      const online = enabled.filter(server => healthOf(health, server.id).state === 'online').length
      const models = enabled.reduce((sum, server) => sum + healthOf(health, server.id).models.length, 0)
      return t('summaryOnline', { a: online, b: enabled.length, n: models })
    }

    /**
     * Compact sidebar state: one connectivity badge (tunnel / endpoint) whose
     * colour is green when the link is up and red when it is down, plus the
     * list of models the remote endpoint actually exposes right now.
     */
    function sidebarStatus(server, tunnel, entry) {
      const models = (entry.models ?? []).slice()
      const label = t(server.connection === 'ssh' ? 'sidebarConnTunnel' : 'sidebarConnEndpoint')
      if (server.enabled === false) {
        return { label, tone: COLORS.secondary, models, countTone: COLORS.secondary }
      }
      let tone = COLORS.secondary
      if (server.connection === 'ssh') {
        const status = tunnel?.status ?? 'idle'
        tone = status === 'ready' ? COLORS.ok
          : status === 'error' ? COLORS.danger
            : status === 'connecting' ? COLORS.primary : COLORS.secondary
      } else {
        tone = entry.state === 'online' ? COLORS.ok
          : entry.state === 'offline' ? COLORS.danger
            : entry.state === 'checking' ? COLORS.primary : COLORS.secondary
      }
      const countTone = entry.state === 'offline' ? COLORS.danger
        : models.length > 0 ? COLORS.ok : COLORS.secondary
      return { label, tone, models, countTone }
    }

    function StatusChip({ meta }) {
      const tone = HEALTH_TONE[meta.tone] ?? HEALTH_TONE.idle
      return h('span', { style: styles.statusChip, title: meta.detail },
        h('span', { style: { ...styles.statusDot, width: 8, height: 8, background: tone.color, ...(tone.pulse ? { animation: 'rpm-pulse 1.2s ease-in-out infinite' } : {}) } }),
        h('span', { style: { ...styles.statusText, fontSize: 12, color: tone.color } }, meta.text),
        meta.detail !== ''
          ? h('span', { style: styles.statusDetail }, meta.detail.length > 60 ? meta.detail.slice(0, 60) + '…' : meta.detail)
          : null)
    }

    /** Two-layer status: [server reachable] + [model callable] + last check time. */
    function StatusRow({ server, tunnel, entry }) {
      return h('div', { style: styles.statusBanner },
        h(StatusChip, { meta: connectivityMeta(server, tunnel, entry) }),
        h(StatusChip, { meta: modelMeta(server, entry) }),
        entry.checkedAt !== null && entry.checkedAt !== undefined
          ? h('span', { style: styles.statusDetail }, t('lastChecked', { time: new Date(entry.checkedAt).toLocaleTimeString() }))
          : null)
    }

    function ModelChips({ server, entry }) {
      const remote = new Set(entry.models ?? [])
      const configured = (server.models ?? []).filter(model => model.id !== '')
      const extra = [...remote].filter(id => !configured.some(model => model.id === id))
      if (configured.length === 0 && extra.length === 0) return null
      return h('div', { style: { ...styles.row, marginTop: 8 } },
        configured.map(model => {
          const ok = remote.has(model.id)
          return h('span', { key: model.id, style: styles.modelChip, title: ok ? model.id : t('modelMissing') },
            h('span', { style: { ...styles.modelDot, background: ok ? COLORS.ok : COLORS.secondary } }),
            model.id,
            model.name !== '' ? ' · ' + model.name : '',
            ok ? '' : '（' + t('modelMissing') + '）')
        }),
        extra.length > 0
          ? h('span', { style: { ...styles.modelChip, color: COLORS.secondary }, title: extra.join(', ') },
            t('extraRemoteModels') + '：' + extra.join(', '))
          : null)
    }

    function emptyModel() {
      return { id: '', name: '', contextWindow: 131072, maxTokens: 32768, tokensPerSec: 0 }
    }

    function emptyServer() {
      const suffix = Math.random().toString(36).slice(2, 6)
      return {
        id: 'srv-' + suffix,
        label: '',
        enabled: true,
        connection: 'ssh',
        sshHost: '',
        sshPort: 22,
        sshUser: '',
        remoteHost: '127.0.0.1',
        remotePort: 8001,
        remoteBaseURL: '',
        apiKey: 'local',
        thinkingMode: 'auto',
        thinkingLevel: 'medium',
        maxTokens: 32768,
        temperature: '',
        systemSuffix: '',
        models: [emptyModel()],
      }
    }

    /** Server objects coming from the host define `temperature` as number|undefined. */
    function toDraft(server) {
      return {
        ...server,
        temperature: typeof server.temperature === 'number' ? String(server.temperature) : '',
        models: server.models.map(model => ({ ...model })),
      }
    }

    function toPayload(server) {
      const temperature = Number(server.temperature)
      return {
        ...server,
        temperature: server.temperature !== '' && Number.isFinite(temperature) ? temperature : undefined,
      }
    }

    async function request(path, init) {
      const response = await fetch(API + path, {
        headers: { 'content-type': 'application/json' },
        ...init,
      })
      const payload = await response.json().catch(() => null)
      if (payload === null) throw new Error('HTTP ' + response.status)
      if (payload.ok === false && Array.isArray(payload.errors)) throw new Error(payload.errors.join('；'))
      if (payload.ok === false && typeof payload.error === 'string') throw new Error(payload.error)
      return payload
    }

    function Field(props) {
      const { label, hint, children } = props
      return h('div', { style: styles.field },
        h('label', { style: styles.label }, label),
        children,
        hint ? h('span', { style: styles.hint }, hint) : null)
    }

    function TextInput(props) {
      const { value, onChange, placeholder, type, disabled } = props
      return h('input', {
        style: { ...styles.input, ...(disabled ? { opacity: 0.6 } : {}) },
        type: type ?? 'text',
        value: value ?? '',
        placeholder: placeholder ?? '',
        disabled: disabled === true,
        onChange: event => onChange(event.target.value),
      })
    }

    function Notice(props) {
      const { kind, children } = props
      const palette = kind === 'error'
        ? { background: 'rgba(220,38,38,0.08)', color: COLORS.danger }
        : kind === 'warn'
          ? { background: 'rgba(217,119,6,0.10)', color: COLORS.warn }
          : { background: 'rgba(22,163,74,0.08)', color: COLORS.ok }
      return h('div', { style: { ...styles.notice, ...palette } }, children)
    }

    function ModelRows(props) {
      const { server, index, patchServer } = props
      const models = server.models

      const patchModel = (modelIndex, key, value) => {
        const next = models.map((model, i) => (i === modelIndex ? { ...model, [key]: value } : model))
        patchServer(index, 'models', next)
      }

      const removeModel = (modelIndex) => {
        patchServer(index, 'models', models.filter((_, i) => i !== modelIndex))
      }

      return h('div', null,
        h('div', { style: styles.sectionTitle }, t('modelsLabel')),
        h('table', { style: styles.modelsTable },
          h('thead', null,
            h('tr', null,
              h('th', { style: styles.th }, t('modelId')),
              h('th', { style: styles.th }, t('modelName')),
              h('th', { style: styles.th }, t('modelContext')),
              h('th', { style: styles.th }, t('modelMaxTokens')),
              h('th', { style: styles.th }, ''))),
          h('tbody', null,
            models.map((model, modelIndex) => h('tr', { key: modelIndex },
              h('td', { style: styles.td },
                h(TextInput, {
                  value: model.id,
                  placeholder: 'qwen38',
                  onChange: value => patchModel(modelIndex, 'id', value),
                })),
              h('td', { style: styles.td },
                h(TextInput, {
                  value: model.name,
                  placeholder: 'Qwen3.8-27B',
                  onChange: value => patchModel(modelIndex, 'name', value),
                })),
              h('td', { style: { ...styles.td, color: COLORS.secondary } },
                h('span', { title: t('modelContextHint') }, String(model.contextWindow))),
              h('td', { style: { ...styles.td, color: COLORS.secondary } },
                h('span', { title: t('modelMaxTokensHint') }, String(model.maxTokens))),
              h('td', { style: styles.td },
                h('button', {
                  style: styles.dangerButton,
                  onClick: () => removeModel(modelIndex),
                  disabled: models.length <= 1,
                }, t('removeModel'))))))),
        h('div', { style: { marginTop: 6 } },
          h('button', {
            style: styles.button,
            onClick: () => patchServer(index, 'models', [...models, emptyModel()]),
          }, t('addModel'))))
    }

    /**
     * Configured model ids versus the ids the endpoint actually serves. One
     * hook, used by the status card and the saved-server row, so the verdict
     * and the fix (POST /models/sync) can never drift apart.
     */
    function useModelSync(server, entry, onSynced) {
      const [busy, setBusy] = React.useState(false)
      const [note, setNote] = React.useState('')
      const configured = (server.models ?? []).map(model => model.id).filter(id => id !== '')
      const served = Array.isArray(entry?.models) ? entry.models : []
      const ready = entry?.state === 'online' && served.length > 0
      const missing = ready ? configured.filter(id => !served.includes(id)) : []
      const extra = ready ? served.filter(id => !configured.includes(id)) : []
      const sync = async () => {
        if (busy) return
        setBusy(true)
        setNote('')
        try {
          const outcome = await request('/models/sync', {
            method: 'POST',
            body: JSON.stringify({ id: server.id }),
          })
          const changes = Array.isArray(outcome?.changes) ? outcome.changes : []
          setNote(changes.length === 0 ? t('modelSyncUpToDate') : t('modelSyncOk', { detail: changes.join('；') }))
          if (typeof onSynced === 'function') await onSynced()
        } catch (error) {
          setNote(t('modelSyncFailed', { message: error.message ?? String(error) }))
        } finally {
          setBusy(false)
        }
      }
      return { ready, configured, missing, extra, busy, note, sync, disagree: missing.length > 0 || extra.length > 0 }
    }

    /** The mismatch and the single button that resolves it. */
    function MismatchNotice({ server, entry, onSynced }) {
      const state = useModelSync(server, entry, onSynced)
      if (!state.disagree) return null
      return h('div', {
        style: { ...styles.notice, background: 'rgba(217,119,6,0.10)', color: COLORS.warn, display: 'block' },
      },
        h('div', { style: { ...styles.row, gap: 8 } },
          h('span', { style: { flex: 1, minWidth: 200 } },
            t('mismatchLine', {
              configured: state.missing.length > 0 ? state.missing.join(', ') : '—',
              served: state.extra.length > 0 ? state.extra.join(', ') : '—',
            })),
          h('button', {
            style: styles.button,
            disabled: state.busy,
            onClick: state.sync,
          }, state.busy ? t('modelSyncBusy') : t('modelSync'))),
        h('div', { style: { ...styles.hint, marginTop: 4, color: COLORS.warn } }, t('mismatchHint')),
        state.note !== '' ? h('div', { style: { ...styles.hint, marginTop: 4 } }, state.note) : null)
    }

    /** Status page card: strictly read-only; editing lives on the other two tabs. */
    function ServerStatusCard({ server, tunnel, health, onSynced }) {
      const entry = healthOf(health, server.id)
      const status = tunnel?.status ?? 'idle'
      return h('section', { style: styles.card },
        h('div', { style: styles.cardHead },
          h('h3', { style: styles.cardTitle }, server.label || server.id),
          serverIdentity(server) !== ''
            ? h('span', {
                style: { ...styles.chip, fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace' },
                title: t('identityTitle'),
              }, serverIdentity(server))
            : null,
          h('span', { style: styles.chip }, t('providerLabel') + ' · remote-' + server.id),
          server.enabled === false ? h('span', { style: styles.chip }, t('disabled')) : null,
          h('span', { style: { flex: 1 } }),
          server.connection === 'ssh'
            ? h('span', { style: { ...styles.chip, color: statusColor(status) } },
              t('statusLabel') + ' · ' + statusText(status))
            : null),
        h(StatusRow, { server, tunnel, entry }),
        h(ModelChips, { server, entry }),
        h(MismatchNotice, { server, entry, onSynced }),
        entry.error !== null && entry.error !== undefined && entry.error !== ''
          ? h('div', { style: { ...styles.hint, marginTop: 6, color: COLORS.danger } }, entry.error)
          : null)
    }

    /**
     * "Add model" tab: edits exactly one brand-new server. Existing servers are
     * never touched here — saving appends the tested draft to the saved list.
     */
    function NewServerForm({ servers, onSaved }) {
      const [draft, setDraft] = React.useState(() => toDraft({ ...emptyServer(), hasPassword: false }))
      const [password, setPassword] = React.useState('')
      const [busy, setBusy] = React.useState('')
      const [result, setResult] = React.useState(null)
      const [error, setError] = React.useState('')

      const patch = (key, value) => setDraft(current => ({ ...current, [key]: value }))
      const patchServer = (ignoredIndex, key, value) => patch(key, value)

      const test = async () => {
        setBusy('test')
        setResult(null)
        setError('')
        try {
          const outcome = await request('/test', {
            method: 'POST',
            body: JSON.stringify({ server: toPayload(draft), password: password === '' ? undefined : password }),
          })
          setResult(outcome)
        } catch (testError) {
          setResult({ ok: false, error: testError.message ?? String(testError) })
        } finally {
          setBusy('')
        }
      }

      const save = async () => {
        setBusy('save')
        setResult(null)
        setError('')
        try {
          const outcome = await request('/servers', {
            method: 'POST',
            body: JSON.stringify({ servers: [...servers.map(toPayload), toPayload(draft)] }),
          })
          if (draft.connection === 'ssh' && password !== '') {
            await request('/password', { method: 'POST', body: JSON.stringify({ id: draft.id, password }) })
          }
          setDraft(toDraft({ ...emptyServer(), hasPassword: false }))
          setPassword('')
          setResult({
            ok: true,
            saved: true,
            warnings: Array.isArray(outcome?.warnings) ? outcome.warnings : [],
          })
          await onSaved()
        } catch (saveError) {
          setError(t('saveFailed', { message: saveError.message ?? String(saveError) }))
        } finally {
          setBusy('')
        }
      }

      return h('section', { style: styles.card },
        h('div', { style: styles.cardHead },
          h('h3', { style: styles.cardTitle }, t('newPageTitle')),
          h('span', { style: styles.chip }, t('providerLabel') + ' · remote-' + draft.id),
          h('span', { style: { flex: 1 } })),
        h('p', { style: { ...styles.hint, margin: '0 0 10px' } }, t('newPageHint')),

        h('div', { style: styles.grid },
          h(Field, { label: t('labelLabel') },
            h(TextInput, { value: draft.label, placeholder: '实验室 4090', onChange: value => patch('label', value) })),
          h(Field, { label: t('connectionLabel') },
            h('select', {
              style: styles.select,
              value: draft.connection,
              onChange: event => patch('connection', event.target.value),
            },
              h('option', { value: 'ssh' }, t('connSsh')),
              h('option', { value: 'direct' }, t('connDirect'))))),

        draft.connection === 'ssh'
          ? h('div', null,
            h('div', { style: { ...styles.grid, marginTop: 10 } },
              h(Field, { label: t('sshHostLabel') },
                h(TextInput, { value: draft.sshHost, placeholder: '192.168.1.20', onChange: value => patch('sshHost', value) })),
              h(Field, { label: t('sshPortLabel') },
                h(TextInput, { value: String(draft.sshPort), onChange: value => patch('sshPort', Number(value) || 0) })),
              h(Field, { label: t('sshUserLabel') },
                h(TextInput, { value: draft.sshUser, placeholder: 'root', onChange: value => patch('sshUser', value) })),
              h(Field, { label: t('remotePortLabel'), hint: t('remotePortHint') },
                h(TextInput, { value: String(draft.remotePort), onChange: value => patch('remotePort', Number(value) || 0) })),
              h(Field, { label: t('passwordLabel') },
                h(TextInput, {
                  type: 'password',
                  value: password,
                  placeholder: t('passwordPlaceholder'),
                  onChange: setPassword,
                }))))
          : h('div', { style: { ...styles.grid, marginTop: 10 } },
            h(Field, { label: t('baseUrlLabel'), hint: t('baseUrlHint') },
              h(TextInput, { value: draft.remoteBaseURL, placeholder: 'http://10.0.0.5:8001/v1', onChange: value => patch('remoteBaseURL', value) })),
            h(Field, { label: t('apiKeyLabel') },
              h(TextInput, { value: draft.apiKey, placeholder: 'local', onChange: value => patch('apiKey', value) }))),

        h('div', { style: { ...styles.grid, marginTop: 10 } },
          h(Field, { label: t('thinkingLabel') },
            h('select', {
              style: styles.select,
              value: draft.thinkingMode,
              onChange: event => patch('thinkingMode', event.target.value),
            },
              h('option', { value: 'auto' }, t('thinkingAuto')),
              h('option', { value: 'enabled' }, t('thinkingEnabled')),
              h('option', { value: 'disabled' }, t('thinkingDisabled')))),
          h(Field, { label: t('thinkingLevelLabel'), hint: t('thinkingLevelHint') },
            h('select', {
              style: styles.select,
              value: draft.thinkingLevel,
              onChange: event => patch('thinkingLevel', event.target.value),
            },
              h('option', { value: 'low' }, t('thinkingLevelLow')),
              h('option', { value: 'medium' }, t('thinkingLevelMedium')),
              h('option', { value: 'high' }, t('thinkingLevelHigh')),
              h('option', { value: 'extra' }, t('thinkingLevelExtra')))),
          h(Field, { label: t('temperatureLabel') },
            h(TextInput, { value: draft.temperature, placeholder: '0.7', onChange: value => patch('temperature', value) }))),

        h(ModelRows, { server: draft, index: 0, patchServer }),

        result !== null
          ? h('div', { style: { marginTop: 10 } },
            result.saved === true
              ? h('div', null,
                h(Notice, { kind: 'ok' }, t('savedServer')),
                (Array.isArray(result.warnings) ? result.warnings : []).map((warning, warningIndex) => (
                  h(Notice, { key: 'warn-' + warningIndex, kind: 'warn' }, warning))))
              : result.ok
                ? h(Notice, { kind: 'ok' },
                  result.models && result.models.length > 0
                    ? t('testOk', { count: result.models.length, models: result.models.join(', '), ms: result.latencyMs ?? 0 })
                    : t('testNoModels', { ms: result.latencyMs ?? 0 }))
                : h(Notice, { kind: 'error' }, t('testFailed', { message: result.error ?? '' })))
          : null,
        error !== '' ? h(Notice, { kind: 'error' }, error) : null,

        h('div', { style: { ...styles.row, marginTop: 12, borderTop: '1px solid ' + COLORS.border, paddingTop: 10 } },
          h('button', {
            style: styles.primaryButton,
            disabled: busy !== '',
            onClick: test,
          }, busy === 'test' ? t('testing') : t('test')),
          h('button', {
            style: styles.button,
            disabled: busy !== '',
            onClick: save,
          }, busy === 'save' ? t('saving') : t('saveAndEnable')),
          h('span', { style: styles.hint }, t('testHint'))))
    }

    /**
     * Three-tab settings page:
     *   status   — read-only live picture of every remote server/model;
     *   existing — saved servers plus the recorded history, each one connectable;
     *   new      — exactly one new server form with test-then-save.
     */
    function SettingsSection() {
      const [page, setPage] = React.useState('status')
      const [loading, setLoading] = React.useState(true)
      const [servers, setServers] = React.useState([])
      const [tunnels, setTunnels] = React.useState({})
      const [health, setHealth] = React.useState({})
      const [log, setLog] = React.useState([])
      const [history, setHistory] = React.useState([])
      const [refreshing, setRefreshing] = React.useState(false)
      const [busyId, setBusyId] = React.useState('')
      const [historyBusy, setHistoryBusy] = React.useState('')
      const [error, setError] = React.useState('')
      const [message, setMessage] = React.useState('')
      // Rename dialog draft: { id, label, models: [{ id, name }] } | null.
      const [renaming, setRenaming] = React.useState(null)
      const [renameBusy, setRenameBusy] = React.useState(false)

      const refresh = React.useCallback(async () => {
        try {
          const state = await request('/state')
          const nextServers = state.servers.map(toDraft)
          setServers(nextServers)
          setTunnels(state.tunnels ?? {})
          setHealth(state.health ?? {})
          setHistory(state.history ?? [])
          setLog(state.log ?? [])
          setError('')
          return nextServers
        } catch (loadError) {
          setError(t('loadFailed', { message: loadError.message ?? String(loadError) }))
          return null
        } finally {
          setLoading(false)
        }
      }, [])

      React.useEffect(() => { refresh() }, [refresh])

      // Tunnel/health state is polled while the page is open; it is cheap (host memory).
      React.useEffect(() => {
        const timer = setInterval(() => {
          request('/state').then(state => {
            setTunnels(state.tunnels ?? {})
            setHealth(state.health ?? {})
            setHistory(state.history ?? [])
            setLog(state.log ?? [])
          }).catch(() => {})
        }, 5000)
        return () => clearInterval(timer)
      }, [])

      const notify = (kind, text) => {
        setError(kind === 'error' ? text : '')
        setMessage(kind === 'ok' ? text : '')
      }

      /** Report a save that worked but carries something worth reading. */
      const notifySaved = (outcome, text) => {
        const warnings = Array.isArray(outcome?.warnings) ? outcome.warnings : []
        if (warnings.length === 0) {
          notify('ok', text)
          return
        }
        setMessage(text)
        setError(t('savedWithWarnings', { count: warnings.length, detail: warnings.join('；') }))
      }

      const refreshProbe = async () => {
        setRefreshing(true)
        try {
          const outcome = await request('/probe', { method: 'POST', body: JSON.stringify({}) })
          setHealth(outcome.health ?? {})
        } catch { /* the 5s poll picks the state up */ }
        finally { setRefreshing(false) }
      }

      /** Connect one saved server: open its SSH tunnel (if any), then probe it. */
      const connectSaved = async (server) => {
        setBusyId(server.id)
        notify('', '')
        try {
          if (server.connection === 'ssh') {
            const tunnel = await request('/tunnel', {
              method: 'POST',
              body: JSON.stringify({ id: server.id, action: 'connect' }),
            })
            if (tunnel.ok === false) throw new Error(tunnel.error ?? 'tunnel failed')
            setTunnels(current => ({ ...current, [server.id]: tunnel.tunnel }))
          }
          await request('/probe', { method: 'POST', body: JSON.stringify({ id: server.id }) })
          notify('ok', t('connectOk', { label: server.label || server.id }))
        } catch (connectError) {
          notify('error', t('connectFailed', {
            label: server.label || server.id,
            message: connectError.message ?? String(connectError),
          }))
        } finally {
          setBusyId('')
          await refresh()
        }
      }

      const removeSaved = async (server) => {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function'
          && !window.confirm(t('confirmRemove', { label: server.label || server.id }))) return
        setBusyId(server.id)
        notify('', '')
        try {
          const outcome = await request('/servers', {
            method: 'POST',
            body: JSON.stringify({ servers: servers.filter(candidate => candidate.id !== server.id).map(toPayload) }),
          })
          notifySaved(outcome, t('removeOk', { label: server.label || server.id }))
          await refresh()
        } catch (removeError) {
          notify('error', t('saveFailed', { message: removeError.message ?? String(removeError) }))
        } finally {
          setBusyId('')
        }
      }

      /** Open the rename dialog for one saved server (display names only). */
      const openRename = (server) => {
        notify('', '')
        setRenaming({
          id: server.id,
          label: server.label || server.id,
          models: (server.models ?? []).map(model => ({
            id: model.id,
            name: model.name || model.id,
          })),
        })
      }

      /** Save the rename draft through POST /rename, then refresh local state. */
      const submitRename = async () => {
        const draft = renaming
        if (draft === null || renameBusy) return
        const label = String(draft.label ?? '').trim()
        if (label === '') { notify('error', t('renameEmpty')); return }
        const models = draft.models.map(model => ({
          id: model.id,
          name: String(model.name ?? '').trim(),
        }))
        if (models.some(model => model.name === '')) { notify('error', t('renameEmpty')); return }
        setRenameBusy(true)
        notify('', '')
        try {
          await request('/rename', {
            method: 'POST',
            body: JSON.stringify({ id: draft.id, label, models }),
          })
          setRenaming(null)
          await refresh()
          notify('ok', t('renameOk', { label }))
        } catch (renameError) {
          notify('error', t('renameFailed', { message: renameError.message ?? String(renameError) }))
        } finally {
          setRenameBusy(false)
        }
      }

      /** One-click reconnect of a recorded history entry. */
      const connectHistory = async (entry) => {
        setHistoryBusy(entry.key)
        notify('', '')
        try {
          const outcome = await request('/history/connect', {
            method: 'POST',
            body: JSON.stringify({ id: entry.key }),
          })
          const result = (outcome.results ?? [])[0]
          if (result && result.ok) notify('ok', t('historyConnectedMsg', { label: entry.label || entry.serverId || result.id }))
          else notify('error', t('historyFailedMsg', {
            label: entry.label || entry.serverId || entry.key,
            message: result?.error ?? 'unknown error',
          }))
        } catch (connectError) {
          notify('error', t('historyFailedMsg', {
            label: entry.label || entry.serverId || entry.key,
            message: connectError.message ?? String(connectError),
          }))
        } finally {
          setHistoryBusy('')
          await refresh()
        }
      }

      /** Reconnect every recorded history entry and summarise the outcome. */
      const connectAllHistory = async () => {
        setHistoryBusy('all')
        notify('', '')
        try {
          const outcome = await request('/history/connect', { method: 'POST', body: JSON.stringify({}) })
          const results = outcome.results ?? []
          const failed = results.filter(result => !result.ok)
          if (failed.length === 0) notify('ok', t('historyConnectedMsg', { label: t('historyTitle') }))
          else notify('error', t('historyFailedMsg', {
            label: t('historyTitle'),
            message: failed.map(result => (result.error ?? result.key)).join('; '),
          }))
        } catch (connectError) {
          notify('error', t('historyFailedMsg', {
            label: t('historyTitle'),
            message: connectError.message ?? String(connectError),
          }))
        } finally {
          setHistoryBusy('')
          await refresh()
        }
      }

      const tab = (id, label) => h('button', {
        key: id,
        style: { ...styles.tab, ...(page === id ? styles.tabActive : {}) },
        onClick: () => { setPage(id); notify('', '') },
      }, label)

      const historyBox = () => h('div', { style: styles.historyBox },
        h('div', { style: { ...styles.cardHead, marginBottom: 2 } },
          h('div', { style: styles.sectionTitle }, t('historyTitle')),
          h('span', { style: { flex: 1 } }),
          history.length > 0 ? h('button', {
            style: styles.button,
            disabled: historyBusy !== '' || loading,
            onClick: connectAllHistory,
          }, historyBusy === 'all' ? t('historyConnecting') : t('historyConnectAll')) : null),
        h('p', { style: { ...styles.hint, margin: '0 0 4px' } }, t('historySubtitle')),
        history.length === 0
          ? h('div', { style: styles.hint }, t('historyEmpty'))
          : history.slice(0, 8).map(entry => {
            const server = servers.find(candidate => candidate.id === entry.serverId)
            const connected = server ? health[server.id]?.state === 'online' : false
            return h('div', { key: entry.key, style: styles.historyRow },
              h('div', { style: { flex: 1, minWidth: 170 } },
                h('div', { style: styles.historyLabel }, entry.label || entry.serverId || entry.key),
                h('div', { style: styles.historyMeta },
                  historyIdentity(entry)
                  + ' · ' + t('historyLastOk', { time: new Date(entry.lastOkAt).toLocaleTimeString() })
                  + (Array.isArray(entry.models) && entry.models.length > 0
                    ? ' · ' + t('historyModels', { count: entry.models.length })
                    : ''))),
              h('span', {
                style: { ...styles.statusChip, color: connected ? COLORS.ok : COLORS.secondary },
              }, connected ? t('historyConnected') : (server ? t('historyNotConnected') : t('historyGone'))),
              h('button', {
                style: styles.button,
                disabled: historyBusy !== '',
                onClick: () => connectHistory(entry),
              }, historyBusy === entry.key ? t('historyConnecting') : t('historyConnect')))
          }))

      const statusPage = () => h('div', null,
        h('div', { style: styles.summaryBar },
          h('span', { style: styles.summaryText }, loading ? '…' : summaryText(servers, health)),
          h('span', { style: { flex: 1 } }),
          h('button', { style: styles.button, disabled: refreshing || loading, onClick: refreshProbe },
            refreshing ? t('refreshing') : t('refreshStatus'))),
        h('p', { style: { ...styles.hint, margin: '0 0 12px' } }, t('statusPageHint')),
        loading ? h('div', { style: styles.subtitle }, '…')
          : servers.length === 0 ? h('div', { style: styles.subtitle }, t('empty'))
            : servers.map(server => h(ServerStatusCard, {
              key: server.id,
              server,
              tunnel: tunnels[server.id],
              health,
              onSynced: refresh,
            })),
        h('div', { style: styles.sectionTitle }, t('logTitle')),
        log.length === 0
          ? h('div', { style: styles.hint }, t('logEmpty'))
          : h('div', { style: styles.log }, log.map((entry, index) => h('div', { key: index },
            new Date(entry.at).toLocaleTimeString() + '  ' + entry.text))))

      const existingPage = () => h('div', null,
        h('p', { style: { ...styles.hint, margin: '0 0 12px' } }, t('existingPageHint')),
        h('div', { style: styles.sectionTitle }, t('savedTitle')),
        servers.length === 0
          ? h('div', { style: styles.hint }, t('existingEmpty'))
          : servers.map(server => {
            const entry = healthOf(health, server.id)
            return h('div', { key: server.id, style: { marginBottom: 8 } },
              h('div', { style: styles.historyRow },
              h('div', { style: { flex: 1, minWidth: 170 } },
                h('div', { style: styles.historyLabel }, server.label || server.id),
                h('div', { style: styles.historyMeta },
                  serverIdentity(server) + ' · ' + t('providerLabel') + ' remote-' + server.id)),
              h(StatusChip, { meta: connectivityMeta(server, tunnels[server.id], entry) }),
              h(StatusChip, { meta: modelMeta(server, entry) }),
              h('button', {
                style: styles.primaryButton,
                disabled: busyId !== '',
                onClick: () => connectSaved(server),
              }, busyId === server.id ? t('connecting') : t('connect')),
              h('button', {
                style: styles.button,
                disabled: busyId !== '' || renameBusy,
                onClick: () => openRename(server),
              }, t('rename')),
              h('button', {
                style: styles.dangerButton,
                disabled: busyId !== '',
                onClick: () => removeSaved(server),
              }, t('removeServer'))),
              h(MismatchNotice, { server, entry, onSynced: refresh }))
          }),
        historyBox())

      /**
       * Rename dialog: one field for the server label and one per configured
       * model. IDs stay fixed (they route requests and selections); only the
       * display names travel to the host.
       */
      const renameDialog = () => {
        const draft = renaming
        if (draft === null) return null
        const patchLabel = value => setRenaming(current => (
          current === null ? current : { ...current, label: value }))
        const patchModelName = (modelId, value) => setRenaming(current => (
          current === null ? current : {
            ...current,
            models: current.models.map(model => (model.id === modelId ? { ...model, name: value } : model)),
          }))
        return h('div', {
          style: styles.dialogBackdrop,
          onClick: event => {
            if (event.target === event.currentTarget && !renameBusy) setRenaming(null)
          },
        },
          h('div', { style: styles.dialog, role: 'dialog', 'aria-label': t('renameServerTitle') },
            h('div', { style: styles.dialogHead },
              h('div', { style: styles.dialogTitle }, t('renameServerTitle')),
              h('span', { style: { flex: 1 } }),
              h('button', {
                style: styles.button,
                disabled: renameBusy,
                onClick: () => setRenaming(null),
              }, t('cancel'))),
            h('p', { style: { ...styles.hint, margin: '0 0 12px' } }, t('renameHint')),
            h(Field, { label: t('serverDisplayName'), hint: t('providerLabel') + ' remote-' + draft.id },
              h(TextInput, {
                value: draft.label,
                onChange: patchLabel,
                placeholder: draft.id,
                disabled: renameBusy,
              })),
            draft.models.map(model => h(Field, {
              key: model.id,
              label: t('modelDisplayName', { id: model.id }),
            },
              h(TextInput, {
                value: model.name,
                onChange: value => patchModelName(model.id, value),
                placeholder: model.id,
                disabled: renameBusy,
              }))),
            h('div', { style: styles.dialogActions },
              h('button', {
                style: styles.button,
                disabled: renameBusy,
                onClick: () => setRenaming(null),
              }, t('cancel')),
              h('button', {
                style: styles.primaryButton,
                disabled: renameBusy,
                onClick: submitRename,
              }, renameBusy ? t('saving') : t('saveRename'))))
        )
      }

      const newPage = () => h('div', null,
        h('p', { style: { ...styles.hint, margin: '0 0 12px' } }, t('newPageHint')),
        h(NewServerForm, {
          servers,
          onSaved: async () => {
            await refresh()
            notify('ok', t('saved'))
            setPage('existing')
          },
        }))

      return h('div', { style: styles.page },
        h('style', null, '@keyframes rpm-pulse { 0%, 100% { opacity: 1 } 50% { opacity: 0.3 } }'),
        h('div', { style: styles.header },
          h('h1', { style: styles.h1 }, t('title')),
          h('p', { style: styles.subtitle }, t('subtitle'))),
        h('div', { style: styles.tabs },
          tab('status', t('tabStatus')),
          tab('existing', t('tabExisting')),
          tab('new', t('tabNew'))),
        error !== '' ? h(Notice, { kind: 'error' }, error) : null,
        message !== '' ? h(Notice, { kind: 'ok' }, message) : null,
        page === 'status' ? statusPage() : page === 'existing' ? existingPage() : newPage(),
        renaming !== null ? renameDialog() : null,
        h('p', { style: { ...styles.hint, marginTop: 8 } }, t('footer')))
    }

    /**
     * Right-sidebar companion to the Settings page: the same live status data
     * (identity, connectivity, model callability) in a compact list, so users
     * see the remote fleet without opening Settings. Editing stays in Settings.
     */
    function RemoteServersTab(props) {
      const visible = !props || props.visible !== false
      const [servers, setServers] = React.useState([])
      const [tunnels, setTunnels] = React.useState({})
      const [health, setHealth] = React.useState({})
      const [loading, setLoading] = React.useState(true)
      const [refreshing, setRefreshing] = React.useState(false)
      const [connecting, setConnecting] = React.useState(false)

      const load = React.useCallback(async () => {
        try {
          const state = await request('/state')
          setServers(state.servers ?? [])
          setTunnels(state.tunnels ?? {})
          setHealth(state.health ?? {})
        } catch {
          // The 5s poll below retries; the tab keeps the last known state.
        } finally {
          setLoading(false)
        }
      }, [])

      React.useEffect(() => {
        if (visible) load()
      }, [visible, load])

      React.useEffect(() => {
        if (!visible) return undefined
        const timer = setInterval(() => { load() }, 5000)
        return () => clearInterval(timer)
      }, [visible, load])

      const refresh = async () => {
        setRefreshing(true)
        try {
          await request('/probe', { method: 'POST', body: JSON.stringify({}) })
        } catch { /* the poll picks the state up */ }
        finally {
          setRefreshing(false)
          load()
        }
      }

      const connectHistory = async () => {
        setConnecting(true)
        try {
          await request('/history/connect', { method: 'POST', body: JSON.stringify({}) })
        } catch { /* the poll picks the state up */ }
        finally {
          setConnecting(false)
          load()
        }
      }

      const renderItem = (server, index) => {
        const status = sidebarStatus(server, tunnels[server.id], healthOf(health, server.id))
        return h('div', { key: server.id + '-' + index, style: styles.sidebarItem },
          h('div', { style: { ...styles.cardHead, marginBottom: 2 } },
            h('span', {
              style: styles.cardTitle,
              title: serverIdentity(server) ? t('identityTitle') : undefined,
            }, (server.label || server.id) + ':' + (serverIdentity(server) ? ' ' + serverIdentity(server) : ''))),
          h('div', { style: styles.sideBadges },
            h('span', { style: styles.sideBadge, title: status.label },
              h('span', { style: { ...styles.sideDot, background: status.tone } }),
              h('span', { style: { color: status.tone } }, status.label)),
            h('span', { style: styles.sideBadge },
              h('span', { style: { ...styles.sideDot, background: status.countTone } }),
              h('span', { style: { color: status.countTone } }, t('sidebarModelCount', { n: status.models.length })))),
          status.models.length > 0
            ? h('div', { style: styles.sideModels },
              status.models.map(id => {
                const meta = modelMetaText(server, id)
                return h('span', {
                  key: id,
                  style: { ...styles.sideModelName, color: status.tone },
                  title: id,
                }, modelDisplayName(server, id),
                  meta !== '' ? h('span', { style: styles.sideModelMeta }, meta) : null)
              }))
            : h('div', { style: { ...styles.hint, marginTop: 6 } }, t('sidebarNoModels')))
      }

      return h('div', { style: styles.sidebarPage },
        h('div', { style: styles.sidebarHead },
          h('h2', { style: styles.sidebarTitle }, t('sidebarTitle')),
          h('span', { style: { flex: 1 } }),
          h('button', { style: styles.button, disabled: connecting, onClick: connectHistory },
            connecting ? t('historyConnecting') : t('sidebarConnect')),
          h('button', { style: styles.button, disabled: refreshing, onClick: refresh },
            refreshing ? t('refreshing') : t('sidebarRefresh'))),
        loading ? h('div', { style: styles.hint }, '…')
          : servers.length === 0 ? h('div', { style: styles.hint }, t('sidebarEmpty'))
            : servers.map(renderItem))
    }

    function Icon(props) {
      const size = props?.size ?? 16
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': true,
      },
        h('rect', { x: 1.5, y: 2.5, width: 13, height: 4, rx: 1.2, stroke: 'currentColor', strokeWidth: 1.2 }),
        h('rect', { x: 1.5, y: 9.5, width: 13, height: 4, rx: 1.2, stroke: 'currentColor', strokeWidth: 1.2 }),
        h('circle', { cx: 4, cy: 4.5, r: 0.9, fill: 'currentColor' }),
        h('circle', { cx: 4, cy: 11.5, r: 0.9, fill: 'currentColor' }))
    }

    /**
     * Register both slots once the slots service exists. `ctx.slots` is only
     * readable after the shell installs it; on a fresh boot the plugin fiber
     * may activate first, so defer through ctx.inject when needed.
     */
    /**
     * Register the read-only status tab in the right sidebar through the
     * optional dsh-better-sidebar service (`ctx.betterSidebar`). The service is
     * not a hard dependency: when the plugin is absent the Settings page keeps
     * working, so the lookup is a `ctx.get` + short poll instead of an inject.
     */
    function registerSidebar(ctx) {
      const effect = typeof ctx.effect === 'function' ? ctx.effect.bind(ctx) : (fn) => fn()
      let attempt = 0
      const tryRegister = () => {
        let service = null
        try {
          service = typeof ctx.get === 'function' ? ctx.get('betterSidebar') : null
        } catch {
          service = null
        }
        if (service && typeof service.registerTab === 'function') {
          try {
            effect(() => service.registerTab({
              id: 'dsh-remote-model:servers',
              title: () => t('sidebarTitle'),
              icon: (size) => h(Icon, { size }),
              order: 40,
              component: (props) => h(RemoteServersTab, { visible: props ? props.visible !== false : true }),
            }))
            reportClient('registered:sidebar.tab', null)
          } catch (error) {
            console.error('[dsh-remote-model] sidebar tab registration failed', error)
            reportClient('error:sidebar.tab', {
              message: error?.message ?? String(error),
              stack: String(error?.stack ?? '').slice(0, 600),
            })
          }
          return
        }
        attempt += 1
        reportClient('sidebar.wait', { attempt })
        if (attempt < 20) setTimeout(tryRegister, 1000)
      }
      try {
        tryRegister()
      } catch (error) {
        console.error('[dsh-remote-model] sidebar registration failed', error)
        reportClient('error:sidebar', { message: error?.message ?? String(error) })
      }
    }

    /* Model-picker colouring -------------------------------------------
       The composer tags every rendered model label with data-provider-id and
       data-model-id (documented styling hook), so availability can be painted
       with CSS instead of replacing the label slot. Replacing the slot would
       take over every provider's label — including the badge the catalog ships
       for its own models — because a slot contribution always beats the
       built-in fallback. Rules are rebuilt from GET /state every few seconds:
       green = endpoint online and serving the model, red = configured but not
       callable, no rule = not probed yet (keeps the default colour instead of
       flashing red while the first probe is in flight). */
    const MODEL_COLORS_STYLE_ID = 'dsh-remote-model-model-colors'
    const MODEL_COLORS_POLL_MS = 5000

    function modelColorRules(state) {
      const servers = Array.isArray(state?.servers) ? state.servers : []
      const health = state?.health ?? {}
      const rules = new Set()
      for (const server of servers) {
        if (!server || server.enabled === false || typeof server.id !== 'string' || server.id === '') continue
        const entry = health[server.id]
        const probe = entry?.state
        if (probe !== 'online' && probe !== 'offline') continue
        const served = Array.isArray(entry?.models) ? entry.models : []
        const provider = JSON.stringify('remote-' + server.id)
        for (const model of Array.isArray(server.models) ? server.models : []) {
          if (!model || typeof model.id !== 'string' || model.id === '') continue
          const available = probe === 'online' && (served.length === 0 || served.includes(model.id))
          const color = available ? COLORS.ok : COLORS.danger
          rules.add('[data-provider-id=' + provider + '][data-model-id=' + JSON.stringify(model.id) + '] { color: ' + color + '; }')
        }
      }
      return [...rules]
    }

    function installModelLabelColors(ctx) {
      if (typeof document === 'undefined' || !document.head) return false
      const effect = typeof ctx?.effect === 'function' ? ctx.effect.bind(ctx) : null
      let lastSignature = ''
      const run = () => {
        const style = document.getElementById(MODEL_COLORS_STYLE_ID) ?? document.createElement('style')
        style.id = MODEL_COLORS_STYLE_ID
        if (!style.isConnected) document.head.appendChild(style)
        let timer = null
        const paint = state => {
          const rules = modelColorRules(state)
          const css = rules.join('\n')
          if (css === lastSignature) return
          lastSignature = css
          style.textContent = css
          if (rules.length === 0) return
          let green = 0
          let red = 0
          for (const rule of rules) { if (rule.includes(COLORS.ok)) green += 1; else red += 1 }
          reportClient('label-colors', { models: rules.length, green, red })
        }
        const poll = () => { request('/state').then(paint).catch(() => {}) }
        poll()
        timer = setInterval(poll, MODEL_COLORS_POLL_MS)
        return () => { if (timer !== null) clearInterval(timer) }
      }
      try {
        if (effect) effect(run)
        else run()
        return true
      } catch (error) {
        console.error('[dsh-remote-model] label colours failed', error)
        reportClient('error:label-colors', { message: error?.message ?? String(error), stack: String(error?.stack ?? '').slice(0, 600) })
        return false
      }
    }

    function register(ctx) {
      installModelLabelColors(ctx)
      const slots = ctx.slots
      reportClient('apply', { hasSlots: !!slots, keys: Object.keys(slots ?? {}).slice(0, 8) })
      const definitions = [
        ['settings.section', SettingsSection],
        ['settings.section.icon', Icon],
      ]
      for (const [slot, component] of definitions) {
        try {
          slots.inject(slot, () => slots.register({
            name: slot,
            id: 'remote-model',
            order: 60,
            label: () => t('nav'),
          }, component))
          reportClient('registered:' + slot, null)
        } catch (error) {
          console.error('[dsh-remote-model] ' + slot + ' registration failed', error)
          reportClient('error:' + slot, { message: error?.message ?? String(error), stack: String(error?.stack ?? '').slice(0, 600) })
        }
      }
      registerSidebar(ctx)
    }

    function apply(ctx) {
      // Cordis throws on a direct read of a service this fiber did not inject
      // ("cannot get property \"slots\" without inject"), so obtain the slots
      // service through ctx.inject and register from the scoped context.
      const run = scoped => {
        try {
          register(scoped && scoped !== ctx ? scoped : ctx)
        } catch (error) {
          console.error('[dsh-remote-model] settings registration failed', error)
          reportClient('error:register', { message: error?.message ?? String(error), stack: String(error?.stack ?? '').slice(0, 600) })
        }
      }
      try {
        if (typeof ctx.inject === 'function') {
          ctx.inject(['slots'], run)
          return
        }
        run(ctx)
      } catch (error) {
        console.error('[dsh-remote-model] apply failed', error)
        reportClient('error:apply', { message: error?.message ?? String(error), stack: String(error?.stack ?? '').slice(0, 600) })
      }
    }

    return { apply, NS }
  },
})
