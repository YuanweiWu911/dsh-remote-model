# dsh-remote-model

在 DSH 设置页里管理远程 vLLM（Anthropic Messages 兼容接口）模型服务器：填 IP、用户名、密码就能用，
不需要事先配置 SSH 免密；也支持直连 HTTP 端点。一个插件可同时挂多台服务器、每台服务器多个模型，
每台服务器都以独立 provider（`remote-<服务器ID>`）出现在 DSH 的模型选择器里。

> 与 `dsh-plugin-qwen38` 的区别：qwen38 假定本机已经能免密 ssh 到 124，且只服务一台固定服务器；
> 本插件把「连接方式」变成设置页里的数据，密码在插件内加密保存，通过 `ssh2` 在进程内建隧道，
> 因此可以多用户、多服务器、多模型并存，也不依赖 Windows 的 ssh 客户端。

## 功能

- 服务器增删改查：名称、SSH 主机/端口/用户名/密码、远端模型端口、直连 Base URL、API Key、
  thinking 模式与档位（low/medium/high/extra，插件自动换算 `budget_tokens`）、temperature、
  模型列表（id；显示名由插件自动生成为 `模型ID-服务器IP-远端模型端口`，0.1.0+32
  起不可手填；上下文窗口与最大输出由插件自动读取远端 `/v1/models` 的 `max_model_len`
  （llama.cpp 端点则是 `meta.n_ctx`）维护，0.1.0+23 起新建模型无需手填，0.1.0+25 起新增模型页
  不再显示这两个字段；0.1.0+28 起新增模型页只留一个模型 ID 输入框，0.1.0+31 起该输入框可留空
  ——保存时自动读取端点模型列表并全部接入；0.1.0+33 起该输入框也去掉，保存时始终自动接入端点全部模型）；服务器显示名与模型显示名统一由插件自动生成 `模型ID-服务器IP-远端模型端口`，0.1.0+34 起新增页不再有「显示名称」输入框，「已有模型」页的重命名按钮也已移除（`POST /rename` 仅保留给旧脚本）。
- 图片识别（0.4.1）：用户消息里的图片由插件从 DSH 附件服务读取字节
  （`attachments.readImageRequest`），按 Anthropic 线格式
  `{type:'image',source:{type:'base64',data,media_type}}` 发给远端；远端跑多模态模型
  （如 qwen38-gguf / llama.cpp 的 Anthropic 兼容端点）即可识图。0.4.0 曾误以为 DSH 会直接
  提供 `block.source`，实际图片块只有 `attachment` 引用，因此 0.4.0 的透传从未生效。
  附件被压缩历史丢弃或读取失败时回退为 `[image not sent: …]` 占位文本；插件不做压缩/缩放，
  大图请在发送前自行控制尺寸。远端模型若是纯文本模型，端点会直接报错而不是静默忽略图片。
- 两种连接方式
  - `ssh`（默认）：用密码登录远程服务器，`forwardOut` 到 `127.0.0.1:<远端端口>`（vLLM 默认 8001），
    本机监听 `127.0.0.1:0` 随机端口，模型请求走 `http://127.0.0.1:<端口>/v1`。断线后每 4 秒自动重连。
  - `direct`：直接请求 `Base URL`（例如 `http://192.168.1.124:8001/v1`），适合已经暴露 HTTP 端口的服务器。
- 「测试连接」会真的读一次 `/v1/models`，把远端可用模型列出来，并显示耗时。
- HTTP 直连响应探测（0.4.5；0.4.6 移入侧栏「远程监控」）：`direct` 服务器没有 SSH，拿不到 GPU/显存，
  于是每 60 秒发一次真实的 `max_tokens: 1` 流式请求，用两个用户能感知的延迟当负载代理——**首字节**
  （端点准入/排队）与**总耗时**（准入 + prefill + 1 token）。429/503 记为「端点繁忙」，超时记为失败；
  侧栏「远程监控」页在「负载历史」的 GPU 利用率曲线下方为每台 `direct` 服务器画一张响应探测卡片：首字节/总耗时
  趋势（10m/30m/1h/2h 窗口）+「探测一次」按钮。成本约每分钟 1 个输出 token；
  `responseProbeIntervalMs: 0` 可关掉后台采样。`/v1/models` 的耗时不算负载信号（列表接口太廉价，
  网关也可能缓存）。
- 状态显示（0.1.0+9）：三个关键状态在面板上一眼可见
  - **连接标识**：卡片标题旁等宽 chip，SSH 显示 `用户名@远程IP`（如 `user@192.168.1.124`），
    direct 显示端点 host（如 `192.168.1.124:8001`）。
  - **服务器连通性**：SSH 显示隧道状态（已通/连接中/断开+错误/未建立），direct 显示
    端点可达性（可达/不可达+错误/待检查）。
  - **模型可调用性**：`模型可调用 · N 个模型可用` / `模型不可调用`+具体错误 / 检查中。
    两层独立显示——隧道通但 vLLM 挂了会同时看到「隧道已通」+「模型不可调用」，
    问题定位到具体层。
  - 另有最近检查时间、模型绿点/灰点（远端检测到/未检测到）、远端多余模型提示、
    页面顶部「X/Y 台在线 · N 个模型可调用」汇总条和「刷新状态」按钮。
  - 宿主每 20 秒后台探测一次（`GET /v1/models`，12 秒超时），页面每 5 秒轮询自动刷新。
- 侧栏「远程模型」状态页签（0.1.0+13）：**0.3.0 起移除**——侧栏只保留「远程监控」页签，
  服务器管理入口在设置页。未安装 `dsh-better-sidebar` 时插件其余功能不受影响。
- 「远程监控」页签（0.3.0，移植自已停用的 dsh-gpu-dashboard 插件，原名「GPU 负载监控」）：
  侧栏唯一页签，实时展示所有已启用 SSH 服务器的远端 llama.cpp 负载（最初为实验室两台
  GPU 服务器 192.168.1.124 / .125、各 2 路 qwen38-gguf、端口 8001/8002、共 4 张 RTX 4090）：
  每个模型一个饼状圆环图（大圆环 = GPU 算力利用率，小字 = 显存 GB + 百分比）+ 一个状态
  指示灯（空闲 = 绿 / 占用 = 黄 / 故障 = 红），加上一张合并负载历史折线图（GPU 利用率 %，
  每个模型一条曲线、沿彩虹分配的 16 色区分、图例标注「主机 · GPU序号」），窗口 10m/30m/1h/2h，
  5 秒采样、最多保留 2 小时）。宿主每 5 秒对每台服务器开一条 SSH 连接（ssh2 密码登录）执行
  单条复合命令，一次采集 nvidia-smi GPU 表、compute-apps、llama-server 进程（--port 参数）
  与各端点 /slots，端口 → PID → GPU UUID → 显卡自动映射。新增 API：`GET /gpu-state`、
  `GET /gpu-history?window=<10m|30m|1h|2h>`、`POST /gpu-refresh`。0.3.2 起 SSH 连接按主机复用（keepalive），并新增灰灯「采样异常」：它表示本次 SSH 采样失败（如握手超时），不代表 GPU 硬件故障，不再误报红灯。0.4.3 前的未发布版起服务器清单不再硬编码，而是从 servers.json 的 `ssh` 连接服务器动态派生：按 SSH 主机聚合其远端端口，SSH 改用每台服务器自己的 sshUser/sshPort 及保存的密码——新增任意远端模型（如 124:8004 的 qwen4-gguf）重启后即自动监控；`direct` 连接与禁用服务器不纳入监控。0.4.3 起显示名归属**端口**而非主机（同一台 124 上 qwen38:8001 与 qwen4:8004 各有各的名字，不再互相串），且一个服务跨多张卡时**每张卡各一张卡片、各一条曲线**（历史 key 带 GPU 序号），副标题按当前快照显示「N 路模型（模型名）」。部署这些改动需重启 DSH 生效；前端刷新页面即可。0.4.6 起「响应探测」也从设置页移到本页：在「负载历史」的 GPU 利用率曲线下方，每台 `direct` 服务器一张卡片（首字节/总耗时趋势、10m/30m/1h/2h 窗口、「探测一次」），页签隐藏时不轮询；同一版本移除了「显存占用」历史折线图（0.4.6 用户要求），显存仍显示在每张模型卡片的圆环里。
- 「远程监控」快捷按钮（0.4.3）：对话栏（composer）顶部右上新增一个与右侧边栏「远程监控」
  徽标同款的 GPU 图标按钮（`conversation.composer.dock` 槽位），点击即调用 dsh-better-sidebar
  打开/聚焦右侧边栏的「远程监控」页，省去手动展开侧栏再切页签。未安装 dsh-better-sidebar 时按钮不可用。
- 模型选择器颜色（0.1.0+22）：对话框输入框的模型选择栏里，远程模型按可用性着色——绿色=
  已激活且远端正在服务，红色=配置存在但当前调不通（vLLM 未启动、隧道断开、远端没有该模型 id
  等）。颜色直接取自状态页的同一份探测结果，每 5 秒刷新；首次探测完成前保持默认颜色，不会先
  红一下。实现只用官方文档的 `data-provider-id` / `data-model-id` 样式钩子，不替换模型标签插槽，
  所以内置模型的 badge、其他 provider 的显示都不受影响。颜色可在浏览器里用
  `--dsw-alias-label-success` / `--dsw-alias-label-danger` 覆盖。
- 设置页三页签（0.1.0+12）：「状态」只读展示（概览条、每台服务器的标识/连通性/模型可调用性/日志，无任何设置项）；
  「已有模型」列出已保存服务器（每行「连接」按钮：SSH 先建隧道再探测，直连直接探测）与「历史连接」区块
  （单条「自动连接」/「全部自动连接」）；「新增模型」只编辑一台新服务器，测试通过后「保存并启用」。
- 历史连接（0.1.0+11）：每次「测试连接」或后台探测真正到达模型端点后，插件自动记录一条历史
  （显示名、连接标识、模型列表、最近成功时间；**不含密码/API Key**，最多 50 条，存
  `~/.dsh-remote-model/history.json`）。「已有模型」页的「历史连接」区块列出这些记录，点「自动连接」
  即可重新建立隧道并探测；「全部自动连接」一键恢复；右侧栏页签头部也有「自动连接」按钮。
  服务器被删除的记录会标记「服务器已删除」，需要重新添加并填写密码。
- 「状态」页同时显示最近 40 条插件日志。
- 保存后立即生效：适配器是每台服务器一个，内部实时读配置，不需要重启 DSH。
- 显示名自动生成（0.1.0+34，取代 0.1.0+20 的重命名）：服务器与模型显示名统一为
  `模型ID-服务器IP-远端模型端口`（SSH 用 SSH 主机 + 远端模型端口，direct 用 Base URL 主机 + 端口），
  新增页没有「显示名称」输入框、「已有模型」页没有重命名按钮；provider ID 与模型 ID 不变。
  旧客户端调用 `POST /rename` 仅改写存储的 `label`，展示仍以派生名为准。
- 模型名一致性（0.1.0+21）：插件里的「名称」有多处副本（远端 `/v1/models` 的 id、配置里的
  `models[].id` 与显示名、provider 分组名、右侧栏与选择器里的展示名），任何一处错位都只在
  真正调用时才暴露。现在：
  - 保存时校验：空模型 id 直接 400，不再生成 `model-1` 占位符；重名服务器、id 不在远端
    列表等以橙色提醒返回；
  - 探测时自动对齐：远端只服务一个模型且配置里恰好一个对不上时，自动把配置 id 改成远端
    真名（显示名与 limits 保留），日志留痕；
  - 状态页橙色横幅「模型 ID 与远端不一致：配置 X，远端实际提供 Y」+「同步模型名」一键
    按远端列表改写 id，并用端点报告的上下文长度字段（`max_model_len`，llama.cpp 为
    `meta.n_ctx`）修正上下文长度；
  - 请求容错与报错：只配一个模型时旧 id 自动映射（日志记 `model alias`）；404 明确提示
    「模型名不匹配：请求的「X」不存在，远端实际提供：…」而不是笼统的连接失败。
  - 删除 / 停用服务器会同时撤销它注册的 provider（模型选择器里立刻消失，而不是留下一个
    选中就报「已被删除」的死条目），并忘记它的加密密码。

## 安装

包名 `dsh-remote-model`（npm 公开包，MIT 许可）。三种装法任选：

- **插件市场**：设置 → 插件市场 → 发现，搜「dsh-remote-model」或「远程模型」→ 安装 → 重启一次 DSH。
  市场列表收录需要 PR 合并（通常一天内生效）；收录生效前用下面两种方式。
- **直接装 npm 包**：在 DSH 的「插件管理」里按包名安装 `dsh-remote-model`，或者等价地
  `cd ~/.dsh/profiles/desktop && pnpm add dsh-remote-model`。
- **自己配索引源**（装好官方 `@deepseek-ai/dsh-experimental-plugin-market-bundle` 之后，
  `cordis.patch.yml` 里 `plugin-market` 的 `indexes` 加一行）：
  `https://cdn.jsdelivr.net/npm/dsh-remote-model@latest/index.json`。

装完都要 **重启一次 DSH**。

> **首次安装会多一步授权。** 插件依赖 `ssh2`（可选原生加速 `cpu-features`），pnpm 11 默认拦下
> 依赖的安装脚本，安装会以 `ERR_PNPM_IGNORED_BUILDS` 结束，插件页同时给出「允许这些脚本并重试」。
> 点它放行 `ssh2` 与 `cpu-features` 即可（等价于在 profile 的 `pnpm-workspace.yaml` 里写
> `allowBuilds: { ssh2: true, cpu-features: true }`）。`ssh2` 的安装脚本只探测可选的 CPU 加速
> 绑定，即使不放行也能用纯 JS 回退，但安装命令本身需要这一步授权才算成功。

### 本地开发安装

插件已以 bundle 形式装进当前 profile（`~/.dsh/profiles/desktop`，`node_modules/dsh-remote-model`
是指向本目录的软链接，所以改完代码重启即生效，不用重装）。在新机器上安装时，用 DSH 的
「插件管理」安装本目录（它会跑 `pnpm add <本目录>` 并把 bundle 行写进 profile），或者等价地：

```bash
cd ~/.dsh/profiles/desktop && pnpm add "link:D:/path/to/dsh-remote-model"
```

安装后 **重启一次 DSH**：运行中的进程不会重新导入已加载的 ESM 模块，设置页/路由代码的改动
只有重启后才会生效（安装当下会立刻挂载，但用的是安装那一刻的代码）。

依赖只有 `ssh2`（纯 JS 回退，不需要编译）。装依赖：`npm install --omit=optional`。

## 使用

1. 打开 设置 → 「远程模型」（侧边栏最下面一组，图标是两条横杠）。页面分三个页签：
   **状态**（只读）、**已有模型**、**新增模型**。
2. 「新增模型」页签，填：
   - **显示名称**：无需填写，保存时按「模型ID-服务器IP-远端模型端口」自动生成；`provider` 会自动生成为 `remote-<随机 ID>`。
   - **连接方式**：`ssh` 或 `direct`。
   - ssh：主机（IP）、端口（22）、用户名、密码；远端模型端口（vLLM 一般 8001）。
   - direct：Base URL，例如 `http://192.168.1.124:8001/v1`。
   - 模型：一般无需填写——留空时保存会自动读取端点 `/v1/models` 并接入全部模型。若目标模型不在
     该列表里（有的网关/中转每次只随机返回一个模型，例如 NTSC tcluster），在 direct 模式下的
     「模型名称（可选）」里手填模型 ID（如 `DeepSeek-V4-Flash-0731`）：保存后只保留这一个模型并
     **锁定** ID，此后的后台探测与「同步模型名」都不会改写它，状态页也不会再因列表轮换报
     「模型 ID 与远端不一致」。
3. 点「测试连接」——留空模型名称时只读一次 `/v1/models`，列出远端 id 与耗时；填了模型名称时会
   再真发一次极小的 `/v1/messages` 调用，同时验证 Key、模型名与协议（测试本身不保存）。
4. 点「保存并启用」。之后在 DSH 模型选择器里选该服务器显示名下的模型即可对话；
   已保存的服务器在「已有模型」页签里，点每行的「连接」可随时重新建隧道并探测；点「模型名称…」
   可给已保存的服务器改一次模型 ID 并锁定（同样只保留该模型）。

密码输入框只写不读：接口不会回传明文。新界面里密码只在添加时填写一次；要改密码或删除，
在「已有模型」页签删除后重新添加（删除不会清理 `~/.dsh-remote-model` 里的历史记录）。

## 安全说明

- 服务器清单：`~/.dsh-remote-model/servers.json`（无密码）。
- 密码：`~/.dsh-remote-model/secrets.json`，AES-256-GCM 加密，密钥在同目录 `key.bin`（仅当前用户可读，
  Windows 上为 0600 语义）。这是「本机文件权限」级别的保护，不是硬件密钥；能读你用户目录的人能解密。
- 插件的 HTTP 接口（`/dsh-remote-model/api/*`）默认会走 DSH 的 `connection.requestRejection` 同源校验
  （与 dsh-better-sidebar 相同的做法）；老版本 DSH 没有该服务时退化为放行。
- 插件日志：`~/.dsh-remote-model/dsh-remote-model.log`，不含密码。

## 架构

```
client.js  设置页（settings.section + icon），fetch 同源 /dsh-remote-model/api/*
index.js   host 半：HTTP 路由 + 服务器存储 + ssh2 隧道 + 每服务器一个 LLM adapter
```

- `apply(ctx, config)`：解析 `config.dataDir`（可选）、异步加载存储、注册路由（`ctx.effect` 作用域，
  重载时自动注销；若旧实例仍占着路由则降级为「重启后生效」而不是整插件激活失败）、
  为已启用服务器注册 adapter、按需预热隧道。
- 服务实例在 apply 时从 **root context** 解析并缓存：DSH 的 loader 可能在一个已经失效的
  context 里跑 apply，用 fiber 局部的 `ctx.llm` 会在请求时报
  `cannot get required service "llm" in inactive context`（实测踩到过）。
- adapter：`{ providerInfo, providerRetryPolicy, listModels, resolveModel, prepareCall, stream }`，
  与 `dsh-plugin-qwen38` 的 Anthropic 适配层同构；`stream()` 把 SSE 的
  `message_start/content_block_start/content_block_delta/message_delta` 映射成 DSH 的
  `block-start/text-delta/reasoning-delta/tool-call-delta/block-end/usage/finish`。
- 可选配置（插件设置项）：`dataDir`（默认 `~/.dsh-remote-model`）、`historyPersistMs`、
  `probeIntervalMs`，以及 0.4.2 新增的 `queueTimeoutMs`（断线排队上限，8000）、
  `reconnectMaxMs`（重连退避上限，8000）、`retryWaitMs`（请求重试前等待链路恢复，15000）。
- 隧道（0.4.2 起）：每台 ssh 服务器一个**常驻**本地转发端（`127.0.0.1:<port>`，进程内固定；
  服务器设置里填 `localPort` 可跨重启固定），只有删除服务器/改配置/dispose 时才关闭。
  SSH 断开时本地端口**继续监听**，新连接先排队（`queueTimeoutMs`，默认 8000ms），
  SSH 恢复后 `forwardOut` 并原样转发；重连用带抖动退避（400ms 起 ×2，封顶
  `reconnectMaxMs`，默认 8000ms）。因此 VPN/链路抖动几秒不会再让 DSH 收到
  `ECONNREFUSED`，`baseURL`/`localPort` 全程不变。请求期错误（502/503/504/无 status/
  连接被重置）会等待 `waitForReady`（`retryWaitMs`，默认 15000ms）后重试，最多 3 次。
- 隧道排障：日志里的 `dropped` / `Keepalive timeout` 说明 SSH 链路断了但在自动恢复，
  属于本机链路抖动（常见于 EasyConnect VPN 重连）；只有超过 `queueTimeoutMs` 仍在
  断线，请求才会失败。`/state` 的 tunnel 视图里 `drops`/`lastDropAt`/`reconnecting`
  可看抖动次数与最近一次断开时间。

## HTTP 接口（供设置页使用）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/dsh-remote-model/api/state` | 服务器、隧道/健康状态（含 `models`、`meta`、`reconciled`、`mismatch`）、历史连接、providers、最近日志 |
| POST | `/dsh-remote-model/api/servers` | 整体保存服务器数组（带校验，失败返回 400 + errors；成功返回 `warnings`：重名/远端缺 id 等非致命提醒） |
| POST | `/dsh-remote-model/api/models/sync` | `{id, apply?}` 按远端 `/v1/models` 改写该服务器的模型 id 与上下文长度（显示名派生，无需保留）；`apply:false` 只预演，未探测成功返回 409 |
| POST | `/dsh-remote-model/api/rename` | 旧接口：`{id, label?, models?}` 改写存储的 label（展示名始终自动生成，界面不再调用）；未知 id 返回 404 |
| POST | `/dsh-remote-model/api/password` | `{id, password}` 写入；`password: ""` 删除 |
| POST | `/dsh-remote-model/api/test` | `{server, password?}` 真连一次并读 `/v1/models`；若该服务器有锁定模型，再发一次极小 `/v1/messages` 验证它真的可调用 |
| POST | `/dsh-remote-model/api/tunnel` | `{id, action:"connect"\|"close"}` |
| POST | `/dsh-remote-model/api/probe` | `{id?}` 立即重新探测单台/全部服务器 |
| GET | `/dsh-remote-model/api/response-history` | `?window=<10m\|30m\|1h\|2h>` 每次真请求探测的历史点：每台 `direct` 服务器 `{id, label, points:[{t, ttft, ms, ok, status, error?}]}`（窗口非法时按 30m 处理，响应回显实际窗口） |
| POST | `/dsh-remote-model/api/response-probe` | `{id}` 立刻发一次 `max_tokens: 1` 的流式真请求并记入历史；非 `direct` 服务器返回 400，未知 id 返回 404 |
| GET | `/dsh-remote-model/api/diag` | 构建号与 DSH 服务可见性，排查用 |
| POST | `/dsh-remote-model/api/client-log` | 浏览器端注册阶段上报（排查客户端不加载） |
| GET | `/dsh-remote-model/api/history` | 成功连接历史（不含凭据） |
| POST | `/dsh-remote-model/api/history/connect` | `{id?}` 按历史记录重新探测/连隧道；省略 id 表示全部 |

## 测试

```bash
node test/smoke.mjs    # 直连模式全链路：保存→/test（provider 元数据刷新）→adapter 流式输出→不泄露密码
node test/tunnel.mjs   # 进程内 ssh2 服务器：错误密码被拒、隧道转发、流式输出、断开重连
node test/reload.mjs   # 热重载：重复注册路由不炸、失效 context 下保存仍可用
node test/health.mjs   # 健康探测引擎：上线/离线翻转、强制探测、无密码 SSH 的干净错误
node test/client.mjs   # 客户端 bundle：三页签切换、状态页只读、连接/探测、显示名自动生成（无重命名入口）、新增模型测试与保存、右侧栏紧凑状态与可用模型、direct 响应探测曲线与 429 文案
node test/response-probe.mjs  # 响应探测：流式首字节/总耗时分段、429 记为繁忙、SSH 服务器 400、窗口过滤与非法窗口降级
node test/boot.mjs     # 重启后加载 history.json；服务器已删除时的可读错误
node test/naming.mjs   # 模型名一致性：空/重复 id 校验、model-1 自动改名、多模型歧义与一键同步、404 文案、重名 label 提醒
node test/pinned.mjs   # 锁定模型名：轮换端点上不被改名、同步不改写、/test 真调用 /v1/messages、自动模式不受影响
```

## 排障

- 设置页报 `cannot get required service "llm" in inactive context`：插件是旧构建，重启 DSH。
- 左上角红色 `127.0.0.1:<端口> · connect-refused ECONNREFUSED`：0.4.1 及更早是隧道重连的数秒空窗
  （VPN/链路抖动 → ssh2 keepalive 判定断线 → 关监听 → 4s 后才重连）。0.4.2 起本地端口常驻、
  断线请求排队，只有链路断开超过 `queueTimeoutMs`（默认 8s）才会真的失败；若更新后仍有红字，
  先 `curl http://127.0.0.1:<DSH端口>/dsh-remote-model/api/diag` 确认 `build` 是 `0.4.2+0`，
  再重启 DSH。
- 隧道 `error`：先看设置页日志里的 ssh2 错误（认证失败/端口不通/远端端口没监听），再确认
  远端 vLLM 监听的是 `127.0.0.1:<端口>`（隧道只能到回环地址）。
- 模型列表为空：`/v1/models` 需要 API Key 时把 Key 填上；vLLM 的 key 默认可以是任意非空值。
- 想确认加载的是哪个构建：`curl http://127.0.0.1:<DSH端口>/dsh-remote-model/api/diag`，
  没有该接口 = 旧构建在跑。

## 故障排查

**设置里看不到「远程模型」**

1. 先看 host 半边是否加载：`curl http://127.0.0.1:<port>/dsh-remote-model/api/diag`，返回 `build` 即正常。
2. 再看 `diag.client`：
   - `hasClientModules: false` —— 宿主没有 client-modules 服务（版本过旧）。
   - `graphEntries` 里没有 `dsh-remote-model` —— 客户端 bundle 没被组合进启动图。最常见原因是 `package.json` 的 `exports` 缺少 `"./package.json"` 子路径：宿主用 `require.resolve('<包名>/package.json')` 定位清单，缺这一项会抛 `ERR_PACKAGE_PATH_NOT_EXPORTED`，而组合失败只写 warn，浏览器侧表现就是"设置里没有这一项"。
   - `clientLog` 里有 `error:...` 条目 —— bundle 已到达浏览器，但注册失败，看条目里的 message/stack。
3. 客户端代码改动后必须重启 DSH：宿主用 ESM 缓存，热更新不会重新导入插件模块（`/diag` 的 `build` 字段可以确认当前跑的是哪一版）。

