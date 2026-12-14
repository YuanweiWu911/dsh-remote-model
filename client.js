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

    // Resolved a-synchronously once dsh-better-sidebar injects. Shared between
    // registerSidebar's useService (which registers the sidebar GPU tab) and
    // the composer dock button, so a click can openTab the remote-monitoring
    // page that the tab hosts.
    let sidebarService = null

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
        subtitle: '在这里登记远程服务器与模型。每台服务器注册为一个独立 provider，可同时使用多台服务器、多个模型。SSH 模式用密码登录并自动建立加密转发，不需要免密配置。',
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
        mismatchHint: '「同步模型名」按远端 /v1/models 改写模型 ID（显示名称随模型 ID 自动更新），并用端点报告的 max_model_len 修正上下文长度。',
        modelAliased: '旧会话里残留的模型名会自动映射到唯一模型，但仍建议同步一次。',
        unsaved: '有未保存的修改',
        test: '测试连接',
        testing: '测试中…',
        loadFailed: '读取配置失败：{{message}}',
        saveFailed: '保存失败：{{message}}',
        empty: '还没有服务器。点击「新增服务器」开始。',
        idLabel: 'ID',
        idHint: '小写字母、数字、减号',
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
        passwordPlaceholder: '输入 SSH 密码',
        passwordHint: '随「保存并启用」自动加密存入本机，无需单独保存。',
        clearPassword: '清除密码',
        remotePortLabel: '远端模型端口',
        remotePortHint: '服务器 127.0.0.1 上的 vLLM 端口，例如 8001',
        baseUrlLabel: 'Base URL',
        baseUrlHint: 'Anthropic 兼容端点，例如 http://10.0.0.5:8001/v1',
        apiKeyLabel: 'API Key（可选）',
        modelsLabel: '模型',
        removeServer: '删除服务器',
        removeOk: '已删除服务器「{{label}}」',
        confirmRemove: '确认删除服务器「{{label}}」？',
        rename: '重命名',
        renameServerTitle: '重命名服务器',
        renameHint: '只改服务器显示名：内部 ID 与模型 ID 不变。模型显示名由插件自动生成（模型ID-服务器IP-模型端口），无需手动设置；保存后右侧栏与对话栏的模型选择器会同步刷新。',
        serverDisplayName: '服务器显示名称',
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
        statusLabel: '隧道状态',
        statusIdle: '未连接',
        statusConnecting: '连接中…',
        statusReady: '已连接',
        statusError: '连接失败',
        tunnelConnect: '连接隧道',
        tunnelClose: '断开隧道',
        testOk: '连接成功，{{count}} 个模型：{{models}}（{{ms}}ms）',
        testCheckedModel: '连接成功，「{{model}}」调用通过（{{ms}}ms）',
        testCheckedModelList: '连接成功，「{{model}}」调用通过（{{ms}}ms）；/v1/models 本次返回：{{models}}',
        testNoModels: '连接成功，但没有读到模型列表（{{ms}}ms）',
        testFailed: '失败：{{message}}',
        modelNameLabel: '模型名称（可选）',
        modelNameHint: '手填即锁定模型 ID：端点 /v1/models 轮换时不会被自动改名。留空则自动导入端点列出的全部模型。',
        modelNamePlaceholder: '例如 DeepSeek-V4-Flash-0731',
        modelNameLocked: '已锁定',
        modelNameLockedHint: '该模型 ID 为手动锁定，不按 /v1/models 自动改名',
        modelNameButton: '模型名称…',
        modelNameDialogTitle: '设置模型名称',
        modelNameDialogHint: '保存后这台服务器只保留该模型并锁定模型 ID；探测不会再按 /v1/models 改写它。',
        modelNameDialogEmpty: '模型名称不能为空',
        modelNameSave: '保存模型名称',
        modelNameSaved: '已锁定模型名称「{{model}}」',
        modelNameFailed: '保存模型名称失败：{{message}}',
        logTitle: '最近日志',
        logEmpty: '暂无日志',
        footer: '配置保存在 ~/.dsh-remote-model，密码 AES-256-GCM 加密；模型请到「设置 → 模型」里选择。',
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
        gpuNav: '远程监控',
        gpuTitle: '远程监控',
        gpuSubtitle: '{{routes}} 路模型（{{models}}）· GPU 利用率与运行状态',
        gpuSubtitleEmpty: 'GPU 利用率与运行状态',
        gpuIdle: '空闲',
        gpuBusy: '占用',
        gpuFault: '故障',
        gpuStale: '采样异常',
        gpuStandby: '待命',
        gpuNoSample: '无采样',
        gpuNotLoaded: '未加载',
        gpuVram: '显存',
        gpuUpdated: '更新于',
        gpuLoading: '正在采集数据…',
        gpuNoData: '暂无数据（主机尚未完成首次采集）',
        gpuPollError: '与主机通信失败，正在重试…',
        gpuNoGpu: '未映射到 GPU',
        gpuFooter: '每 5 秒通过 SSH 采集 nvidia-smi 与 llama.cpp /slots、/props；灰灯 = 本次采样失败（SSH 握手超时等），不代表 GPU 故障；待命 = 按需加载的模型尚未加载，收到请求后才会占用 GPU。',
        gpuHistory: '负载历史',
        gpuUtilChart: 'GPU 利用率',
        gpuHistoryEmpty: '历史数据积累中…（5 秒采样，最多保留 2 小时）',
        gpuHistoryNone: '没有勾选的条目：点击上方圆点勾选要显示的 GPU 曲线',
        gpuLegendToggle: '点击勾选/取消此曲线',
        probeTitle: '响应探测',
        probeRun: '探测一次',
        probeRunning: '探测中…',
        probeHint: '每 60 秒发一次 max_tokens=1 的真实请求（约 1 个输出 token/次），测量排队与首字节延迟；这不是 GPU/显存指标。',
        probeEmpty: '暂无探测数据：等下一轮自动采样，或点「探测一次」。',
        probeLastOk: '首字节 {{ttft}} · 总耗时 {{ms}}',
        probeLastBusy: '端点繁忙（HTTP {{status}}）',
        probeLastHttp: '失败（HTTP {{status}}）',
        probeLastError: '失败：{{message}}',
        probeFailedShort: '探测失败',
        probeLegend: '黄线首字节 · 蓝线总耗时 · 红点为失败',
        probeChart: '响应延迟',
      },
      en: {
        nav: 'Remote models',
        title: 'Remote model servers',
        subtitle: 'Register remote servers and their models. Each server becomes its own DSH provider; several servers and several models can be used at once. SSH mode logs in with a password and opens its own forward, so no passwordless setup is needed.',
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
        idHint: 'Lowercase letters, digits and dashes',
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
        passwordPlaceholder: 'Type the SSH password',
        passwordHint: 'Encrypted and stored locally by Save & enable; there is no separate save step.',
        clearPassword: 'Clear password',
        remotePortLabel: 'Remote model port',
        remotePortHint: 'vLLM port on the server loopback, e.g. 8001',
        baseUrlLabel: 'Base URL',
        baseUrlHint: 'Anthropic-compatible endpoint, e.g. http://10.0.0.5:8001/v1',
        apiKeyLabel: 'API key (optional)',
        modelsLabel: 'Models',
        removeServer: 'Delete server',
        removeOk: 'Removed {{label}}',
        confirmRemove: 'Delete server "{{label}}"?',
        rename: 'Rename',
        renameServerTitle: 'Rename server',
        renameHint: 'Server display name only: internal IDs and model IDs stay the same. Model display names are generated automatically (model-id-host-port) and are not editable here; the right sidebar and the chat model selector refresh after saving.',
        serverDisplayName: 'Server display name',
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
        statusLabel: 'Tunnel',
        statusIdle: 'Idle',
        statusConnecting: 'Connecting…',
        statusReady: 'Connected',
        statusError: 'Failed',
        tunnelConnect: 'Connect tunnel',
        tunnelClose: 'Close tunnel',
        testOk: 'Connected; {{count}} model(s): {{models}} ({{ms}}ms)',
        testCheckedModel: 'Connected; "{{model}}" answered ({{ms}}ms)',
        testCheckedModelList: 'Connected; "{{model}}" answered ({{ms}}ms); /v1/models returned: {{models}}',
        testNoModels: 'Connected, but the model list was empty ({{ms}}ms)',
        testFailed: 'Failed: {{message}}',
        modelNameLabel: 'Model name (optional)',
        modelNameHint: 'Pin the model id: probes never rewrite it when /v1/models rotates. Leave blank to import every model the endpoint lists.',
        modelNamePlaceholder: 'e.g. DeepSeek-V4-Flash-0731',
        modelNameLocked: 'pinned',
        modelNameLockedHint: 'This model id is pinned and never rewritten from /v1/models',
        modelNameButton: 'Model name…',
        modelNameDialogTitle: 'Set model name',
        modelNameDialogHint: 'Saving keeps only this model on the server and pins its id; probes will not rewrite it from /v1/models.',
        modelNameDialogEmpty: 'Model name must not be empty',
        modelNameSave: 'Save model name',
        modelNameSaved: 'Pinned model name "{{model}}"',
        modelNameFailed: 'Could not save model name: {{message}}',
        logTitle: 'Recent log',
        logEmpty: 'No log entries',
        footer: 'Configuration lives in ~/.dsh-remote-model; passwords are AES-256-GCM encrypted. Pick the model under Settings → Models.',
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
        gpuNav: 'Remote monitoring',
        gpuTitle: 'Remote monitoring',
        gpuSubtitle: '{{routes}} model routes ({{models}}) · GPU utilization and status',
        gpuSubtitleEmpty: 'GPU utilization and status',
        gpuIdle: 'idle',
        gpuBusy: 'busy',
        gpuFault: 'fault',
        gpuStale: 'no sample',
        gpuStandby: 'standby',
        gpuNoSample: 'no sample',
        gpuNotLoaded: 'not loaded',
        gpuVram: 'VRAM',
        gpuUpdated: 'updated',
        gpuLoading: 'collecting…',
        gpuNoData: 'no data yet (host has not finished its first poll)',
        gpuPollError: 'cannot reach the host, retrying…',
        gpuNoGpu: 'no GPU mapped',
        gpuFooter: 'Polls nvidia-smi and llama.cpp /slots + /props over SSH every 5 s. Grey = this sample failed (e.g. SSH handshake timeout), not a GPU fault. Standby = an on-demand model is not loaded yet and takes a GPU only when a request arrives.',
        gpuHistory: 'Load history',
        gpuUtilChart: 'GPU util',
        gpuHistoryEmpty: 'accumulating history… (5 s samples, up to 2 h kept)',
        gpuHistoryNone: 'no entries checked: click the dots above to show a GPU line',
        gpuLegendToggle: 'check or uncheck this line',
        probeTitle: 'Response probe',
        probeRun: 'Probe now',
        probeRunning: 'Probing…',
        probeHint: 'One real max_tokens=1 request per 60 s (≈1 output token each) measures queueing and first-byte latency; this is not a GPU/VRAM metric.',
        probeEmpty: 'No samples yet: wait for the next automatic probe, or click "Probe now".',
        probeLastOk: 'first byte {{ttft}} · total {{ms}}',
        probeLastBusy: 'endpoint busy (HTTP {{status}})',
        probeLastHttp: 'failed (HTTP {{status}})',
        probeLastError: 'failed: {{message}}',
        probeFailedShort: 'probe failed',
        probeLegend: 'amber = first byte · blue = total · red dot = failure',
        probeChart: 'Response latency',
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

    /** Uniform auto display name: 模型ID-服务器IP-远端模型端口 (never user-edited). */
    function modelDisplayName(server, id) {
      let host = ''
      let port = ''
      if (server.connection === 'ssh') {
        host = server.sshHost || ''
        port = String(server.remotePort ?? '')
      } else {
        const base = server.baseUrl || server.remoteBaseURL || ''
        try {
          const url = new URL(base)
          host = url.hostname
          port = url.port || (url.protocol === 'https:' ? '443' : '80')
        } catch (error) {
          host = base
        }
      }
      const head = host === '' ? id : id + '-' + host
      return port === '' ? head : head + '-' + port
    }

    /** Uniform server display name, derived like model names: 模型ID-服务器IP-端口. */
    function serverDisplayName(server) {
      const models = Array.isArray(server.models) ? server.models : []
      const modelId = models.map(model => model.id).find(id => typeof id === 'string' && id !== '') ?? ''
      if (modelId !== '') return modelDisplayName(server, modelId)
      return server.label || server.id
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
          const pinned = model.pinned === true
          const detected = remote.has(model.id)
          // A pinned id is never "missing": the endpoint may rotate or hide it,
          // which says nothing about the id being callable.
          const ok = pinned ? entry.state === 'online' : detected
          const title = pinned
            ? t('modelNameLockedHint')
            : detected ? model.id : t('modelMissing')
          return h('span', { key: model.id, style: styles.modelChip, title },
            h('span', { style: { ...styles.modelDot, background: ok ? COLORS.ok : COLORS.secondary } }),
            modelDisplayName(server, model.id),
            pinned
              ? '（' + t('modelNameLocked') + '）'
              : detected ? '' : '（' + t('modelMissing') + '）')
        }),
        extra.length > 0
          ? h('span', { style: { ...styles.modelChip, color: COLORS.secondary }, title: extra.join(', ') },
            t('extraRemoteModels') + '：' + extra.join(', '))
          : null)
    }

    function emptyModel() {
      // id only: contextWindow/maxTokens are auto-read from the endpoint and the
      // display name is derived (模型ID-服务器IP-端口), so neither is a form field.
      return { id: '' }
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

    /**
     * Configured model ids versus the ids the endpoint actually serves. One
     * hook, used by the status card and the saved-server row, so the verdict
     * and the fix (POST /models/sync) can never drift apart.
     */
    function useModelSync(server, entry, onSynced) {
      const [busy, setBusy] = React.useState(false)
      const [note, setNote] = React.useState('')
      const configured = (server.models ?? [])
        .filter(model => model.pinned !== true)
        .map(model => model.id)
        .filter(id => id !== '')
      const served = Array.isArray(entry?.models) ? entry.models : []
      const ready = entry?.state === 'online' && served.length > 0 && configured.length > 0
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
          h('h3', { style: styles.cardTitle }, serverDisplayName(server)),
          serverIdentity(server) !== ''
            ? h('span', {
                style: { ...styles.chip, fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace' },
                title: t('identityTitle'),
              }, serverIdentity(server))
            : null,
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

    /* --------------------------- direct endpoint response probes */

    // GET /response-history?window=<10m|30m|1h|2h> is polled every 30 s; POST
    // /response-probe { id } runs one probe on demand. Host cost: one
    // max_tokens=1 request per direct server per minute.
    const RESPONSE_POLL_MS = 30000
    const RESPONSE_HISTORY_WINDOWS = { '10m': 600000, '30m': 1800000, '1h': 3600000, '2h': 7200000 }
    const PROBE_FIRST_BYTE_COLOR = '#f59e0b'
    const PROBE_TOTAL_COLOR = '#3b82f6'

    const fmtLatency = (ms) => {
      if (ms === null || ms === undefined) return '—'
      return ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : Math.round(ms) + ' ms'
    }

    /**
     * Latency trend for one direct server. Amber = time to the first SSE frame
     * (queueing at the endpoint), blue = the whole one-token request. Failed
     * probes are red dots on the baseline so a 429/503 burst stays visible
     * even though it has no latency value. Unlike the GPU charts (fixed 0-100 %)
     * the y axis auto-scales to a coarse ceiling.
     */
    function ResponseTrendChart(props) {
      const W = 340
      const H = 120
      const PAD_L = 38
      const PAD_R = 8
      const PAD_T = 10
      const PAD_B = 22
      const plotW = W - PAD_L - PAD_R
      const plotH = H - PAD_T - PAD_B
      const points = props.points || []
      const windowMs = props.windowMs
      const now = props.now
      const t0 = now - windowMs
      const peak = points.reduce((max, p) => Math.max(max, p.ok === false ? 0 : Math.max(p.ttft ?? 0, p.ms ?? 0)), 0)
      const ceil = peak <= 200 ? 200
        : peak <= 500 ? 500
          : peak <= 1000 ? 1000
            : peak <= 2000 ? 2000
              : peak <= 5000 ? 5000
                : Math.ceil(peak / 1000) * 1000
      const x = (ts) => PAD_L + Math.min(1, Math.max(0, (ts - t0) / windowMs)) * plotW
      const y = (value) => PAD_T + (1 - Math.min(ceil, Math.max(0, value)) / ceil) * plotH
      const fmtHM = (ts) => {
        try { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) } catch { return '' }
      }
      const gridLabel = (value) => (value >= 1000
        ? (value / 1000).toFixed(value % 1000 === 0 ? 0 : 1) + 's'
        : Math.round(value) + 'ms')
      // A failed probe breaks the line instead of dropping it to zero: a 30 s
      // timeout must not look like a 30 s latency sample.
      const linePath = (field) => {
        let d = ''
        let pen = false
        for (const point of points) {
          const value = point.ok === false ? null : point[field]
          if (value === null || value === undefined) { pen = false; continue }
          d += (pen ? 'L' : 'M') + x(point.t).toFixed(1) + ' ' + y(value).toFixed(1)
          pen = true
        }
        return d
      }

      return h('svg', {
        viewBox: '0 0 ' + W + ' ' + H,
        style: { width: '100%', height: 'auto', display: 'block', marginTop: 6 },
        role: 'img',
        'aria-label': props.label || t('probeChart'),
      },
        [0, 0.5, 1].map((fraction) => h('g', { key: 'g' + fraction },
          h('line', {
            x1: PAD_L, y1: y(ceil * fraction), x2: W - PAD_R, y2: y(ceil * fraction),
            stroke: COLORS.border, strokeWidth: 1,
          }),
          h('text', {
            x: PAD_L - 4, y: y(ceil * fraction), textAnchor: 'end', dominantBaseline: 'central',
            fontSize: 9, fill: COLORS.secondary,
          }, gridLabel(ceil * fraction)))),
        h('text', { x: PAD_L, y: H - 6, fontSize: 9, fill: COLORS.secondary }, fmtHM(t0)),
        h('text', { x: W / 2, y: H - 6, textAnchor: 'middle', fontSize: 9, fill: COLORS.secondary }, fmtHM(t0 + windowMs / 2)),
        h('text', { x: W - PAD_R, y: H - 6, textAnchor: 'end', fontSize: 9, fill: COLORS.secondary }, fmtHM(now)),
        h('path', {
          d: linePath('ms'), fill: 'none', stroke: PROBE_TOTAL_COLOR,
          strokeWidth: 1.6, strokeLinejoin: 'round', strokeLinecap: 'round',
        }),
        h('path', {
          d: linePath('ttft'), fill: 'none', stroke: PROBE_FIRST_BYTE_COLOR,
          strokeWidth: 1.6, strokeLinejoin: 'round', strokeLinecap: 'round',
        }),
        points.map((point, index) => (point.ok === false
          ? h('circle', {
            key: 'fail' + index, cx: x(point.t), cy: PAD_T + plotH,
            r: 3, fill: COLORS.danger,
          })
          : null)))
    }

    /**
     * Load signal for one direct (HTTP) server: real one-token probes, because
     * /v1/models can answer from cache while the model queue is saturated.
     * SSH servers skip this — their load already comes from nvidia-smi.
     */
    function DirectResponseSection({ server, visible = true }) {
      const [windowKey, setWindowKey] = React.useState('30m')
      const [points, setPoints] = React.useState(null)
      const [now, setNow] = React.useState(Date.now())
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')

      const load = React.useCallback(() => fetch(API + '/response-history?window=' + windowKey)
        .then((response) => response.json().catch(() => null))
        .then((payload) => {
          if (!payload || payload.ok !== true || !Array.isArray(payload.series)) return
          const mine = payload.series.find((series) => series.id === server.id)
          setPoints(mine ? mine.points : [])
          setNow(Date.now())
        })
        .catch(() => {}), [windowKey, server.id])

      React.useEffect(() => {
        // The right sidebar keeps every tab mounted; polling a hidden tab would
        // keep hitting the direct endpoint for a page nobody is looking at.
        if (!visible) return undefined
        load()
        const timer = setInterval(load, RESPONSE_POLL_MS)
        return () => clearInterval(timer)
      }, [load, visible])

      const probeNow = async () => {
        setBusy(true)
        setError('')
        try {
          const outcome = await request('/response-probe', {
            method: 'POST',
            body: JSON.stringify({ id: server.id }),
          })
          if (outcome.ok === false) throw new Error(outcome.error ?? t('probeFailedShort'))
          await load()
        } catch (probeError) {
          setError(probeError.message ?? String(probeError))
        } finally {
          setBusy(false)
        }
      }

      const list = points ?? []
      const last = list.length > 0 ? list[list.length - 1] : null
      const lastTime = last ? new Date(last.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
      const lastDetail = last === null ? ''
        : last.ok
          ? t('probeLastOk', { ttft: fmtLatency(last.ttft), ms: fmtLatency(last.ms) })
          : (last.status === 429 || last.status === 503)
            ? t('probeLastBusy', { status: last.status })
            : last.status > 0
              ? t('probeLastHttp', { status: last.status })
              : t('probeLastError', { message: last.error ?? '' })

      return h('div', null,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { ...styles.sectionTitle, margin: 0 } }, t('probeTitle')),
          h('span', { style: styles.chip }, serverDisplayName(server)),
          h('button', { type: 'button', style: styles.button, disabled: busy, onClick: probeNow },
            busy ? t('probeRunning') : t('probeRun')),
          h('span', { style: { flex: 1 } }),
          Object.keys(RESPONSE_HISTORY_WINDOWS).map((key) => h('button', {
            key,
            type: 'button',
            'aria-label': t('probeTitle') + ' ' + key,
            onClick: () => setWindowKey(key),
            style: {
              ...styles.button,
              padding: '2px 8px',
              fontSize: 11,
              ...(windowKey === key ? { borderColor: COLORS.primary, color: COLORS.primary } : {}),
            },
          }, key))),
        h('div', { style: { ...styles.hint, marginTop: 2 } }, t('probeHint')),
        list.length === 0
          ? h('div', { style: { ...styles.hint, marginTop: 4 } }, t('probeEmpty'))
          : h('div', { style: { ...styles.hint, marginTop: 4 } },
            h('span', { style: { color: last.ok ? COLORS.secondary : COLORS.danger } },
              lastTime + ' · ' + lastDetail),
            h('span', { style: { marginLeft: 10 } }, t('probeLegend'))),
        error !== '' ? h('div', { style: { ...styles.hint, marginTop: 4, color: COLORS.danger } }, error) : null,
        list.length >= 2
          ? h(ResponseTrendChart, {
            points: list,
            now,
            windowMs: RESPONSE_HISTORY_WINDOWS[windowKey],
            label: t('probeChart'),
          })
          : null)
    }

    /**
     * "Add model" tab: edits exactly one brand-new server. Existing servers are
     * never touched here — saving appends the tested draft to the saved list.
     */
    function NewServerForm({ servers, onSaved }) {
      const [draft, setDraft] = React.useState(() => toDraft({ ...emptyServer(), hasPassword: false }))
      const [modelName, setModelName] = React.useState('')
      const [password, setPassword] = React.useState('')
      const [busy, setBusy] = React.useState('')
      const [result, setResult] = React.useState(null)
      const [error, setError] = React.useState('')

      const patch = (key, value) => setDraft(current => ({ ...current, [key]: value }))

      // A hand-typed model name becomes the server's single pinned model: the
      // endpoint's /v1/models list is then advisory, not authoritative.
      const draftPayload = () => {
        const payload = toPayload(draft)
        const name = modelName.trim()
        if (draft.connection !== 'direct' || name === '') return payload
        return { ...payload, models: [{ id: name, name, pinned: true }] }
      }

      const test = async () => {
        setBusy('test')
        setResult(null)
        setError('')
        try {
          const outcome = await request('/test', {
            method: 'POST',
            body: JSON.stringify({ server: draftPayload(), password: password === '' ? undefined : password }),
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
          let payload = draftPayload()
          if (payload.models.every(model => model.id.trim() === '')) {
            // The new-server form has no model fields at all: always ask the
            // endpoint for its real model list on save, so the user never has to
            // look up /v1/models by hand and every served model is imported.
            const probe = await request('/test', {
              method: 'POST',
              body: JSON.stringify({ server: payload, password: password === '' ? undefined : password }),
            })
            if (!probe?.ok || !Array.isArray(probe.models) || probe.models.length === 0) {
              throw new Error('读取端点模型列表失败：' + (probe?.error ?? '端点没有返回任何模型')
                + '。请先点「测试连接」确认连接信息。')
            }
            payload = { ...payload, models: probe.models.map(id => ({ ...emptyModel(), id })) }
          }
          const outcome = await request('/servers', {
            method: 'POST',
            body: JSON.stringify({ servers: [...servers.map(toPayload), payload] }),
          })
          if (draft.connection === 'ssh' && password !== '') {
            await request('/password', { method: 'POST', body: JSON.stringify({ id: draft.id, password }) })
          }
          setDraft(toDraft({ ...emptyServer(), hasPassword: false }))
          setModelName('')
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
          h('span', { style: { flex: 1 } })),
        h('p', { style: { ...styles.hint, margin: '0 0 10px' } }, t('newPageHint')),

        h('div', { style: styles.grid },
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
              h(Field, { label: t('passwordLabel'), hint: t('passwordHint') },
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
              h(TextInput, { value: draft.apiKey, placeholder: 'local', onChange: value => patch('apiKey', value) })),
            h(Field, { label: t('modelNameLabel'), hint: t('modelNameHint') },
              h(TextInput, { value: modelName, placeholder: t('modelNamePlaceholder'), onChange: setModelName }))),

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


        result !== null
          ? h('div', { style: { marginTop: 10 } },
            result.saved === true
              ? h('div', null,
                h(Notice, { kind: 'ok' }, t('savedServer')),
                (Array.isArray(result.warnings) ? result.warnings : []).map((warning, warningIndex) => (
                  h(Notice, { key: 'warn-' + warningIndex, kind: 'warn' }, warning))))
              : result.ok
                ? h(Notice, { kind: 'ok' },
                  result.checkedModel === true
                    ? (result.models && result.models.length > 0
                      ? t('testCheckedModelList', { model: result.model, models: result.models.join(', '), ms: result.latencyMs ?? 0 })
                      : t('testCheckedModel', { model: result.model, ms: result.latencyMs ?? 0 }))
                    : result.models && result.models.length > 0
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
     * Change one saved server's model id and pin it, so later probes cannot
     * rewrite it. Saving keeps exactly one model: this is "lock this name", not
     * a general model editor.
     */
    function ModelNameDialog({ servers, server, onClose, onSaved }) {
      const models = Array.isArray(server.models) ? server.models : []
      const current = models.find(model => model.pinned === true)?.id ?? models[0]?.id ?? ''
      const [name, setName] = React.useState(current)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')

      const save = async () => {
        const trimmed = name.trim()
        if (trimmed === '') { setError(t('modelNameDialogEmpty')); return }
        setBusy(true)
        setError('')
        try {
          const base = models.find(model => model.pinned === true) ?? models[0] ?? emptyModel()
          const next = servers.map(candidate => {
            if (candidate.id !== server.id) return toPayload(candidate)
            return toPayload({ ...candidate, models: [{ ...base, id: trimmed, name: trimmed, pinned: true }] })
          })
          const outcome = await request('/servers', {
            method: 'POST',
            body: JSON.stringify({ servers: next }),
          })
          await onSaved({
            text: t('modelNameSaved', { model: trimmed }),
            warnings: Array.isArray(outcome?.warnings) ? outcome.warnings : [],
          })
        } catch (saveError) {
          setError(t('modelNameFailed', { message: saveError.message ?? String(saveError) }))
        } finally {
          setBusy(false)
        }
      }

      return h('div', {
        style: styles.dialogBackdrop,
        onClick: event => { if (event.target === event.currentTarget) onClose() },
      },
        h('div', { style: styles.dialog },
          h('div', { style: styles.dialogHead },
            h('span', { style: styles.dialogTitle }, t('modelNameDialogTitle')),
            h('span', { style: { flex: 1 } }),
            h('button', { style: styles.button, onClick: onClose }, '×')),
          h('p', { style: { ...styles.hint, margin: '0 0 10px' } }, t('modelNameDialogHint')),
          h(Field, { label: t('modelNameLabel'), hint: t('modelNameLockedHint') },
            h(TextInput, { value: name, placeholder: t('modelNamePlaceholder'), onChange: setName })),
          error !== '' ? h('div', { style: { marginTop: 10 } }, h(Notice, { kind: 'error' }, error)) : null,
          h('div', { style: styles.dialogActions },
            h('button', { style: styles.button, disabled: busy, onClick: onClose }, t('cancel')),
            h('button', { style: styles.primaryButton, disabled: busy, onClick: save },
              busy ? t('saving') : t('modelNameSave')))))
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
      const [modelEditorId, setModelEditorId] = React.useState('')
      const [historyBusy, setHistoryBusy] = React.useState('')
      const [error, setError] = React.useState('')
      const [message, setMessage] = React.useState('')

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
          notify('ok', t('connectOk', { label: serverDisplayName(server) }))
        } catch (connectError) {
          notify('error', t('connectFailed', {
            label: serverDisplayName(server),
            message: connectError.message ?? String(connectError),
          }))
        } finally {
          setBusyId('')
          await refresh()
        }
      }

      const removeSaved = async (server) => {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function'
          && !window.confirm(t('confirmRemove', { label: serverDisplayName(server) }))) return
        setBusyId(server.id)
        notify('', '')
        try {
          const outcome = await request('/servers', {
            method: 'POST',
            body: JSON.stringify({ servers: servers.filter(candidate => candidate.id !== server.id).map(toPayload) }),
          })
          notifySaved(outcome, t('removeOk', { label: serverDisplayName(server) }))
          await refresh()
        } catch (removeError) {
          notify('error', t('saveFailed', { message: removeError.message ?? String(removeError) }))
        } finally {
          setBusyId('')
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
                h('div', { style: styles.historyLabel }, serverDisplayName(server)),
                h('div', { style: styles.historyMeta }, serverIdentity(server))),
              h(StatusChip, { meta: connectivityMeta(server, tunnels[server.id], entry) }),
              h(StatusChip, { meta: modelMeta(server, entry) }),
              h('button', {
                style: styles.button,
                disabled: busyId !== '',
                onClick: () => setModelEditorId(server.id),
              }, t('modelNameButton')),
              h('button', {
                style: styles.primaryButton,
                disabled: busyId !== '',
                onClick: () => connectSaved(server),
              }, busyId === server.id ? t('connecting') : t('connect')),
              h('button', {
                style: styles.dangerButton,
                disabled: busyId !== '',
                onClick: () => removeSaved(server),
              }, t('removeServer'))),
              h(MismatchNotice, { server, entry, onSynced: refresh }))
          }),
        historyBox())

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
        modelEditorId !== '' && servers.some(server => server.id === modelEditorId)
          ? h(ModelNameDialog, {
            servers,
            server: servers.find(server => server.id === modelEditorId),
            onClose: () => setModelEditorId(''),
            onSaved: async (outcome) => {
              setModelEditorId('')
              await refresh()
              notifySaved({ warnings: outcome.warnings }, outcome.text)
            },
          })
          : null,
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
            }, (serverDisplayName(server)) + ':' + (serverIdentity(server) ? ' ' + serverIdentity(server) : ''))),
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
    /* GPU load dashboard --------------------------------------------------
       Ported from the dsh-gpu-dashboard plugin (now retired). Live panel for
       the lab's two GPU servers (four RTX 4090s, one qwen38-gguf llama.cpp
       server each on 8001/8002): four donut charts (GPU compute utilization,
       VRAM in small text) and four indicator lights (idle = green, busy =
       yellow, fault = red, stale (sampling gap) = grey), plus two combined
       trend charts over up to 2 h (GPU utilization and VRAM), each drawing
       one line per GPU. Data
       comes from the host half: GET /gpu-state (5 s poll) and
       GET /gpu-history?window=<10m|30m|1h|2h> (30 s poll). */
    const GPU_POLL_MS = 5000
    const GPU_HISTORY_POLL_MS = 30000
    const GPU_HISTORY_WINDOWS = { '10m': 600000, '30m': 1800000, '1h': 3600000, '2h': 7200000 }

    const GPU_COLORS = {
      text: COLORS.text,
      secondary: COLORS.secondary,
      border: COLORS.border,
      layer: COLORS.layer,
      track: 'var(--dsw-alias-fill-l2, #e5e7eb)',
      idle: '#22c55e',
      busy: '#eab308',
      fault: '#ef4444',
      stale: '#94a3b8',
      standby: '#0ea5e9',
      vram: '#3b82f6',
      util: '#f97316',
    }

    // One colour per GPU line in the combined history charts. Picked along the
    // rainbow so consecutive lines stay visually distinct even when there are
    // more than a handful of models; the palette wraps silently past its length.
    const GPU_SERIES_COLORS = [
      '#e11d48', // rose
      '#f59e0b', // amber
      '#84cc16', // lime
      '#10b981', // emerald
      '#06b6d4', // cyan
      '#3b82f6', // blue
      '#8b5cf6', // violet
      '#ec4899', // pink
      '#f97316', // orange
      '#22c55e', // green
      '#0ea5e9', // sky
      '#a855f7', // purple
      '#ef4444', // red
      '#eab308', // yellow
      '#14b8a6', // teal
      '#6366f1', // indigo
    ]

    // The ✓ inside a checked legend dot is drawn on the series colour; white on
    // lime/amber would vanish, so pick the ink per swatch.
    function gpuCheckInk(hex) {
      const value = parseInt(hex.slice(1), 16)
      const r = (value >> 16) & 255
      const g = (value >> 8) & 255
      const b = value & 255
      return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#111827' : '#ffffff'
    }

    const GPU_STATE_META = {
      idle: { key: 'gpuIdle', color: GPU_COLORS.idle },
      busy: { key: 'gpuBusy', color: GPU_COLORS.busy },
      fault: { key: 'gpuFault', color: GPU_COLORS.fault },
      stale: { key: 'gpuStale', color: GPU_COLORS.stale },
      standby: { key: 'gpuStandby', color: GPU_COLORS.standby },
    }

    const gpuStyles = {
      // The tab cell is a bounded flex column whose ancestor clips overflow,
      // so the panel root must be the scroll container itself: fill the cell
      // (flex:1 + min-height:0) and scroll its content.
      wrap: {
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: '2px 0',
        flex: '1 1 auto',
        minHeight: 0,
        overflowY: 'auto',
        overscrollBehavior: 'contain',
        boxSizing: 'border-box',
      },
      head: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' },
      title: { fontSize: 14, fontWeight: 600, color: GPU_COLORS.text },
      subtitle: { fontSize: 12, color: GPU_COLORS.secondary },
      grid: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 },
      card: {
        border: '1px solid ' + GPU_COLORS.border,
        borderRadius: 10,
        background: GPU_COLORS.layer,
        padding: 10,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      },
      cardHead: { display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' },
      cardTitle: { fontSize: 13, fontWeight: 600, color: GPU_COLORS.text },
      cardSub: { fontSize: 11, color: GPU_COLORS.secondary },
      cardBody: { display: 'flex', alignItems: 'center', gap: 10 },
      donutCol: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, flex: '0 0 auto' },
      vramText: { fontSize: 11, color: GPU_COLORS.text, whiteSpace: 'nowrap' },
      utilText: { fontSize: 11, color: GPU_COLORS.secondary, whiteSpace: 'nowrap' },
      statusCol: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 },
      lightRow: { display: 'flex', alignItems: 'center', gap: 6 },
      statusText: { fontSize: 12, fontWeight: 600 },
      detailText: { fontSize: 11, color: GPU_COLORS.secondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      note: { fontSize: 12, color: GPU_COLORS.secondary },
      footer: { fontSize: 11, color: GPU_COLORS.secondary },
      updated: { fontSize: 11, color: GPU_COLORS.secondary },
      historyWrap: { display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 },
      historyHead: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
      historyTitle: { fontSize: 13, fontWeight: 600, color: GPU_COLORS.text },
      legend: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px 12px', fontSize: 11, color: GPU_COLORS.secondary },
      // Each legend entry is the chart's line switch: a round check button
      // (filled + ✓ when the line is drawn, hollow grey when hidden).
      legendItem: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        padding: '1px 2px',
        border: 'none',
        background: 'transparent',
        font: 'inherit',
        fontSize: 11,
        color: GPU_COLORS.secondary,
        cursor: 'pointer',
        borderRadius: 6,
        lineHeight: 1.4,
      },
      legendDot: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 14,
        height: 14,
        borderRadius: '50%',
        boxSizing: 'border-box',
        border: '2px solid ' + GPU_COLORS.stale,
        background: 'transparent',
        color: '#fff',
        fontSize: 9,
        fontWeight: 700,
        lineHeight: 1,
        flex: '0 0 auto',
      },
      windowBtn: {
        fontSize: 11,
        padding: '2px 8px',
        borderRadius: 6,
        border: '1px solid ' + GPU_COLORS.border,
        background: 'transparent',
        color: GPU_COLORS.secondary,
        cursor: 'pointer',
      },
      windowBtnActive: {
        border: '1px solid ' + GPU_COLORS.vram,
        color: GPU_COLORS.text,
        background: 'rgba(59, 130, 246, 0.12)',
      },
      chartCard: { border: '1px solid ' + GPU_COLORS.border, borderRadius: 10, background: GPU_COLORS.layer, padding: 8 },
      chartTitle: { fontSize: 12, fontWeight: 600, color: GPU_COLORS.text, marginBottom: 4 },
    }

    function GpuIcon(props) {
      const size = props?.size ?? 16
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': true,
      },
        h('rect', { x: 2.5, y: 2.5, width: 11, height: 11, rx: 2, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('rect', { x: 5.5, y: 5.5, width: 5, height: 5, rx: 1, stroke: 'currentColor', strokeWidth: 1.2 }),
        h('path', { d: 'M6 2.5V1 M8 2.5V1 M10 2.5V1 M6 15v-1.5 M8 15v-1.5 M10 15v-1.5 M2.5 6H1 M2.5 8H1 M2.5 10H1 M15 6h-1.5 M15 8h-1.5 M15 10h-1.5', stroke: 'currentColor', strokeWidth: 1.1, strokeLinecap: 'round' }))
    }

    /**
     * Composer dock button: a small icon button at the top-right of the
     * conversation bar that mirrors the right sidebar's GPU (remote-monitoring)
     * badge. Clicking opens the remote-monitoring page in the right sidebar via
     * dsh-better-sidebar's openTab. Inert until the sidebar service resolves.
     */
    function ComposerDockButton() {
      const open = () => {
        const service = sidebarService
        if (!service || typeof service.openTab !== 'function') return
        try {
          // The GPU tab registered by registerSidebar; openTab's id-safety-net
          // focuses the existing tab when it is already open.
          service.openTab({ type: 'dsh-remote-model:gpu', title: t('gpuNav') })
        } catch (error) {
          console.error('[dsh-remote-model] composer dock open failed', error)
          reportClient('error:composer.open', { message: error?.message ?? String(error) })
        }
      }
      return h('button', {
        type: 'button',
        'aria-label': t('gpuNav'),
        title: t('gpuNav'),
        onClick: open,
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 4,
          border: 'none',
          background: 'transparent',
          borderRadius: 6,
          color: 'currentColor',
          cursor: 'pointer',
          lineHeight: 0,
        },
      }, h(GpuIcon, { size: 16 }))
    }

    /** SVG donut: filled arc = pct of the ring. */
    function GpuDonut(props) {
      const size = 76
      const stroke = 9
      const r = (size - stroke) / 2
      const c = 2 * Math.PI * r
      const pct = Math.min(1, Math.max(0, props.pct ?? 0))
      const filled = c * pct
      return h('svg', { width: size, height: size, viewBox: '0 0 ' + size + ' ' + size, role: 'img' },
        h('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: props.track, strokeWidth: stroke }),
        h('circle', {
          cx: size / 2, cy: size / 2, r, fill: 'none',
          stroke: props.fill, strokeWidth: stroke,
          strokeDasharray: filled + ' ' + (c - filled),
          strokeLinecap: 'round',
          transform: 'rotate(-90 ' + size / 2 + ' ' + size / 2 + ')',
        }),
        h('text', {
          x: size / 2, y: size / 2, textAnchor: 'middle', dominantBaseline: 'central',
          fontSize: 15, fontWeight: 600, fill: props.text,
        }, Math.round(pct * 100) + '%'))
    }

    function GpuLight(props) {
      return h('span', {
        'aria-hidden': true,
        style: {
          display: 'inline-block',
          width: 12,
          height: 12,
          borderRadius: '50%',
          background: props.color,
          boxShadow: '0 0 8px 1px ' + props.color,
          flex: '0 0 auto',
        },
      })
    }

    function GpuModelCard(props) {
      const m = props.model
      const meta = GPU_STATE_META[m.state] ?? GPU_STATE_META.fault
      const gpu = m.gpu
      // Big ring = GPU compute utilization; small text = VRAM usage.
      const utilPct = gpu && Number.isFinite(gpu.utilPct) ? gpu.utilPct : null
      const vramPct = gpu && gpu.totalMiB > 0 ? Math.round((gpu.usedMiB / gpu.totalMiB) * 100) : null
      const title = props.label + (gpu ? ' · GPU' + gpu.index : '')
      return h('div', { style: gpuStyles.card },
        h('div', { style: gpuStyles.cardHead },
          h('span', { style: gpuStyles.cardTitle }, title),
          h('span', { style: gpuStyles.cardSub }, m.model + ' : ' + m.port)),
        h('div', { style: gpuStyles.cardBody },
          h('div', { style: gpuStyles.donutCol },
            utilPct !== null
              ? h(GpuDonut, { pct: utilPct / 100, track: GPU_COLORS.track, fill: meta.color, text: GPU_COLORS.text })
              : h('div', {
                  style: {
                    width: 76, height: 76, borderRadius: '50%',
                    border: '2px dashed ' + GPU_COLORS.border,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 10, color: GPU_COLORS.secondary, textAlign: 'center', padding: 6,
                  },
                }, t(m.state === 'stale' ? 'gpuNoSample' : m.state === 'standby' ? 'gpuNotLoaded' : 'gpuNoGpu')),
            h('div', { style: gpuStyles.vramText },
              gpu ? (gpu.usedMiB / 1024).toFixed(1) + ' / ' + (gpu.totalMiB / 1024).toFixed(1) + ' GB' : '—'),
            vramPct !== null ? h('div', { style: gpuStyles.utilText }, t('gpuVram') + ' ' + vramPct + '%') : null),
          h('div', { style: gpuStyles.statusCol },
            h('div', { style: gpuStyles.lightRow },
              h(GpuLight, { color: meta.color }),
              h('span', { style: { ...gpuStyles.statusText, color: meta.color } }, t(meta.key))),
            m.detail ? h('div', { style: gpuStyles.detailText }, m.detail) : null)))
    }

    /**
     * Multi-series SVG line chart over a time window. One line per GPU,
     * distinguished by colour; lines break where a value is missing
     * (sampling gaps / stale spans) instead of interpolating across them.
     */
    function GpuMultiTrendChart(props) {
      const W = 340
      const H = 150
      const PAD_L = 30
      const PAD_R = 8
      const PAD_T = 10
      const PAD_B = 22
      const plotW = W - PAD_L - PAD_R
      const plotH = H - PAD_T - PAD_B
      const series = props.series || []
      const field = props.field === 'v' ? 'v' : 'u'
      const now = props.now
      const windowMs = props.windowMs
      const t0 = now - windowMs
      const x = (t) => PAD_L + Math.min(1, Math.max(0, (t - t0) / windowMs)) * plotW
      const y = (pct) => PAD_T + (1 - Math.min(100, Math.max(0, pct)) / 100) * plotH

      const linePath = (points) => {
        let d = ''
        let pen = false
        for (const p of points) {
          const val = p[field]
          if (val === null || val === undefined) { pen = false; continue }
          d += (pen ? 'L' : 'M') + x(p.t).toFixed(1) + ' ' + y(val).toFixed(1)
          pen = true
        }
        return d
      }

      const fmtHM = (ts) => {
        try { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) } catch { return '' }
      }

      return h('svg', {
        viewBox: '0 0 ' + W + ' ' + H,
        style: { width: '100%', height: 'auto', display: 'block' },
        role: 'img',
        'aria-label': props.label || '',
      },
        [0, 50, 100].map((g) => h('g', { key: 'g' + g },
          h('line', { x1: PAD_L, y1: y(g), x2: W - PAD_R, y2: y(g), stroke: GPU_COLORS.border, strokeWidth: 1 }),
          h('text', { x: PAD_L - 4, y: y(g), textAnchor: 'end', dominantBaseline: 'central', fontSize: 9, fill: GPU_COLORS.secondary }, g + '%'))),
        h('text', { x: PAD_L, y: H - 6, fontSize: 9, fill: GPU_COLORS.secondary }, fmtHM(t0)),
        h('text', { x: W / 2, y: H - 6, textAnchor: 'middle', fontSize: 9, fill: GPU_COLORS.secondary }, fmtHM(t0 + windowMs / 2)),
        h('text', { x: W - PAD_R, y: H - 6, textAnchor: 'end', fontSize: 9, fill: GPU_COLORS.secondary }, fmtHM(now)),
        series.map((s) => h('path', {
          key: s.key,
          d: linePath(s.points),
          fill: 'none',
          stroke: s.color,
          strokeWidth: 1.6,
          strokeLinejoin: 'round',
          strokeLinecap: 'round',
        })))
    }

    /**
     * The history section: two combined charts (GPU util %, VRAM %), each
     * drawing one line per GPU, fed by
     * GET /gpu-history?window=<10m|30m|1h|2h> polled every 30 s (the
     * /gpu-state poll stays lean at 5 s).
     *
     * The legend doubles as the line picker: every route carries a round check
     * button, and only the checked routes are drawn. Idle GPUs all sit at 0 %,
     * so without this the last line of the stack hides the others.
     */
    function GpuHistoryPanel(props) {
      const [windowKey, setWindowKey] = React.useState('30m')
      const [data, setData] = React.useState(null)
      const [now, setNow] = React.useState(Date.now())
      // Keys the user unchecked. Storing the unchecked ones (instead of the
      // checked ones) keeps every route visible by default, and a route that
      // appears later shows up without touching the selection.
      const [unchecked, setUnchecked] = React.useState({})


      React.useEffect(() => {
        let alive = true
        const load = () => {
          fetch(API + '/gpu-history?window=' + windowKey)
            .then((r) => r.json().catch(() => null))
            .then((payload) => {
              if (!alive) return
              if (payload && payload.ok && Array.isArray(payload.series)) {
                // Normalize {host, port, gpu, points}[] into the
                // "host:port:gpu" map the charts expect.
                const map = {}
                // One series per GPU: the key carries the GPU index because a
                // multi-GPU service has one line per card.
                for (const s of payload.series) {
                  map[s.host + ':' + s.port + ':' + (s.gpu === null || s.gpu === undefined ? 'x' : s.gpu)] = s.points
                }
                setData(map)
                setNow(Date.now())
              }
            })
            .catch(() => {})
        }
        load()
        const timer = setInterval(load, GPU_HISTORY_POLL_MS)
        return () => { alive = false; clearInterval(timer) }
      }, [windowKey])

      const models = props.models || []
      const windowMs = GPU_HISTORY_WINDOWS[windowKey]
      // Assign colours by sorted host:port:gpu so a GPU keeps its colour even
      // if the snapshot order changes between polls.
      const ordered = models
        .map((m) => ({ ...m, key: m.serverHost + ':' + m.port + ':' + (m.gpuIndex === null || m.gpuIndex === undefined ? 'x' : m.gpuIndex) }))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      const series = ordered.map((m, i) => ({
        key: m.key,
        label: m.label + (m.gpuIndex !== null && m.gpuIndex !== undefined ? ' · GPU' + m.gpuIndex : ' : ' + m.port),
        color: GPU_SERIES_COLORS[i % GPU_SERIES_COLORS.length],
        points: (data && data[m.key]) || [],
      }))
      const usable = series.filter((s) => !unchecked[s.key] && s.points.length >= 2)
      const withData = series.filter((s) => s.points.length >= 2)

      const chartCard = (title, field) => h('div', { style: gpuStyles.chartCard },
        h('div', { style: gpuStyles.chartTitle }, title),
        h(GpuMultiTrendChart, { series: usable, field, now, windowMs, label: title }))

      return h('div', { style: gpuStyles.historyWrap },
        h('div', { style: gpuStyles.historyHead },
          h('span', { style: gpuStyles.historyTitle }, t('gpuHistory')),
          h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 4 } },
            Object.keys(GPU_HISTORY_WINDOWS).map((k) => h('button', {
              key: k,
              type: 'button',
              onClick: () => setWindowKey(k),
              style: { ...gpuStyles.windowBtn, ...(windowKey === k ? gpuStyles.windowBtnActive : {}) },
            }, k)))),
        h('div', { style: gpuStyles.legend },
          series.map((s) => {
            const isChecked = !unchecked[s.key]
            return h('button', {
              key: s.key,
              type: 'button',
              'aria-pressed': isChecked,
              'aria-label': t('gpuLegendToggle') + ' — ' + s.label,
              title: t('gpuLegendToggle'),
              onClick: () => setUnchecked((prev) => {
                const next = { ...prev }
                if (isChecked) next[s.key] = true
                else delete next[s.key]
                return next
              }),
              style: { ...gpuStyles.legendItem, opacity: isChecked ? 1 : 0.55 },
            },
              h('span', {
                'aria-hidden': true,
                style: {
                  ...gpuStyles.legendDot,
                  background: isChecked ? s.color : 'transparent',
                  borderColor: isChecked ? s.color : GPU_COLORS.stale,
                  color: gpuCheckInk(s.color),
                },
              }, isChecked ? '✓' : ''),
              s.label)
          })),
        withData.length === 0
          ? h('div', { style: { ...gpuStyles.note, padding: '8px 0' } }, t('gpuHistoryEmpty'))
          : usable.length === 0
            ? h('div', { style: { ...gpuStyles.note, padding: '8px 0' } }, t('gpuHistoryNone'))
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                chartCard(t('gpuUtilChart'), 'u')))
    }

    /**
     * Direct (HTTP) servers render their probe cards below the GPU history.
     * The GPU snapshot only covers SSH routes, so the direct list comes from
     * /state (id + display name) while each card polls its own history.
     */
    function DirectResponsePanel({ visible = true }) {
      const [servers, setServers] = React.useState([])

      React.useEffect(() => {
        if (!visible) return undefined
        let alive = true
        const load = () => fetch(API + '/state')
          .then((response) => response.json().catch(() => null))
          .then((payload) => {
            if (!alive || !payload || payload.ok !== true || !Array.isArray(payload.servers)) return
            setServers(payload.servers.filter((server) => server && server.connection === 'direct'))
          })
          .catch(() => {})
        load()
        const timer = setInterval(load, RESPONSE_POLL_MS)
        return () => { alive = false; clearInterval(timer) }
      }, [visible])

      if (servers.length === 0) return null
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        servers.map((server) => h('div', { key: server.id, style: gpuStyles.chartCard },
          h(DirectResponseSection, { server, visible }))))
    }

    function GpuDashboard(props) {
      const [snap, setSnap] = React.useState(null)
      const [error, setError] = React.useState(null)
      const visible = props ? props.visible !== false : true

      React.useEffect(() => {
        // The right sidebar keeps every registered tab mounted and flips
        // `visible`; polling while hidden would SSH into the GPU hosts every
        // 5s for a tab nobody is looking at.
        if (!visible) return undefined
        let alive = true
        const poll = () => {
          fetch(API + '/gpu-state', { headers: { 'content-type': 'application/json' } })
            .then((r) => r.json().catch(() => null))
            .then((payload) => {
              if (!alive) return
              if (payload && payload.ok && payload.snapshot) { setSnap(payload.snapshot); setError(null) }
              else setError('http')
            })
            .catch(() => { if (alive) setError('network') })
        }
        poll()
        const timer = setInterval(poll, GPU_POLL_MS)
        return () => { alive = false; clearInterval(timer) }
      }, [visible])

      const servers = snap && Array.isArray(snap.servers) ? snap.servers : []
      const cards = []
      const flatModels = []
      const routeKeys = new Set()
      const modelNames = new Set()
      for (const server of servers) {
        for (const model of Array.isArray(server.models) ? server.models : []) {
          // The label belongs to the port's own server, not to the host: one
          // host may run several logical servers (fail back to the host label
          // for snapshots produced before per-port labels existed).
          const gpuIndex = model.gpu && Number.isFinite(model.gpu.index) ? model.gpu.index : null
          const label = model.label || server.label
          // A multi-GPU service yields one entry per card, so the key must carry
          // the GPU index or the second card reuses the first one's slot.
          cards.push(h(GpuModelCard, {
            key: server.host + ':' + model.port + ':' + (gpuIndex === null ? 'x' : gpuIndex),
            model,
            label,
          }))
          routeKeys.add(server.host + ':' + model.port)
          if (model.model) modelNames.add(model.model)
          flatModels.push({
            serverHost: server.host,
            label,
            port: model.port,
            gpuIndex,
          })
        }
      }
      const subtitle = snap && routeKeys.size > 0
        ? t('gpuSubtitle', { routes: routeKeys.size, models: [...modelNames].join(' / ') })
        : t('gpuSubtitleEmpty')

      return h('div', { style: gpuStyles.wrap },
        h('div', { style: gpuStyles.head },
          h('span', { style: gpuStyles.title }, t('gpuTitle')),
          h('span', { style: gpuStyles.subtitle }, subtitle)),
        error && !snap
          ? h('div', { style: gpuStyles.note }, error === 'network' ? t('gpuPollError') : t('gpuNoData'))
          : null,
        cards.length > 0
          ? h('div', { style: gpuStyles.grid }, cards)
          : null,
        flatModels.length > 0
          ? h(GpuHistoryPanel, { models: flatModels })
          : null,
        snap && snap.ts
          ? h('div', { style: gpuStyles.updated },
              t('gpuUpdated') + ' ' + (function () { try { return new Date(snap.ts).toLocaleTimeString() } catch { return '' } })())
          : null,
        h(DirectResponsePanel, { visible }),
        h('div', { style: gpuStyles.footer }, t('gpuFooter')))
    }

    /**
     * Register the read-only status tab in the right sidebar through the
     * optional dsh-better-sidebar service (`ctx.betterSidebar`). The service is
     * not a hard dependency: when the plugin is absent the Settings page keeps
     * working, so the lookup is a `ctx.get` + short poll instead of an inject.
     */
    function registerSidebar(ctx) {
      const effect = typeof ctx.effect === 'function' ? ctx.effect.bind(ctx) : (fn) => fn()
      const timers = []
      const stopTimers = () => {
        while (timers.length > 0) clearTimeout(timers.pop())
      }
      let done = false
      const useService = (service, via) => {
        if (done) return
        if (!service || typeof service.registerTab !== 'function') {
          reportClient('error:sidebar.gpu-tab', { via, message: 'betterSidebar service is not usable', hasService: !!service })
          return
        }
        done = true
        sidebarService = service
        stopTimers()
        try {
          // The only sidebar tab: the remote monitoring dashboard (GPU load,
          // ported from dsh-gpu-dashboard). The former "remote model" status
          // tab was removed in 0.3.0; server management stays in Settings.
          effect(() => service.registerTab({
            id: 'dsh-remote-model:gpu',
            title: () => t('gpuNav'),
            icon: (size) => h(GpuIcon, { size }),
            order: 45,
            component: (props) => h(GpuDashboard, { visible: props ? props.visible !== false : true }),
          }))
          reportClient('registered:sidebar.gpu-tab', { via })
        } catch (error) {
          console.error('[dsh-remote-model] sidebar GPU tab registration failed', error)
          reportClient('error:sidebar.gpu-tab', {
            via,
            message: error?.message ?? String(error),
            stack: String(error?.stack ?? '').slice(0, 600),
          })
        }
      }
      // `betterSidebar` is provided by the separate dsh-better-sidebar client
      // plugin. It must be INJECTED: Cordis throws on a direct read of a
      // service the fiber did not inject (the same reason `slots` is obtained
      // through ctx.inject below). The old `ctx.get('betterSidebar')` poll
      // could therefore never see it — the GPU tab silently stopped appearing
      // after 0.3.0 while dsh-better-sidebar itself stayed active. inject() is
      // optional: when that plugin is absent the callback simply never fires,
      // and Settings keeps working.
      if (typeof ctx.inject === 'function') {
        try {
          ctx.inject(['betterSidebar'], (scoped) => {
            let service = null
            try {
              service = scoped && scoped.betterSidebar ? scoped.betterSidebar : null
            } catch {
              service = null
            }
            if (!service && scoped && typeof scoped.get === 'function') {
              try {
                service = scoped.get('betterSidebar')
              } catch {
                service = null
              }
            }
            useService(service, 'inject')
          })
          // One late probe makes a genuinely-absent service visible in the
          // host log instead of staying silent forever.
          if (!done) {
            timers.push(setTimeout(() => {
              if (!done) reportClient('sidebar.wait', { via: 'inject', note: 'betterSidebar not provided within 5s' })
            }, 5000))
          }
        } catch (error) {
          reportClient('error:sidebar.inject', { message: error?.message ?? String(error) })
        }
      } else {
        // Runtime without ctx.inject: best-effort direct lookup + short poll.
        let attempt = 0
        const poll = () => {
          let service = null
          try {
            const root = ctx && typeof ctx === 'object' ? (ctx.root ?? ctx) : null
            service = root && typeof root.get === 'function' ? root.get('betterSidebar') : null
          } catch {
            service = null
          }
          if (service && typeof service.registerTab === 'function') {
            useService(service, 'get')
            return
          }
          attempt += 1
          if (attempt <= 5 || attempt % 30 === 0) reportClient('sidebar.wait', { attempt })
          if (attempt < 30 && !done) timers.push(setTimeout(poll, 1000))
        }
        poll()
      }
      // Stop retrying / probing when the plugin fiber is disposed.
      try {
        effect(() => stopTimers)
      } catch {
        /* effect unavailable: the timers are harmless */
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
        ['conversation.composer.dock', ComposerDockButton],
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
