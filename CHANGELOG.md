# Changelog — dsh-remote-model

## 0.4.8 — 识别 strata Python 服务拉起的模型：进程树 GPU 映射 + 端点鉴权

用户反馈（124:8008 glimmer-gsq-rco-iq3_s）：GPU 显示「未映射到 GPU + 故障 no
slots reported」。实测根因：8008 由 strata 的 Python 包装进程
`strata.py serve --profile ... --host 0.0.0.0 --port 8008` 监听，真正占 GPU 的
是它的子进程 `strata-glimmer --serve --model ... --vision-mode gpu`（不带
`--port` 参数，且不在 `grep llama-server` 结果里）；同时 strata 的 `/slots`、
`/props` 未带 API key 时返回 `authentication_error`。

- `##PROC` 采样从 `ps -eo pid,args | grep llama-server` 改为
  `ps -ww -eo pid,ppid,args`（完整进程树）；端口 → PID 改为：先找所有
  `--port <port>` 种子进程，再递归收集其全部后代，与 nvidia-smi
  compute-apps 表做 GPU 映射。llama-server / llama_on_demand 场景行为不变。
- 每轮 `/slots`、`/props` 的 curl 带上 `x-api-key` 头（取服务器配置的
  `apiKey`，缺省 `local`，与模型连接所用 key 一致）；llama.cpp / vLLM 会忽略
  该头，strata 等要求鉴权的端点因此可以正常报告槽位。
- `/slots` 返回错误对象（如 strata 的 `authentication_error`）时，状态 detail
  明确为 `endpoint rejected API key` / `endpoint error: <type>`，不再误报
  `no slots reported`。
- `test/gpu-sampling.mjs`：canned 输出改为 pid,ppid,args 三列；新增
  125:8008 strata 场景（serve 包装进程 + 无 --port 的 strata-glimmer 子进程占
  GPU2），断言 8008 映射到 GPU2 且状态 idle；断言采样命令包含
  `ps -ww -eo pid,ppid,args` 与 `x-api-key: local` 头。
- 版本号升到 0.4.8：`package.json`、`package-lock.json`、`index.js`
  （USER_AGENT、BUILD=0.4.8+0）。宿主代码有改动，需要重载/重启插件（或 DSH）
  后生效。

## 0.4.7 — 区分「按需待命」与「故障」，并修正代理进程场景的 GPU 映射

用户反馈：124:8002 显示「未映射到 GPU + 故障 no slots reported」。实测根因：
124 上的 8001/8002 由按需加载代理 `llama_on_demand_124.py` 监听；模型未加载时
代理直接回 `/slots` → `[]`，后端 llama-server 尚未拉起、不占 GPU。插件把空槽位
当故障，且 `--port` 只匹配到代理进程（不在 nvidia-smi 计算进程表里），于是未映射。

- 主持人每轮额外采集 `/props`（`##P<port>`）；当 `/slots` 为 `[]` 且 `/props`
  的 `is_sleeping === true` 时状态记为 `standby`（detail `sleeping (on demand)`），
  不再判为 `fault`；`/props` 未确认休眠时仍保留 `no slots reported` 故障。
- 端口 → PID 改为保留所有匹配 PID，映射时取并集后与 compute-apps 表中的 GPU 做
  对应，代理进程与真实后端并存时也能映射到后端所在 GPU。
- 前端新增 `standby` 状态：中文「待命」、英文「standby」，颜色 `#0ea5e9`，
  无 GPU 时圆环显示「未加载 / not loaded」；`gpuFooter` 补充 `/props` 与待命说明。
- `test/gpu-sampling.mjs` 新增两处回归断言：代理 PID 行排在最后时 8002 仍映射
  GPU1；`/slots=[]` + `/props={"is_sleeping":true}` 的 8005 判为 `standby`。
- 版本号升到 0.4.7：`package.json`、`package-lock.json`、`index.js`（USER_AGENT、BUILD=0.4.7+0）。
  宿主代码有改动，需要重载/重启插件（或 DSH）后生效。

## 0.4.6 — 「响应探测」从设置页状态卡片移到侧栏「远程监控」页（负载历史下方）

用户需求：HTTP 直连服务器的响应探测曲线原来在设置页的服务器卡片里，查看时要先进设置页；
希望把它移到右侧边栏的「远程监控」页，和 GPU 负载放在一起。随后用户又要求移除「显存占用」
历史曲线，只保留「GPU 利用率」与「响应探测」两张图。

- 设置页「状态」页签的服务器卡片不再渲染「响应探测」区块；`direct` 服务器卡片只保留连通性、
  模型可调用性与错误信息。
- 侧栏「远程监控」页在「负载历史」（GPU 利用率）下面新增响应探测卡片：每台 `direct`
  服务器一张卡片，标题旁标出服务器显示名；首字节（黄）/ 总耗时（蓝）趋势图、10m/30m/1h/2h 窗口
  切换、「探测一次」按钮与「端点繁忙」等文案保持原样。
- 「负载历史」不再绘制「显存占用」折线图（0.4.6 用户要求删除），只保留 GPU 利用率折线图；
  每张模型卡片圆环里的显存 GB / 百分比不受影响，`gpuVramChart` 文案键一并移除。
- 探测卡片跟随侧栏页签的可见性：页签隐藏时不再轮询 `/state` 和 `/response-history`；页签重新
  可见后自动恢复。没有 SSH 服务器、因此没有 GPU 历史时，探测卡片仍然显示。
- 服务端接口未改动（仍是 `GET /response-history`、`POST /response-probe`）；`direct` 列表改为从
  `GET /state` 取，因为 `/gpu-state` 只覆盖 SSH 服务器。
- `test/client.mjs`：探测断言改为挂载侧栏页签，新增「显存占用图不再渲染」「探测图在利用率图之后」
  「设置页不再出现探测」「隐藏页签不轮询 `/state`、`/response-history`」「仅有直连服务器时仍显示探测卡片」
  五组断言；全部测试通过（smoke / client / health / naming / boot / reload / tunnel / gpu-sampling / pinned / response-probe）。
- 版本号升到 0.4.6：package.json、package-lock.json、index.js（USER_AGENT、BUILD=0.4.6+0）。
  前端刷新页面即可看到；宿主接口未变，无需重启 DSH。

## 0.4.5 — HTTP 直连服务器新增「响应探测」：用一次真实极小请求当负载代理指标

用户需求：通过 HTTP 直连 NTSC tcluster（`https://tcluster.ntsc.ac.cn:10443/ntsc/v1`）接入
`DeepSeek-V4.1-Flash-1017` 后，看不到 GPU/显存占用，想知道端点当前是否繁忙、排队多深。

根因：GPU/显存监控靠 SSH + nvidia-smi，只覆盖 `ssh` 服务器；`direct` 服务器没有任何负载信号。
而 `/v1/models` 是廉价列表接口（网关可能直接缓存回复），响应快慢不等于模型队列空闲，
所以不能复用它当负载指标。

- 宿主每 60 秒对每个启用的 `direct` 服务器发一次真实 `POST /v1/messages`（`max_tokens: 1`，
  流式），记录两项用户真正能感知的延迟：**首字节**（读到第一帧 SSE 的时间，反映排队/准入）
  与**总耗时**（流关闭时间，反映准入 + prefill + 1 token）。SSH 服务器不做这类探测（已有 GPU 面板）；
  探测复用该服务器已保存的 Key，不新增凭据。
- 失败本身是数据点：HTTP 429/503 记为「端点繁忙」，其他 HTTP 状态记为失败，超时（30 秒）记为
  0 状态并保留错误文本；历史按服务器保留最近 1440 个点（默认 1 分钟一个 ≈ 24 小时）。
- 配置项 `responseProbeIntervalMs` 可覆盖采样间隔（最小 5 秒，默认 60000）；设 0 关闭后台采样
  （手动按钮仍可用）；服务器被禁用时自动跳过。
- 设置页状态卡片（仅 `direct` 服务器）新增「响应探测」区块：首字节（黄）/ 总耗时（蓝）趋势图，
  10m/30m/1h/2h 窗口切换，「探测一次」按钮即时采样；失败点画在基线红点，429 显示为「端点繁忙」。
- 新增接口：`GET /response-history?window=`、`POST /response-probe {id}`。
- 新增 `test/response-probe.mjs`：假流式端点验证首字节/总耗时分段、429 归类、SSH 服务器 400、
  未知 id 404、窗口过滤与非法窗口降级；`test/client.mjs` 新增 4 组断言（趋势图只出现在 direct 卡片、
  按钮真的 POST、429 文案、窗口切换重新请求）。全部测试通过（smoke / client / health / naming /
  boot / reload / tunnel / gpu-sampling / pinned / response-probe）。
- 版本号升到 0.4.5：package.json、package-lock.json、index.js（USER_AGENT、BUILD=0.4.5+0）。
- 注意：宿主半改动需要重启 DSH 才会加载（旧进程仍跑 0.4.4 的探针逻辑），前端刷新页面即可看到新卡片。

## 0.4.4 — 新增模型页可手填模型名称并锁定，适配「/v1/models 每次只返回一个模型」的端点

用户反馈：通过 HTTP 接入 NTSC tcluster（`https://tcluster.ntsc.ac.cn:10443/ntsc/v1`）时，
配置好的 `DeepSeek-V4-Flash-0731` 过一会儿就被改成别的模型名（日志里 `srv-vrba` 每 20 秒
改名一次）。根因不是协议不通——`POST /ntsc/v1/messages` 返回 200——而是该端点的
`GET /v1/models` 每次请求只随机返回一个模型（实测连续三次分别是 Qwen3-VL-8B-Instruct、
Qwen3-Embedding-8B、DeepSeek-V4.1-Flash-1017）。`reconcileModelId()` 看到「配置 1 个、远端
也只 1 个、名字不同」，就当成旧名字自动改写并落盘；状态页同时永久报「模型 ID 与远端不一致」。

- 模型配置新增 `pinned: true`（`servers.json` 可直接手改）。锁定模型的 ID 是用户判定，
  后台探测与「同步模型名」都不再改写它：`mismatchOf()` 只用非锁定模型做一致性判断，
  全锁定时直接返回空；`reconcileModelId()` 的改名集合排除锁定项；`planModelSync()` 对锁定
  项只更新 `contextWindow`/`maxTokens` 等事实，不再追加远端列表里的其它模型。
- 「新增模型」页 direct 模式新增「模型名称（可选）」：留空＝维持原行为（自动导入端点列出的
  全部模型）；填写＝只保存这一个模型并锁定，保存时的自动探测不会再覆盖它。
- 「已有模型」页每行新增「模型名称…」，可给已保存服务器改成单个锁定模型（同样只保留一个）。
- 「测试连接」在填了模型名称时会额外真发一次极小 `/v1/messages`（max_tokens 8，30 秒超时），
  能同时验证 Key、模型名与协议；失败信息带上 HTTP 状态与响应片段，并点名是哪个模型。
  留空模型名称时仍只读 `/v1/models`。
- 状态页对锁定模型显示「（已锁定）」，不再因远端轮换显示「未检测到」，也不再弹
  「模型 ID 与远端不一致／远端另有未登记模型」横幅；可调用性仍按端点在线判断。
- 新增 `test/pinned.mjs`：用每次只返回一个模型的假端点验证锁定 ID 跨 4 轮探测不被改名、
  `/models/sync` 零改动、`/test` 真的调用 `/v1/messages`、失败错误点名模型、且非锁定服务器
  仍保留原来的「陈旧模型名自动改名」行为。`test/client.mjs` 新增三组断言：已有模型页
  「模型名称…」对话框只钉住一台服务器、锁定模型的「已锁定/不误报」渲染、新增模型页 direct
  模式下填写名称后 `/test` 与保存都只带这一个 pinned 模型。全部测试通过
  （smoke / client / health / naming / boot / reload / tunnel / gpu-sampling / pinned）。
- 版本号升到 0.4.4：package.json、package-lock.json、index.js（USER_AGENT、BUILD=0.4.4+0）。
  宿主侧改动需重启 DSH 生效；前端刷新页面即可。

## 0.4.3 — 远程监控：标签按端口归属 + 多卡服务每张卡一张卡片

用户反馈两个问题：124:8001 上显示成了 `qwen4-gguf-192.168.1.124-8004`（模型名与服务号
对不上）；124:8004 的 qwen4-gguf 同时占用 GPU1 与 GPU0，但页面只显示 GPU1。

- 标签原先按 **SSH 主机**取：`deriveGpuServers()` 用 `hostLabel` 记录同主机最后一台服务器的
  label，124 主机上先遍历到 qwen4-8004 时，它的 label 就盖到了 qwen38:8001 的卡片上。
  改为标签属于 **端口**：每个 port 记录自己所属服务器的 label（`portLabel()`，缺省回退
  `host:port`），卡片标题、`/gpu-history` 的 series label 都按 `host:port` 取。
- 一个 llama-server 可以横跨多张卡：nvidia-smi 的 compute-apps 对 (进程, GPU) 各一行，
  旧代码 `pidGpu.set()` 让后一行覆盖前一行，只剩最后一张卡。改为 `pidGpus` 记录每个 PID 的
  **全部** GPU UUID；每个端口按映射到的每张卡各生成一张卡片（未映射的端口仍是一张「无 GPU」卡）。
- 历史/曲线 key 从 `host:port` 改为 `host:port:gpuIndex`（无卡为 `x`），否则同一服务第二张卡
  的采样会覆盖第一张卡；`/gpu-history` 的 series 增加 `gpu` 字段，客户端按 `host:port:gpu`
  匹配折线与配色（配色仍按排序后分配，多卡时颜色稳定）。旧版 `host:port` 形式的历史 key
  无法归属到具体卡，加载时丢弃，不再复活成假折线。
- 页面副标题不再写死「4 路 qwen38-gguf 模型」，改为按当前快照显示
  `{{routes}} 路模型（{{models}}）`，新增/删除服务器后自动跟随。
- 新增 `test/gpu-sampling.mjs`：用 `apply(ctx, { gpuExec })` 注入假 SSH 输出，验证同主机
  两个端口的标签互不串、一个 PID 映射两张卡时生成两张卡片且历史 key 各自独立。测试全部通过
  （gpu-sampling / reload / client / smoke / boot / health / naming / tunnel）。
- 采样循环的空闲等待 timeout 改用 `unref()`，避免测试或 headless 启动被监控循环拖住不退出。
- 版本号升到 0.4.3：package.json、package-lock.json、index.js（USER_AGENT、BUILD=0.4.3+0）。
  宿主侧改动需重启 DSH 生效；前端刷新页面即可。

## 未发布 — 远程监控负载历史折线改为彩虹色

右侧栏「远程监控」的负载历史折线图（GPU 利用率 %、显存 %）颜色从原来固定的 4 色
（红/黄/蓝/绿）扩展为沿彩虹分布的 16 色：玫瑰、琥珀、青柠、翠绿、青蓝、蓝、紫、粉、橙、
绿、天蓝、紫红、红、黄、青绿、靛蓝。这样模型多时相邻折线仍能清晰区分（原来第 5 个模型会
绕回红色与第 1 个撞色）。颜色仍按主机:端口排序分配，重启/轮询间保持稳定。

## 未发布 — 远程监控改为监控所有远端模型

右侧栏「远程监控」的 GPU 采样来源不再硬编码为固定的 124/125（各 8001/8002，模型名固定
`qwen38-gguf`），而是从服务器配置（servers.json）动态派生：遍历所有已启用的 SSH 服务器，
按 SSH 主机聚合其远端端口（每个端口带各自的模型名），SSH 连接改用每台服务器自己的
`sshUser`/`sshPort` 及其保存的密码（与模型隧道一致），`/gpu-history` 的标签也随之派生。
这样在设置里新增任意 SSH 服务器的远端模型（如 124:8004 的 qwen4-gguf），重启后远程监控
即自动显示该模型卡片并计入历史，无需改代码。direct 连接与禁用的服务器不纳入监控。

## 未发布 — 对话栏右上「远程监控」快捷按钮

对话栏（composer 顶部）右上新增一个与右侧边栏「远程监控」徽标同款的 GPU 图标按钮
（`conversation.composer.dock` 槽位）：点击即调用 dsh-better-sidebar 打开/聚焦右侧边栏
的「远程监控」页，省去手动点开侧栏再切页签的步骤。无 dsh-better-sidebar 时按钮保持不可用。

## 0.4.2 — 链路抖动不再变成用户可见错误：常驻本地转发端 + 断线排队 + 退避重连

用户反馈：左上角偶发红色 `127.0.0.1:<随机端口> · connect-refused ECONNREFUSED ×1`。
排查结论：`127.0.0.1:<随机端口>` 只是插件内的本地转发端，真正跨网的是 SSH，
SSH 又跑在 EasyConnect VPN 里。VPN 抖动若干秒时，已建立的 TCP 映射可能先「假活」
后「半死」，ssh2 的 keepalive（15s × 3）要 45s 才判定断线；旧实现一旦判定断线就
`closeTunnel`：关掉本地 listener、清空 baseURL、4s 后才重连——这 4 秒里到达的
请求会命中已关闭的端口，于是出现 `ECONNREFUSED`。

- 本地转发端改为**每台服务器一个常驻 listener**：固定在 `127.0.0.1:<随机端口>`
  （命中时进程内唯一，跨重启可变；服务器设置里填 `localPort` 可固定），
  只有删除服务器 / dispose / 修改该服务器配置时才关闭；SSH 断开**不再**关它。
- 断线期间到达的请求**排队而非失败**：新连接先 `pause()`，等 SSH 就绪后
  `forwardOut` 并按原字节流转发；`queueTimeoutMs`（默认 8000）内没恢复才报错。
- 重连改为带抖动退避：`min(reconnectMaxMs, 400 × 2^(n-1))`，默认 `reconnectMaxMs`
  8000；恢复后立即冲刷排队的连接。
- 重连不再经过 `baseURLOf` 重建地址，`baseURL` 与 `localPort` 在断线期间保持不变
  （DSH 侧同一个 provider 地址始终有效，请求不会被重新路由到别的端口）。
- `streamServer` 失败重试由 2 次改 3 次，可重试条件追加
  `ECONNREFUSED / ECONNRESET / EPIPE / socket hang up`，失败后等待
  `waitForReady`（`retryWaitMs`，默认 15000）后再试，而不是关隧道。
- 「SSH 报 ready 但链路已半死」的情况：`forwardOut` 失败会 `markDropped` 并重试，
  `probeServer` 也改走 `waitForReady`，健康页能快速显示断因而不是干等 20s。
- 状态对外更细：`/state` 的 tunnel 视图新增 `localPort / drops / lastDropAt /
  reconnecting`；`status` 在重连期间为 `connecting`，`baseURL` 仍可用。
- 新增可选配置：`queueTimeoutMs`（默认 8000）、`reconnectMaxMs`（默认 8000）、
  `retryWaitMs`（默认 15000）；服务器级新增可选 `localPort`。
- 测试：`test/tunnel.mjs` 新增「断线 150ms 窗口内请求仍成功、baseURL/localPort
  不变」用例；`smoke / naming / client` 通过。
- 版本号升到 0.4.2：package.json、package-lock.json、index.js（USER_AGENT、BUILD=0.4.2+0）。
  宿主侧改动需重启 DSH 生效；前端仍是刷新页面即可。宿主配置只有一个可选键，老配置照常可用。

## 0.4.1 — 修复「图片仍然识别不了」：从附件服务读取字节，而不是读不存在的 source

用户反馈 0.4.0 之后发图仍被回复「消息里只有一个图片占位符」。核对 DSH 核心后确认 0.4.0 的
透传前提是错的：DSH 交给适配器的图片块是 `{type:'image', attachment}`（`ImageAttachmentRef`，
见 `dsh-llm/src/types.ts`），字节存在附件服务里，消息里根本没有 `block.source`。插件却读
`block.source.data`，永远拿不到，于是每次都落到占位文本 `[image omitted: no base64 source]`。

- 图片改由 `ctx.attachments.readImageRequest(ref, target, signal)` 异步取字节
  （与内置 `dsh-llm-deepseek` 的 `prepareImages` 同一路径），在 `streamServer` 建请求体之前
  替换成 `{type:'image',source:{type:'base64',media_type,data}}`。`target` 沿用原图尺寸与字节数，
  附件服务命中缓存时不重编码。
- 失败可见、不再静默：附件被压缩历史丢弃（`offloaded`）、没有附件引用、服务不可用、读取报错
  各自回退为可读占位文本（`[image not sent: …]`），失败原因同时写入插件日志。
- `resolveModel` 声明 `inputModalities: ['text','image']`，DSH 不再把该路由当作纯文本模型
  （此前该路由没有声明模态，图片既不声明支持、也从不真正送出）。
- 工具结果里的图片本次仍以 `[image]` 文本呈现，未改动。
- 测试：`test/smoke.mjs` 新增附件桩，覆盖正常解析、compaction 丢弃、读取失败、缺引用四种情况。
- 版本号升到 0.4.1：package.json、package-lock.json、index.js（USER_AGENT、BUILD=0.4.1+0）。
  宿主侧改动需重启 DSH 生效。

## 0.4.0 — 支持图片识别：image block 原样透传给远端多模态模型

此前插件把用户消息里的图片一律替换成占位文本 `[image omitted: text-only model]`，
即使远端跑的是多模态模型（如 qwen38-gguf）也看不到图片。0.4.0 起 `buildMessages`
把 DSH 的 image block 按 Anthropic 线格式原样透传：

- 用户消息里的 `{type:'image',source:{type:'base64',data,media_type}}` 直接进入
  请求体的 `messages[].content[]`；llama.cpp 的 Anthropic 兼容端点（`/v1/messages`）
  原生支持该格式，加载 qwen38-gguf 后即可识图。
- 兜底：没有可用 base64 source 的 image block（缺 `source.data`）回退为占位文本
  `[image omitted: no base64 source]`，避免发出非法请求。
- 插件只负责字节透传，不做图片压缩/缩放；大图请在发送前自行控制尺寸。
- 版本号统一升到 0.4.0：package.json、package-lock.json、index.js
  （USER_AGENT、BUILD=0.4.0+0）。宿主侧改动需重启 DSH 生效；前端刷新页面即可。

## 0.3.2 — 「远程监控」不再把 SSH 采样超时误报成 GPU 故障

用户反馈：远程监控显示 125 服务器 GPU 状态频繁故障，怀疑是多用户访问冲突。核对历史数据与
日志后确认是监控自身的采集问题：ssh2 每 5 秒为每台服务器新建一条 SSH 连接，而两台机器的
sshd 完成握手要 0.9–4.1 秒，`readyTimeout` 只有 8 秒，抖动一大就超时；超时后采集器把该机的
两个端口一起置为 `fault`（红灯）且 `gpu: null`，于是同一个「网络没连上」被画成了「GPU 故障」。
124 与 125 的故障样本完全对称（各 33 个），故障前一刻约 88% 处于 idle，与多用户并发无关。

- SSH 连接按主机复用：新增 `gpuConnections` 连接池 + `keepaliveInterval` 10 秒，每台服务器
  只保留一条长连接，把握手成本从「每 5 秒一次」降到「每台每会话一次」；连接出错/超时才丢弃
  重连，并发调用共享同一次正在进行的握手（`gpuConnecting`）。
- 超时与重试：握手超时 8 秒 → 15 秒，新增命令执行超时 10 秒；一次失败后丢弃连接重试一次，
  认证失败不重试（重试只会同样失败）。
- 新增「采样异常」状态：SSH 采集失败不再记 `fault`，改记 `stale`（灰灯）；`fault`（红灯）只
  保留给「SSH 通了但端点真的不可用」（`/slots` 无响应、JSON 异常）。前端新增灰灯、图例与
  趋势图状态条，`stale` 期间曲线照常断开。
- 采样节奏改为以周期起点计时，复用连接后实际间隔回到 5 秒（此前因握手漂移到 8–13 秒）。
- 状态切换写入插件日志：进入/离开 `stale` 各记一行，不再每 5 秒刷屏。
- 版本号统一升到 0.3.2：package.json、package-lock.json、index.js
  （USER_AGENT、BUILD=0.3.2+0）。宿主侧改动需重启 DSH 生效；前端刷新页面即可。

## 0.3.1 — 「远程监控」负载历史持久化（跨重载/重启保留）

用户要求：左侧边栏监控页的负载历史应能看到过去的历史记录。此前历史只存内存环形
缓冲，插件重载或 DSH 重启（模块重新求值）后全部丢失。

- 历史落盘：新增 `gpu-history.json`（dataDir 下，0600，tmp+rename 原子写），
  每 6 个采集周期（30 秒）自动保存一次，`stopGpuLoop()`（dispose/重载）时再最终
  落盘一次；异常退出最多丢最近 30 秒采样。
- 启动恢复：`apply()` 先 `loadGpuHistory()` 再启动采集循环——只保留最近 2 小时
  （7200000 ms）内的点，损坏文件静默重建。重载/重启后趋势图立即可见之前的数据。
- 版本号统一升到 0.3.1：package.json、package-lock.json、index.js
  （USER_AGENT、BUILD=0.3.1+0）。宿主侧改动需重启 DSH 生效；前端刷新页面即可。

## 0.3.0 — 新增左侧边栏「远程监控」页签（移植自 dsh-gpu-dashboard）

用户要求：把独立插件 dsh-gpu-dashboard 的 GPU 监控功能移植进 dsh-remote-model 的左侧边栏，
插件升级到 0.3.0（dsh-gpu-dashboard 插件随后停用）；左侧边栏移除「远程模型」状态页签，
只保留监控页，并改名为「远程监控」。

- 左侧边栏新增「远程监控」页签（order 45），展示实验室两台 GPU 服务器
  展示实验室两台 GPU 服务器（192.168.1.124 / .125，各 2 路 qwen38-gguf llama.cpp，
  端口 8001/8002，共 4 张 RTX 4090）的实时负载：
  - 4 个饼状圆环图：大圆环 = GPU 算力利用率（nvidia-smi utilization.gpu），
    小字 = 显存占用（GB + 百分比）；
  - 4 个状态指示灯：空闲 = 绿、占用 = 黄（llama.cpp /slots 有 is_processing）、
    故障 = 红（SSH 失败 / 端点无响应 / JSON 异常）；
  - 每模型负载历史趋势图（显存 % 蓝线 + GPU 利用率 % 橙线 + 底部状态条），
    窗口 10m / 30m / 1h / 2h 可切换，5 秒采样、最多保留 2 小时。
- 左侧边栏移除「远程模型」状态页签（原 order 40 的 servers tab），
  侧栏只保留「远程监控」一个页签；服务器管理入口仍在设置页（settings section）。
- 宿主侧：每 5 秒对每台服务器开一条 SSH 连接（ssh2 密码登录，复用插件既有依赖），
  执行单条复合命令一次采集 nvidia-smi GPU 表、compute-apps、llama-server 进程
  （--port 参数）与各端点 /slots；端口 → PID → GPU UUID → 显卡 自动映射；
  历史环形缓冲 1440 点/模型。采集循环用代际计数 + 停止标志管理，插件重载/停用
  时旧循环自动退出。
- 服务器清单按用户决定**硬编码**在宿主侧（监控的是物理 GPU，不跟随
  servers.json 的 provider 配置；servers.json 中 125:8002 缺失、124:8002 重复的
  问题不影响监控）。
- 新增 API：`GET /dsh-remote-model/api/gpu-state`（当前快照）、
  `GET /dsh-remote-model/api/gpu-history?window=<10m|30m|1h|2h>`（趋势序列）、
  `POST /dsh-remote-model/api/gpu-refresh`（立即触发一次采集）。
- 版本号统一升到 0.3.0：package.json、package-lock.json、index.js
  （USER_AGENT、BUILD=0.3.0+0）。宿主侧改动需重启 DSH 生效；前端刷新页面即可。

## 0.2.0 — 版本升级（含 0.1.0+31 至 +34 全部改动）

用户要求：插件版本升级为 0.2.0 并重新打包。本版本无新增功能改动，包内容包含 0.1.0+31 至 +34 的全部改动：

- 模型/服务器显示名自动生成 `模型ID-服务器IP-远端模型端口`；新增页移除「显示名称」输入框、已有页移除重命名入口（0.1.0+32/+34）；
- 新增模型页移除模型 ID 输入框，保存时自动读取端点 `/v1/models` 并接入全部模型（0.1.0+31/+33）；
- 修复并发写 servers.json 可能损坏的问题（0.1.0+31）；
- package.json / package-lock.json / index.js（USER_AGENT、BUILD）版本号统一升到 0.2.0（BUILD=0.2.0+0，宿主侧需重启 DSH 生效）。

## 0.1.0+34 — 服务器显示名也改为自动生成（重命名入口移除）

用户反馈：新增模型页的「显示名称」也不该让用户填——既然模型显示名已经统一为
「模型ID-服务器IP-远端模型端口」，服务器名也应按同样规则自动生成，避免名称漂移与随意设置。

- 服务器显示名统一为 `模型ID-服务器IP-远端模型端口`（SSH 用 SSH 主机 + 远端模型端口，direct 用
  Base URL 主机 + 端口；无模型时退化为 `host:port`），名称随端点自动变化；
- 新增模型页删除「显示名称」输入框；「已有模型」页删除每行的「重命名」按钮与重命名对话框；
  `providerInfo`、状态页错误文案、保存警告全部改用派生名；
- `POST /rename` 仅保留给旧客户端/脚本：改写存储的 `label` 供兼容，展示始终以派生名为准；
- 宿主侧 BUILD 升到 `0.1.0+34`（需重启 DSH 生效）；前端改动刷新页面即可。


## 0.1.0+33 — 新增模型页不再显示任何模型字段（连通即自动接入）

用户反馈：既然插件已经知道端口、能自动识别模型，新增模型页里「模型」整块（说明、模型 ID 输入框、
提示）都可以去掉。

- 新增模型页删除「模型」标题、说明文字、模型 ID 输入框及提示；保存时始终先请求端点 `/v1/models`
  并接入全部模型（SSH 场景自动用本次输入的密码建隧道），失败则提示原因、不保存；
- 不再提供「只接入某一个模型」的界面入口；需要裁剪时编辑 `servers.json` 的 `models` 数组；
- 不再使用的字典项（模型 ID 标签/提示）一并清理；
- 仅前端与文案改动；宿主侧 BUILD 升到 `0.1.0+33`（刷新页面即可，无需重启）。

## 0.1.0+32 — 模型显示名改为自动生成（模型ID-服务器IP-远端模型端口）

用户反馈：新增模型页的「显示名称」也不必让用户填，改用插件自动识别的模型 ID、服务器 IP、
远端模型端口拼出统一的显示名，避免各人乱设、名称漂移。

- 模型在 DSH 模型选择器/右侧栏/状态页中的名称统一为 `模型ID-服务器IP-远端模型端口`，
  例如 `qwen38-gguf-192.168.1.125-8001`；SSH 服务器取 SSH 主机 + 远端模型端口，直连取
  Base URL 的主机 + 端口（无显式端口时按 443/80）；
- 名称在读取时派生，不落盘、不随主机/端口变化留下旧名；旧配置里遗留的 `name` 字段保留但不再展示；
- 重命名对话框只保留「服务器显示名」；`POST /rename` 忽略旧客户端的 `models` 字段（provider ID、
  模型 ID、地址、密码仍不变）；
- 右侧栏卡片、状态页模型 chip 同步显示派生名称；
- 宿主侧 BUILD 升到 `0.1.0+32`（需重启 DSH 生效）。

## 0.1.0+31 — 模型 ID 可留空自动读取；修复并发写 servers.json 可能损坏

用户反馈：模型 ID 也可以让插件从端点读取，不必要求用户填写。

- 模型 ID 留空时，点「保存并启用」会先请求端点 `/v1/models`（复用「测试连接」链路，SSH 场景自动用本次输入的密码建隧道），把远端模型**全部自动接入**；填写 ID 时保持原行为（只接入该模型）；
- 读取失败时直接提示原因，并建议先「测试连接」排查或手动填写 ID；不会保存半成品配置；
- 提示文案与占位符同步更新（「可留空：保存时自动从远端 /v1/models 读取模型列表」）；
- 宿主侧 BUILD 升到 `0.1.0+31`（需重启 DSH 生效；纯前端部分刷新页面即可）。

同时修复一个数据文件竞态：探测自动同步、`/models/sync` 与保存操作可能同时调用
`persistStore()`，共用同一个 `servers.json.tmp` 时两次 `writeFile` 交错，可能把两份 JSON
拼在一起导致 `servers.json` 解析失败（重启后配置会看起来「丢了」）。现在写文件走串行队列，
且每次使用唯一临时文件名，`naming.mjs` 连续多跑不再偶发失败。


## 0.1.0+29(前端) — 修正 SSH 密码框的误导文案

用户反馈：密码框占位符写着「输入密码后点『保存密码』」，但页面上根本没有「保存密码」按钮
（密码一直是随「保存并启用」一起加密保存的）。

- 占位符改为「输入 SSH 密码」，并新增灰色提示「随『保存并启用』自动加密存入本机，无需单独保存」；
- 删除从未使用的 `savePassword` 文案键；纯前端改动，刷新页面即可。

## 0.1.0+28(前端) — 新增模型页精简为单个「模型 ID」输入框

用户反馈：新增模型页的模型表里有「模型 ID / 名称 / 移除」三列外加「添加模型」按钮，
但插件已经自动维护名称、上下文窗口与最大输出，这些控件大多可以去掉。

- 新增模型页只保留一个「模型 ID」输入框：删除每行「名称」输入、「移除」按钮与「添加模型」按钮；
- 模型名称留空时回退为模型 ID，保存后仍可在「已有模型」页用重命名修改显示名；
- 一个端点有多个模型时：保存启用后在「状态」页点「同步模型名」，插件自动补全其余模型（名称默认用 ID，元数据自动补全）；
- 纯前端改动，无需重启 DSH，刷新页面即可（宿主侧 BUILD 仍为 0.1.0+26）。

## 0.1.0+27 — 界面不再展示「Provider · remote-xxxx」标记

用户反馈：状态页/已有模型页/新增表单里那串 `Provider · remote-xxxx` 只是内部标识，
对日常使用没有意义。探测/注册仍依赖该 ID，因此只做显示层改动：

- 状态页卡片、新增模型页、已有模型页、重命名对话框不再渲染 provider 标记；
- 界面文案同步去掉 `remote-<ID>` 字样（副标题、ID 提示、重命名提示、页脚）；
- 纯前端改动，无需重启 DSH，刷新页面即可；provider ID 本身不变，已有会话不受影响。

## 0.1.0+26 — 自动同步识别 llama.cpp 的 meta.n_ctx

用户反馈：llama.cpp 端点（`llama-server`）的 `/v1/models` 只返回 `meta.n_ctx`、没有
`max_model_len`，导致自动同步不触发，srv-3niq 的上下文窗口停留在旧值 131072。

- 探测元数据解析增加 `meta.n_ctx` / `meta.n_ctx_train` 兜底（优先级低于 `max_model_len`、
  `maxModelLen`、`context_length`），llama.cpp 端点现在也会自动纠正上下文窗口与最大输出并持久化。
- `test/naming.mjs` 新增「llama.cpp 风格端点」用例：只返回 `meta.n_ctx` 的模型列表也会同步
  并落盘。
- README 与《dsh-remote-model插件使用说明.md》同步更新；16.12 排障条目改为「远端不提供任何
  上下文长度字段时才保留旧值」。

## 0.1.0+25 — 新增模型页移除「上下文窗口 / 默认最大输出」两个字段

用户反馈：这两个参数本来就由插件自动读取维护，表单里还让用户设置只会增加复杂度。

- 新增远程模型表单的模型表只保留「模型 ID / 名称 / 移除」三列；`contextWindow` 与
  `maxTokens` 不再渲染为可编辑输入，用户的填写负担清零。
- 新模型保存时省略这两个字段，host 侧先用占位默认值（131072 / 32768）兜底，探测成功后
  由 0.1.0+23 的自动同步逻辑写入真实值（`max_model_len`），界面无需感知。
- 模型表上方新增一行说明：「上下文窗口与最大输出由插件探测时自动从远端读取并维护，无需填写。」
- README 与《dsh-remote-model插件使用说明.md》同步更新：模型表删除这两行，9.2 节字段注明
  「新增模型页不显示、不可编辑」。

## 0.1.0+24 — 思考预算改为档位选择（low/medium/high/extra）自动换算 `budget_tokens`

用户反馈（截图）：「思考预算 tokens」要手填数字，不知道填多少合适；希望改成 4 个档位
low（轻思考，快答）/ medium（日常）/ high（复杂推理）/ extra（硬核/最长），插件按档位自动计算。

- 服务器配置字段 `thinkingBudget`（数字）改为 `thinkingLevel`（`low`/`medium`/`high`/`extra`），
  默认 `medium`；旧配置缺少该字段时自动回落 `medium`，无需迁移。
- `budget_tokens` 由档位换算并钳制在协议硬约束内（`>= 1024` 且 `< max_tokens`）：
  low `2048`、medium `8192`、high `16384`、extra `max_tokens - 1`（「最长」）；
  有效 `max_tokens` 以请求实际值（显式 `maxTokens` 优先）为准，且 `max_tokens <= 1024` 时
  不下发 thinking 字段以免违反约束。
- `思考模式` 的语义不变：`auto` 不传 thinking（跟随远端默认）、`enabled` 传
  `{ type: 'enabled', budget_tokens }`、`disabled` 传 `{ type: 'disabled' }`。
- 设置页「新增模型」表单：`思考预算 tokens` 输入框改为 `思考档位` 下拉框，带档位说明与悬停提示。
- 测试：`test/smoke.mjs` 新增断言——`low` → `2048`；`high` 在 `max_tokens=4096` 时被钳制为
  `4095`；`extra` → `4095`；显式 `maxTokens=1500` 时 `low` 收缩为 `1499`；`auto` 不下发
  thinking 字段。`node test/{boot,client,health,naming,reload,smoke,tunnel}.mjs` 全部通过。

## 0.1.0+23 — 新建模型不再手填上下文窗口和最大输出：插件自动读取远端 `max_model_len`

用户反馈：新建模型要手填 `max_tokens`，容易填错（填大了 vLLM 直接 400，填小了输出被截断）；
进一步要求 `contextWindow` 也不要手填——都直接从服务器模型端读取，降低配置复杂度。

- `GET /v1/models` 的 `max_model_len` 是唯一事实源：每次探测成功时 `syncModelFacts` 把每个模型
  的 `contextWindow` 与 `maxTokens`（以及服务器级 fallback）自动对齐并持久化，日志记
  `auto-set context window and max tokens ...`；只在值真的变化时写盘。
- 保存时不再读取服务器级 `maxTokens`（恒派生自第一个模型）；`/models/sync` 同步时同样自动覆盖
  这两个字段，变更列表新增 `X 最大输出 A -> B`。
- 请求级 `max_tokens` 默认取所请求模型自己的值（`resolveModel.defaultMaxTokens` 随之同步），
  不再退化为服务器级单一值；调用方显式传 `maxTokens` 时仍以显式值为准。
- 设置页「新增模型」表单：模型表「上下文窗口」「最大输出」两列改为只读展示（标题标注
  「（自动）」+ 悬停提示），删除服务器级 `maxTokens` 输入框；模型 ID 与显示名仍可编辑。
- 测试：`test/naming.mjs` 新增断言——保存时故意填错 `contextWindow/maxTokens`，普通探测后
  自动纠正为远端 `262144`；「模型名同步」把 `first/second` 对齐为 `alpha/beta` 后
  `maxTokens` 分别为 `65536/8192`；向 `beta` 发请求（不传 `maxTokens`）时上游收到 `8192`。
  `test/smoke.mjs` 新增：不传 `maxTokens` 时上游收到模型自身 `4096`。
  `node test/{boot,client,health,naming,reload,smoke,tunnel}.mjs` 全部通过。

## 0.1.0+22 — 模型选择器用颜色标出「可用 / 存在但未激活」

用户反馈（截图）：状态栏能看到 3 个远程模型，其中 `124-qwen38-FP8` 是红的（vLLM 没开）；
但在对话框的模型选择栏里，三个模型长得一模一样，只有点下去报错才知道哪个没开。希望选择时
直接按颜色判断：绿色=已激活可用，红色=存在但尚未激活。

- 不改模型目录：远程模型本来就是「服务器启用即注册 provider」，问题只是选择器没有可用性
  信号，因此这次纯前端着色——按模型目录渲染的 `data-provider-id` / `data-model-id`
  （官方 README 的样式钩子）注入一条 CSS，不替换 `conversation.input.model.label` 插槽。
  替换插槽会接管**所有** provider 的标签（插槽一旦有贡献就整体覆盖内置回退），还会顺手弄丢
  内置模型的 badge，代价远大于收益。
- 颜色规则：`GET /state` 每 5 秒刷新一次——服务器 `online` 且远端列表含该模型→绿
  （`--dsw-alias-label-success`），`offline` 或列表里没有该模型→红
  （`--dsw-alias-label-danger`）；`idle`/`checking` 暂不上色，避免刷新页面时先红一下再变绿。
- 关闭的服务器、空模型 id 直接跳过；规则用 JSON 转义属性值，模型 id 带点号/特殊字符也安全。
- 诊断：首次上色与颜色集合变化时上报 `label-colors`，`GET /dsh-remote-model/api/diag`
  的 client-log 可见 `{models, green, red}`；着色失败记 `error:label-colors`。
- 测试：`node --check client.js` 通过；`node test/{boot,client,health,reload,naming,smoke,tunnel}.mjs`
  全部通过；无后端改动，`/state` 结构未变。静态校验规则生成：online+在列表→绿、
  online 但列表缺该 id→红、offline→红、idle/checking/停用→不上色。

## 0.1.0+21 — 模型名一致性：保存时校验、探测时自动对齐、状态页一键同步

用户反馈（截图）：对话报 `The model \`model-1\` does not exist.`，而远端实际服务的是
`qwen38`；同一份「名称」在插件里有六七处副本，任何一处改错都只在调用时才炸，报错还
把责任推给 SSH/端口。

- 根因：`normalizeServer()` 会给空模型 id 造 `model-1` 占位符，`POST /servers` 只检查
  id 重复而不检查 id 是否存在、是否在远端列表里；改模型 id 的唯一界面（「新增模型」页的
  模型行）对已存在服务器不可见，于是 `model-1` 永远留在配置里。
- 保存即校验：空模型 id 直接 400（提示「填远端 /v1/models 里的 id，例如 qwen38」），
  `model-N` 占位符从源头消失；重名服务器、id 不在远端列表等以 `warnings` 返回并显示为
  橙色提醒（不再静默保存）。
- 探测即对齐（`reconcileModelId`）：远端只服务一个模型、而配置里恰好有一个对不上时，
  自动把配置的 id 改成远端真名（显示名/limits 保留），日志记
  `renamed model id on <id>: model-1 -> qwen38`；改完立即替换 provider 元数据。
- 状态页提示 + 一键同步：`GET /state` 每台服务器带 `mismatch: {missing, extra}`，
  「状态」页和「已有模型」页显示橙色横幅「模型 ID 与远端不一致：配置 X，远端实际提供 Y」，
  `POST /models/sync`（`apply:false` 为预演）按远端列表改写 id、用端点报告的
  `max_model_len` 修正上下文长度，并保留显示名/最大输出。
- 请求容错：服务器只配了一个模型时，残留的旧 id 自动映射到该模型并记日志
  （`model alias on <id>: old -> new`）；404/`does not exist` 的报错改为
  「模型名不匹配：请求的「X」在「<label>」端点不存在，远端实际提供：a, b（baseURL）」，
  不再误报为连接/密码问题。
- 删除/停用即撤销 provider：此前 `registerAdapter()` 的句柄从不释放，删掉（或停用）服务器后
  它仍然留在模型选择器里，选中就报「远程模型服务器已被删除」。现在保存时对已删除和已停用的
  条目调用该句柄（即 registry 的 disposer，会自动 emit `llm/adapters-updated`）、忘记它的
  加密密码，`GET /state` 的 `providers` 也改为按注册表实际状态返回；重新启用会重新注册。
- i18n：新增 `modelSync*`、`mismatchLine`、`mismatchHint`、`savedWithWarnings`、
  `modelAliased`、`removeOk`（zh/en）。
- 测试：新增 `test/naming.mjs`（假 vLLM：空 id 400、重复 id 400、`model-1` 自动改名并落盘、
  两模型歧义不自动改 + 预演 + 同步保留显示名与 `max_model_len`、同步后的 404 文案、
  重名 label 提醒）；`test/smoke.mjs` 新增停用/删除断言（provider 被 dispose、`/state`
  不再 advertised、重新启用会重新注册、密码被遗忘）；`node test/{smoke,health,tunnel,
  reload,boot,client,naming}.mjs` 全部通过。

## 0.1.0+20 — 「已有模型」页可重命名服务器与模型显示名

用户反馈：`124 · Qwen3.8-27B-GGUF (Q4_K_XL · llama.cpp)` 这类自动生成的名字太长，
在对话栏的模型选择器里也不好认。

- 设置页「已有模型」每行在「删除服务器」旁新增「重命名」按钮：弹窗可编辑服务器
  显示名称 + 每个模型的显示名称（zh/en 文案，空名称就地报错，不提交）。
- 宿主新增 `POST /dsh-remote-model/api/rename`：只改 `label` / `models[].name`，
  provider ID、模型 ID 与隧道都不动；保存后 `refreshProviderDisplay()` 用
  `registerAdapter()` 返回句柄的 `handle.replace()` 刷新注册时快照的
  `providerInfo()`，并 emit `llm/models-updated`，所以对话栏模型选择器的
  provider 分组名与模型名立即更新，无需重启。
- 顺带修复：`POST /servers` 整体保存时，label/models 变化也会触发同一套
  provider 元数据刷新（此前保存新名字后选择器仍是旧名）。
- 测试：`test/client.mjs` 新增 4 项重命名断言（打开弹窗/取消/空名校验/POST 载荷与成功提示）；
  `test/smoke.mjs` 新增 /rename 断言（句柄 replace、模型事件、no-op、404/400、落盘）。
  `node test/{client,smoke,reload,health,boot,tunnel}.mjs` 全部通过。

## 0.1.0+19 — 侧栏输出速率改从 dsh-context 历史记录读取实测值

用户要求：速率不再手动填写，而是从 dsh-context 插件的历史记录中读取该模型的
输出速度，显示在右侧边栏。

- 宿主新增 `readModelSpeeds(root?)`（`index.js`）：扫描 dsh-context 的概览缓存
  `~/.dsh/storages/dsh-context/overview-cache.v3/shard-*.json`，按会话记录的
  `contextTimeline.model` 聚合 `timing.speedTokens ÷ timing.speedMs`，
  得到每个模型 id 的实测 tokens/s 与会话数（加权平均）。
  环境变量 `DSH_REMOTE_MODEL_CONTEXT_STORAGE` 可覆盖目录（测试用）。
- 速率缓存 60s（`SPEED_TTL_MS`），后台 `setImmediate` 刷新，不阻塞请求；
  `GET /state` 载荷新增 `modelSpeeds: { [modelId]: { tps, sessions } }`。
- 侧栏（`client.js`）：模型速率按优先级解析 ——
  1. 模型手动配置的 `tokensPerSec`（保留，优先级最高）；
  2. 否则按模型 id（再按显示名）查 dsh-context 历史实测值。
  模型名悬停提示标明来源：「按手动配置的典型输出速率显示」或
  「实测速率：来自 dsh-context 历史记录（N 次会话，输出 token ÷ 生成耗时）」。
- 「新增模型」页「速率(token/s)」列表头悬停提示：留空时侧栏显示 dsh-context
  历史实测速率。
- i18n 新键：`speedTipManual`、`speedTipHistory`、`modelSpeedTip`（中/英）。
- 实测验证（本机真实数据）：`qwen38` 76.1 tps / 5 会话、`deepseek-flash`
  163.3 tps / 32 会话、`deepseek-v4-pro` 189.1 tps / 6 会话、`qwen4` 29.9 tps / 1 会话。
- 测试：`test/smoke.mjs` 用临时 dsh-context 分片断言聚合
  （qwen38 = 306 token ÷ 4s = 76.5 tps，2 会话）；`test/client.mjs` 断言
  手动值优先（`45 token/s`）与历史值生效（`Qwen4 … 30 token/s`，tooltip 含
  「dsh-context」与「1 次会话」）。
- 六项测试（smoke/tunnel/reload/health/client/boot）全部通过。
- 注意：dsh-context 只记录在 DSH 里实际跑过的模型，因此远程模型需要先被
  使用过至少一次（该模型在 DSH 请求头里的 model id 与本插件配置的模型 id
  一致时自动匹配）。

## 0.1.0+18 — 侧栏模型名后显示上下文长度与输出速率

用户要求：侧栏模型名（如 `Qwen3.8-27B`）后面显示该模型允许的上下文长度与典型输出速率，
格式 `上下文：***K， *** token/s`。

- 模型配置新增可选字段 `tokensPerSec`（典型输出速率，token/s）：
  - 宿主 `normalizeModel` 接受 `tokensPerSec`（正数保留一位小数，否则 0 = 不显示）。
  - 「新增模型」页模型表格新增「速率(token/s)」列（可留空）。
- 侧栏 `renderItem`：每个可用模型名后追加灰字小徽标
  `上下文：254K， 45 token/s`（`contextKText()` 把 token 数换算成 K/M，如
  260096→254K；只渲染已配置的部分：无速率则只显示上下文，两者都无则不显示）。
- i18n 新键：`modelSpeed`、`sidebarCtx`、`sidebarSpeed`、`sidebarMetaSep`（中/英）。
- 测试：`test/client.mjs` 断言 `Fake Model 上下文：254K`（仅上下文）、
  `Qwen3.8-27B 上下文：254K， 45 token/s`（上下文+速率）、速率只出现一次、灰字样式。
- 六项测试（smoke/tunnel/reload/health/client/boot）全部通过。

## 0.1.0+17 — 移除侧栏副标题

用户反馈：「远端服务器与模型状态」副标题属于无用信息，从侧栏移除。

- 删除侧栏「刷新状态」按钮下方的副标题行（`sidebarSubtitle` 中英文键、
  `styles.sidebarSub` 样式一并清除）。
- 测试：`test/client.mjs` 回归通过（无副标题断言）。
- 仅客户端改动，刷新/热重载生效。

## 0.1.0+16 — 侧栏名称与标识之间只留 1 个空格

用户要求：`yw-124-qwen:` 与 `user@192.168.1.124` 之间只留 1 个空格（此前是两个
flex span 之间的 10px gap）。

- 侧栏卡片首行合并为单个 `cardTitle` span：`名称: 标识`（中间恰好 1 个空格），
  无标识时只显示 `名称:`；标识 hover 提示保留。
- 测试：`test/client.mjs` 新增精确断言 `实验室 4090: user@192.168.1.124`（单空格）。
- 仅客户端改动，刷新/热重载生效。

## 0.1.0+15 — 侧栏连接标识字体与服务器名一致

用户要求：`user@host`（如 `user@192.168.1.124`）的字体改用与服务器名（如 `yw-124-qwen`）
完全相同的字体，取代 +14 的「加粗 mono chip」方案。

- 侧栏卡片首行：名称 span 与标识 span 现在共用 `styles.cardTitle`
  （14px / 600 / 默认 UI 字体 / 主文本色），标识保留 hover 提示（连接标识）。
- 测试：`test/client.mjs` 断言标识 span 的 `fontWeight === 600` 且 `fontSize === 14`。
- 仅客户端改动，浏览器热重载/刷新生效。

## 0.1.0+14 — 右侧栏细节微调

用户要求：(1) 底部模型列表显示配置的显示名（如 `qwen38-27B`），字体颜色与「隧道」徽标一致，并缩进 2 字符；
(2) 服务器名后加冒号；(3) 服务器名后的 `user@host` 标识加粗。

- 可用模型列表从等宽小 chip 改为与「隧道」徽标同款的文字（11.5px、加粗、状态色），
  每项缩进 `2ch`，优先显示服务器里配置的模型显示名（`modelDisplayName()`），未配置名时回退为模型 id。
- 卡片首行显示名后追加冒号（`yw-124-qwen:`）；`user@host` 标识 chip 加粗（`font-weight: 700`）。
- 测试：`test/client.mjs` 断言模型显示名（`Fake Model`/`Qwen3.8-27B`）、名称冒号、
  标识 chip 加粗、模型名徽标字体 + 2ch 缩进；仅客户端改动，刷新页面生效。

## 0.1.0+13 — 右侧栏精简与美化

用户要求：美化右侧边栏，精简文字——(1)「隧道已通」简化为「隧道」，用红/绿表示连通状态；
(2)「模型可调用 · N 个模型可用」简化为「模型数：N」；(3) 列表列出可用模型。

- 右侧栏每台服务器改为紧凑卡片：
  - 第一行：显示名 + 等宽标识 chip（`user@host` 或端点主机名）。
  - 第二行两个徽标：`● 隧道`（直连为 `● 端点`）与 `● 模型数：N`；圆点与文字使用状态色
    ——绿（`--dsw-alias-label-success`）= 隧道已通/端点在线、红（`--dsw-alias-label-danger`）= 断开/离线、
    蓝（品牌色）= 连接或检查中、灰 = 未知/已停用。
  - 第三行：可用模型列表，每个模型一个等宽 chip；没有可用模型时显示「暂无可用模型」。
- 移除右侧栏里冗长的两层状态胶囊（「隧道已通 / 端点可达 / 模型可调用」）与页脚说明，副标题精简为「远端服务器与模型状态」。
- 设置页的「状态」页保持不变（仍保留完整两层状态与详情）。
- 新增 i18n：`sidebarConnTunnel`、`sidebarConnEndpoint`、`sidebarModelCount`、`sidebarNoModels`。
- 测试：`test/client.mjs` 的右侧栏断言改为校验「隧道 / 端点」徽标、「模型数：1」×2、可用模型
  chip（`fake-model`、`qwen38`），并断言旧文案不再出现；`client` 测试通过。
- 仅客户端改动（宿主只提升 `BUILD` 号）；刷新页面即可生效。

## 0.1.0+12 — 设置页重构：状态 / 已有模型 / 新增模型 三个子页

用户要求：设置页拆成 3 个子页——(1) 只显示当前状态、不做任何设置；(2) 已有远程模型，可点「连接」连历史模型；
(3) 新增远程模型，只设置和测试 1 个新模型。

- 设置页顶部改为三个页签：**状态**、**已有模型**、**新增模型**，默认打开「状态」。
- 「状态」页只读：概览条（X/Y 台在线 · N 个模型可调用 + 刷新状态）、每台服务器的只读状态卡
  （名称、标识 chip、provider chip、两层状态、模型 chip、离线错误详情、隧道状态），底部最近日志。
  不渲染任何输入框、保存或删除按钮。
- 「已有模型」页：列出已保存服务器（名称 / 标识 / provider / 两层状态 chip），每行一个「连接」按钮
  （SSH 先建隧道再探测端点；直连直接探测），并保留删除按钮；下方是「历史连接」区块
  （单条「自动连接」+ 头部「全部自动连接」）。
- 「新增模型」页：只编辑一台新服务器（显示名、连接方式、SSH 主机/端口/用户/远端端口/密码，
  或 Base URL/API Key、思考模式/预算、最大输出、温度、模型表），底部「测试连接」与「保存并启用」；
  测试只验证连通性，保存时把这一台追加到服务器列表并生效，成功后自动切到「已有模型」页。
- 旧的「保存全部 / 新增服务器 / 单卡编辑」交互被移除（`ServerCard` 拆成只读的 `ServerStatusCard`
  与单机表单 `NewServerForm`）。
- 测试：`test/client.mjs` 改为按页签操作：状态页只读断言（无输入框、无保存全部）、页签切换、
  已有模型页连接按钮触发 `/tunnel`+`/probe`、新增模型页 `/test` 与 `/servers`（只追加 1 台），六测全绿。

## 0.1.0+11 — 历史连接：自动记录成功连接 + 一键自动连接

用户要求：自动记录和保存成功的历史连接，添加按钮，点击可自动检测和连接历史连接。

- 宿主：新增 `history.json`（与 servers.json 同目录，0600，5 秒防抖原子写，最多保留 50 条）。
  只记录**成功到达模型端点**的连接（`/test` 与自动探测成功时写入）：key、显示名、连接方式、
  SSH user@host:port 或 direct baseURL、模型列表、首次/最近成功时间、成功次数；**不保存任何密码或 API key**。
- 宿主：`GET /state` 增加 `history`；新增 `GET /history`；新增 `POST /history/connect`
  （body `{id?}`：指定 id 重连单条，省略则依次重连全部）。每条按 `serverId`（找不到再按连接特征 key）
  匹配当前服务器并调用 `probeServer(server, true)` 重新建立隧道/探测端点；
  服务器已被删除时返回「服务器已从设置中删除，需要重新添加并填写密码」，未知 id 返回 404。
- 客户端设置页：新增「历史连接」区块（概览条下方）：每条显示 显示名、连接标识、最近成功时间、
  模型数、状态 chip（已连接 / 未连接 / 服务器已删除）与「自动连接」按钮；区块头有「全部自动连接」。
  重连成功/失败给出提示并刷新状态；历史为空时提示先「测试连接」。
- 客户端右侧栏页签：头部新增「自动连接」按钮，一键恢复全部历史连接。
- 启动时加载 history.json，重启 DSH 后历史仍在。
- 测试：`test/smoke.mjs` 覆盖 写入/列表/单条重连/全部重连/未知 id 404/落盘不含密钥；
  新增 `test/boot.mjs` 覆盖重启后加载历史、服务器已删除时的可读错误；
  `test/client.mjs` 覆盖历史区块渲染与两种按钮的 POST。六测全绿。

## 0.1.0+10 — 右侧栏「远程模型」状态页签

用户要求：在右侧侧边栏增加远程服务器标签，点击后显示远端服务器的情况。

- 客户端通过可选的 `dsh-better-sidebar` 服务（`ctx.betterSidebar.registerTab`）注册只读页签
  `dsh-remote-model:servers`，标题「远程模型」，图标沿用设置页图标，order 40。
- 页签内容与设置页共用同一份状态数据（`GET /state`）：每台服务器显示
  「显示名称 + 连接标识 chip（用户名@IP / 端点 host）」以及两层状态 chip
  （服务器连通性 + 模型可调用性），顶部有「X/Y 台在线 · N 个模型可调用」式刷新按钮。
- 页签可见时每 5 秒轮询，`visible === false` 时暂停轮询；配置编辑仍在「设置 → 远程模型」。
- betterSidebar 是可选依赖：用 `ctx.get('betterSidebar')` + 最多 20 秒短轮询获取，
  不写进 inject，未安装该插件时设置页不受影响（不会 park）。
- 测试：`test/client.mjs` 增加 fake betterSidebar，断言页签注册（id/title/icon/component）、
  可见时渲染两层状态、隐藏时不发 `/state` 请求。

## 0.1.0+9 — 状态可视化 v2：身份 + 连通性 + 模型可调用性

用户要求三个关键状态在面板清晰可视化：(1) username@remote_IP，(2) 远端服务器是否连通，
(3) 远端模型是否可调用。

- 卡片标题旁新增**连接标识 chip**（等宽字体）：SSH 显示 `user@192.168.1.124`
  （非 22 端口带 `:port`），direct 显示端点 host（如 `192.168.1.124:8001`）。
- 状态横幅拆成**两层 chip**，各带彩色圆点：
  - 第一层「服务器连通」：SSH 看隧道状态（隧道已通/连接中/隧道断开+错误/隧道未建立）；
    direct 看端点探测（端点可达/不可达+错误/待检查）。
  - 第二层「模型可调用」：`模型可调用 · N 个模型可用` / `模型不可调用` + 具体错误 /
    `检查模型中…` / 待检查。
  - 右侧保留「最近检查 HH:mm:ss」。
- 两层独立显示：例如 SSH 隧道已通但 vLLM 挂了，会同时显示「隧道已通」+
  「模型不可调用: vLLM 未响应」，一眼定位问题层。
- 测试：`test/client.mjs` 增加第二台 SSH 服务器（user@192.168.1.124）用例，
  断言身份 chip、两层 chip、以及「隧道通但模型不可调用」的分层显示。

## 0.1.0+8 — 设置页状态化（GUI 迭代）

目标：远端模型可调用时，设置页一眼可见「激活/可调用」状态（用户反馈 m00942）。

- 宿主新增健康探测引擎：每 20 秒后台探测一次每台已启用服务器（`GET /v1/models`，
  12 秒超时）；保存服务器、保存密码、手动刷新、SSH 隧道断开时立即重探。
  结果（online/offline/checking、错误信息、远端模型列表、耗时、检查时间）通过
  `GET /state` 的 `health` 字段下发。
- 新增 `POST /api/probe`（`{id?}`）：强制刷新单台或全部服务器状态。
- 客户端每 5 秒轮询一次状态，每台服务器卡片顶部新增状态横幅：
  - 绿色「在线 · 可调用」+「N 个模型可用」+ 最近检查时间
  - 橙色脉动「检查中…」、红色「离线」+ 具体错误（如 `fetch failed: ECONNREFUSED`）
  - 未设置 SSH 密码 / 待检查等灰色提示
- 模型 chips：每个已登记模型显示绿点（远端检测到）或灰点「（未检测到）」；
  远端返回了未登记的模型时额外提示「远端另有未登记模型：…」——
  一眼看出 id 是否和 `--served-model-name` 对得上。
- 页面顶部汇总条：`X/Y 台在线 · N 个模型可调用`，旁边「刷新状态」按钮。
- 兼容旧宿主：没有 `health` 字段时回退到隧道状态显示，不会白屏。
- 测试：`test/client.mjs` 增加在线横幅/离线横幅/刷新按钮断言；新增 `test/health.mjs`
  离线验证探测引擎（上线、离线翻转、强制探测、无密码 SSH 的干净错误）。

## 0.1.0+7 — 修复「设置页看不到远程模型」

- 第二个根因：客户端 bundle 必须通过 `package.json` 的 `dsh.client.inject` 声明
  依赖的宿主模块（client UI 组件/slots），宿主才会组合加载；补上后设置页出现
  「远程模型」分组。
- 新增 `GET /api/diag` 诊断路由与客户端加载埋点（`POST /api/client-log`），
  用于区分「没注册 / 加载失败 / 渲染失败」三种静默失败。

## 0.1.0+6 — 修复宿主不组合客户端 bundle

- 根因：bundle 的 `package.json` exports 里漏了 `"./package.json": "./package.json"`
  条目，宿主静默跳过客户端组合（对照 dsh-plugin-remote-ssh 发现）。补上后生效。

## 0.1.0+5 及以前 — 初始实现

- 设置页 CRUD（SSH/direct 两种连接、多服务器多模型）、`ssh2` 进程内隧道 +
  断线 4 秒重连、每台服务器一个 `remote-<ID>` provider、AES-256-GCM 密码加密、
  测试连接、插件日志、`test/` 离线冒烟（client/smoke/tunnel/reload）。
