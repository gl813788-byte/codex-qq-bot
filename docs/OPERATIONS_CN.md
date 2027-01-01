# 运行、日志与故障排查

简体中文 | [English](OPERATIONS.md)

本页从部署完成后开始。首次安装、平台选择、Termux/PRoot、root 规则和中断续跑统一见[一键安装与环境方案](INSTALLATION_CN.md)；需要 Codex 代为执行并验收时见[使用 Codex 部署](DEPLOY_WITH_CODEX_CN.md)。

```bash
./一键部署.command
```

## 先区分两种 `ncc`

机器上可能存在两个同名但命令不同的控制器：

| 入口 | 用途 | 通用命令 |
| --- | --- | --- |
| `npm run ncc -- <command>` | 公共仓库自带的配置/状态辅助脚本 | `setup`、`status`、`qq`、`groups`、`session`、`session-mode`、`start`、`logs` 等 |
| 全局 `ncc` | 当前机器可能安装的 NapCat + Hub 生命周期控制器 | 先运行 `ncc help`；本机版本可能有 `all`、`connect`、`session`、`session-mode`、`stop-hub` |

公共文档中的命令优先写成 `npm run ncc -- ...`，防止部署脚本覆盖已有全局控制器。

## 启动前检查

```bash
cd /root/Codex-QQ-Bot
node --version
codex --version
git status --short --branch
npm run verify
npm run ncc -- status
```

通过标准：Node.js 20+、验证退出码 0、配置文件可读。`status` 显示 OneBot 或 Hub 不可连接时仍需继续检查，不能仅凭进程存在判断正常。

`npm run verify` 在手机上也可以放心跑：语法检查在一个进程里解析全部文件；`npm test`（`scripts/run-tests.mjs`）在 Android（Termux/PRoot）上逐个运行测试文件，否则幽灵进程限制和内存尖峰会让整个 Termux 会话被杀。其他机器按 CPU 和可用内存决定并行数。`CODEX_REMOTE_CONTACT_TEST_CONCURRENCY` 或 `npm test -- --test-concurrency=N` 可以覆盖。

## 启动方式

### 让 Codex 启动

直接告诉 Codex：

```text
请按本项目 docs/OPERATIONS_CN.md 检查并启动 Codex QQ Bot。先识别全局 ncc 和仓库 ncc 的区别，保护现有 data/runtime/config，不重置 Git。启动后实际验证 Hub、仪表盘、OneBot get_login_info、QQ channel 和错误日志；需要扫码时只让我完成扫码，之后继续连接和验收。
```

### 仓库通用入口

```bash
npm run ncc -- setup
npm run ncc -- start
```

- Linux：仓库脚本加载 `config/local.env` 后以前台 `npm start` 运行，按 `Ctrl+C` 停止。
- macOS：仓库脚本可以使用项目 launchd 启动器。
- 直接 `npm start`：不自动加载 `config/local.env`，需先在当前 shell 导出配置。

长期运行时，让 Codex复用当前机器已有的 systemd、screen、launchd 或容器方式。新增进程管理器前要说明其配置、工作目录、环境来源、日志位置和重启策略，并验证重启后状态。

### 本机全栈入口

如果 `ncc help` 明确显示本机 NapCat 控制器：

```bash
ncc status
ncc all
ncc connect
```

`ncc all` 启动 NapCat 与 Hub；QQ 扫码完成后由 Codex执行 `ncc connect`。不要把仓库辅助脚本的参数传给这个全局控制器，反之亦然。

本机全局控制器会从固定的 `NAPCAT_WORK_DIR`（默认 `/root/.local/share/napcat`）启动 QQ。这样 QQ 的相对路径缓存数据库不会再落进调用 `ncc` 时所在的仓库或 shell 目录；需要时可用环境变量改成其他持久目录。

启动时一次性检测可用物理内存、可用 CPU，以及 cgroup v1/v2 当前层级和父层级的内存/CPU 配额。预留系统余量后，估算 QQ、Hub 堆、模型/OneBot 并发、队列、图片大小和压缩尺寸预算；不会把交换空间当成预算，也不通过压力测试寻找机器的崩溃极限。`ncc resources` 可预览本机控制器的快照，`npm run ncc -- resources --json` 可查看重新检测的详细估算；`npm start` 使用同一套策略。明确设置的并发、图片、压缩尺寸和 Node 堆配置优先；`NCC_RESOURCE_PROFILE` 仍可指定 `standard`、`balanced`、`low`。已有服务沿用保存的预算，重启后再检测。不启动常驻监控。`ncc all` 先启动 Hub，再启动 QQ；若 QQ 启动失败，会清理本次新启动的 Hub。QQ 由独立 `screen` 会话托管；Xvfb 以独立会话在后台运行，不再套 `screen`。每次启动（`all`、`hub`、`napcat`）前，控制器会清理 Android 杀进程或 Hub 崩溃留下的残留：失效的 `screen` socket、没有存活 X 服务的 X11 socket/lock、`xvfb-run` 临时目录、过期 PID 文件，以及（仅在没有 Hub 运行时）遗留的单轮 Agent 进程和临时目录；`ncc cleanup` 可手动执行同样的清理。QQ 启动时带 `--no-zygote --in-process-gpu` 并把网络服务并入主进程（`NCC_QQ_PROCESS_FLAGS`，设为空值恢复 Electron 默认），QQ 由 6 个进程合并为 2 个，约省 250 MB。

### 切换 AI 引擎

Bot 可以由 Codex 或 Claude Code 驱动。在终端里执行 `npm run ncc -- start` 时会先问这次用哪个，直接回车沿用上次的选择；非交互启动（launchd、脚本）不问，直接用 `config/local.env` 里保存的值。也可以单独切换：

```bash
npm run ncc -- engine            # 查看当前引擎
npm run ncc -- engine claude     # 或 codex
npm run ncc -- claude-login      # Claude Code 登录和鉴权测试
```

已经在跑的 Hub 要重启后才会换引擎。本机全局控制器提供对应的 `ncc engine [codex|claude]` 和 `ncc claude-status`，`ncc all` / `ncc hub` 在终端里同样会先问；如果发现正在运行的 Hub 用的是另一个引擎，会问是否重启。`/api/maintenance` 的 `agent.engine` 字段显示当前 Hub 实际用的引擎。

Claude Code 默认使用本机 `claude` 的官方登录。要走中转服务，在 `~/.claude/ncc-profiles/active.env` 里写 `ANTHROPIC_BASE_URL` 和 `ANTHROPIC_AUTH_TOKEN`（或 `ANTHROPIC_API_KEY`），每轮都会重新读取，不用重启 Hub。

会话模式可从 QQ 菜单或 `ncc` 调整：

```bash
npm run ncc -- session
npm run ncc -- session-mode auto
npm run ncc -- session-mode persistent 群号
npm run ncc -- session-mode temporary private:QQ号
npm run ncc -- session-mode inherit 群号
```

支持该功能的全局控制器使用 `ncc session` / `ncc session-mode ...`。省略 scope 修改默认模式；指定群号或 `private:QQ号` 修改覆盖。运行中的 Hub 通过 `/api/qq/session-mode` 立即持久化，Hub 停止时则安全修改 `data/settings.json`，下次启动生效。

主人和 Bot 管理员可直接在 QQ 使用跨会话能力：

```text
/跨会话 列表 [筛选]
/跨会话 查看 group:群号 最近30
/跨会话 发送 private:QQ号 | 消息
```

原生 Agent 还可在一轮中选择会话焦点，之后兼容的聊天记录、记忆、知识和 QQ 工具都会作用于该目标，直到清除或切换。只允许选择 Hub 已知会话，裸数字歧义时会拒绝；真实发送要求主人/管理员明确提出。

只有主人能维护管理员：

```text
/Bot管理员
/Bot管理员 添加 QQ号
/Bot管理员 删除 QQ号
```

管理员拥有完整菜单和 Agent，但不能修改管理员列表。管理员文件请求若涉及删除重要文件、覆盖关键源码/配置/数据/凭据、损坏 `.git`、依赖或运行状态，或其他含糊且不可恢复的破坏性操作，Bot 会自行判断并拒绝。

### 按命令申请本机权限

Android 上的 QQ 轮次首次使用明确指定的工作区或只读沙箱时，Hub 通过该轮 Codex App Server 在同一沙箱运行一次 `/bin/true`。如果返回非零退出码，日志会记录一次 `agent.shell_probe`。该类型沙箱的新会话和续接会话将停用原生 Shell，继续使用可用的 QQ 工具。重启 Hub 后会重新检查。此检查不改变终端配置，不会把失败命令自动转交给本机执行。

本机命令失败时，日志用 `PROCESS_EXIT_ERROR` 和退出码表示命令异常结束，用 `PROCESS_TIMEOUT` 表示超时。命令输出只返回给本轮工具调用方。

普通回复和文件任务都保留各自的原生工作区限制。主人直接提出启动程序（例如“启动我的 cc”）、联网执行或修改项目外目录等任务时，Bot 可调用 `qq_runtime.host_command`，为这一条命令申请本机执行权限。Codex 和 Claude Code 使用同一个 Hub 入口，无需依赖关键词先进入文件任务，也不会永久放开会话沙箱。

Hub 只按本轮原始、已验证的发送者授权：主人获准执行；Bot 管理员保留项目内能力，不能获得本机提权；普通群友不能使用该入口。切换 QQ 会话、工具参数中的身份声明和主动聊天都不能授予权限。Bot 根据任务风险、目标是否清楚及已有授权决定是否先问人；没有必要的回答时不能执行，明确授权的任务无需重复确认。

命令在不加载 shell profile 的 Bash 中运行，环境不继承 Hub/provider 凭据；默认 30 秒、最多 120 秒、输出上限 64 KiB，取消或超时会终止本次命令的进程组。同一调用编号只执行一次，失败不自动重试；退出码 0 仍需结合实际状态判断任务是否完成。需要长期交互会话时复用本机已有会话管理器并检查启动结果，后台启动不代表界面已经出现在用户屏幕上。日志只记录操作者、工具和结果元数据，不记录命令、提权理由或输出。附件仍必须进入本轮 output 目录。

### 媒体组件、子代理与内存保护

看视频和听语音依赖可选组件，两套 NCC 都能查看和安装：

```bash
npm run ncc -- media            # 查看 ffmpeg、dsh-video-storyboard、sherpa-onnx、模型和 yt-dlp
npm run ncc -- media install    # 安装到 runtime/media-tools（模型按 SHA-256 校验）
npm run ncc -- media check      # 对比已装组件和最新发布版本
npm run ncc -- media update     # 安装兼容的新版本，自检失败自动回滚
npm run ncc -- media update-all # 同上，包括大版本
npm run ncc -- media uninstall  # 只删除本项目创建的媒体组件目录
```

安装会下载约 200 MB 模型并解压，属于重负载步骤：可用内存低于 1500 MB（`CODEX_REMOTE_CONTACT_MEDIA_INSTALL_MIN_MB`）时脚本会拒绝继续。手机上建议先 `ncc stop-hub` / `ncc stop-napcat` 再安装；装好后 Hub 一分钟内自动识别，不需要重启。运行时每个媒体任务、子代理和作息活动启动前都检查可用内存，不够就拒绝或推迟，更新记录为 `media.update` 日志，`/api/maintenance` 的 `media.updates` 显示状态；运行中的 Hub 来不及装的更新由两套控制器在启动 Hub 前安装（`install-media-tools.sh apply-pending`）；日志分别是 `media.tool`、`media.voice`、`agent.subagent` 和 `memory.life_activity`；可以用 `npm run ncc -- logs --category agent` 查看子代理状态变化。

每次启动 Agent CLI（QQ 回复、后台模型任务、子代理和订阅兴趣判定）还要经过同一道本机余量闸门。Android 12+ 在 Termux 拥有超过 32 个子进程时会直接杀掉整个应用，所以在 Android 上闸门会统计存活进程数（与 memguard 显示的口径相同）加上 15 秒内刚启动回合预留的进程数，并检查可用内存。如果启动后剩余进程少于 `CODEX_REMOTE_CONTACT_AGENT_PROCESS_RESERVE`，回合会排队等待：QQ 回复最多等 `CODEX_REMOTE_CONTACT_AGENT_CAPACITY_WAIT_MS`，后台任务等其三分之一，子代理至少等 5 分钟；兴趣判定不等待，直接不批准。等不到余量的回合以 `CODEX_HOST_BUSY` 失败，而不是让 QQ、Hub 和所有 Agent 一起被杀。等待会记录为 `agent.capacity` 日志；`/api/maintenance` 的 `agent.capacity` 显示闸门状态。用 adb 关闭 Android 限制后，可设置 `CODEX_REMOTE_CONTACT_AGENT_PROCESS_LIMIT=0`。

LuckyLilliaBot 使用 `modules/llbot-extensions/`。更新扩展后在空闲时重启协议端。先用 `/加好友 查询 QQ号` 只读检查。扩展会核对当前群成员，用相同来源读取验证设置和提交，遇到已有待处理申请时停止。提交后只回查好友列表和最近 50 条申请。未确认时请勿重发，先到 QQ 客户端核对。错误码 1 表示 QQ 拒绝了此次提交。可让对方从 Bot 的 QQ 名片发起申请。QQ 可能将这类记录标为状态 9（免验证添加），成功加回后仍保留该值。扩展核对发起方向和最新好友列表，只有尚未加回时才显示“免验证加回”。主人或 Bot 管理员使用 `/加好友 QQ号` 时会直接同意该记录一次，随后回查好友列表，不再另发申请。可用 `/申请 列表` 补取收到的申请，或 `/申请 同步` 一并刷新群申请。

使用 NapCat 时，主动加好友需要社交桥 v20（`/health` 的 capabilities 里有 `outgoing-friend-request-submit`）。更新 `modules/napcat-social-bridge/` 后需要按 NapCat 插件流程重新部署并重启 NapCat；重启可能要求重新扫码登录，应在空闲时由主人确认后进行。桥版本过旧时 `/加好友` 会明确回答“不支持”，不会伪报成功。社交桥接口只接受本机直连，带 `X-Forwarded-For`、`CF-Connecting-IP` 等转发头的请求一律拒绝；需要远程扫码时不要把 6099 端口整体用隧道暴露出去，应只转发 WebUI 路径并在登录后立即关闭。

## AI 手动任务中心

QQ 菜单中的 `/AI任务` 和两套 NCC 都读取同一个任务目录，并通过本机回环管理 API 执行：

```bash
npm run ncc -- ai-tasks
npm run ncc -- ai-run chat-summary 群号
npm run ncc -- ai-run scope-summary private:QQ号
npm run ncc -- ai-run style-review 群号 --force
npm run ncc -- ai-run global-persona
npm run ncc -- ai-run knowledge-review --force
npm run ncc -- ai-run all 群号 --full
npm run ncc -- ai-run all 群号 --force --background
```

支持 `chat-summary`（聊天总结与知识提取）、`scope-summary`（当前范围的人设证据/记忆总结）、`style-review`（群风格复盘）、`global-persona`（全局人设刷新）、`knowledge-review`（到期低频黑话的双模型审核）、`avatar-features`（为尚无文字特征或已更换的 QQ 头像记录特征；可选群号或 `private:QQ号` 范围只处理这些人，`--full` 最多连续处理 20 批，强制模式会重试已暂停的头像）和 `all`。QQ 中使用 `/AI任务 任务名`；`/AI任务 强制 任务名` 显式开启强制执行。

普通手动运行会跳过自动周期的“尚未到期”，但仍遵守任务本身的常规数据门槛。`--force` / “强制”还会跳过冷却与常规样本门槛；它不会绕过 QQ 主人/菜单权限、群白名单、本机回环 API 限制、并发锁、OneBot 身份或完全没有数据的保护。知识强制审核只扩大候选范围，仍严格执行“兴趣模型初筛 → 主模型终审 → 活动/内容变更保护”，绝不直接删除。任务真实调用当前 QQ 模型并使用既有任务超时；Hub 必须正在运行。

新增 `--background` 可与 `--force`、`--full` 独立组合；QQ 对应 `/AI任务 强制 后台 全部`，本机管理 API 对应 `background: true`。后台提交立即返回 HTTP 202 和任务编号，表示已受理、尚未完成；用 `/AI任务`、`ncc ai-tasks` 或 `/api/qq/ai-tasks` 的 `jobs` 查看最近执行状态，具体结果写入既有总结/记忆和日志。任务记录仅保留当前 Hub 进程最近 50 项，重启后不自动重放手动任务。

### 头像记忆

两套 NCC 都能直接操作人物头像记忆；Hub 必须正在运行，写操作同样走只限本机回环的管理 API：

```bash
npm run ncc -- avatars                                   # 数量、刷新队列和下载失败原因
npm run ncc -- avatars refresh 群号                      # 把该群出现过的人加入头像下载队列
npm run ncc -- avatars refresh --qq QQ号,QQ号 --force    # 忽略 3 天复查间隔，立即重新下载
npm run ncc -- avatars describe                          # 对所有已知人物处理一批描述
npm run ncc -- avatars describe 群号 --all               # 对一个群最多连续处理 20 批
npm run ncc -- avatars describe --qq QQ号 --force        # 需要时先下载，再重新描述
```

与 `ai-run` 一样，裸数字表示群范围；个人用 `--qq` 指定。refresh 只把下载加入单线程、间隔执行的后台队列并立即返回；describe 运行 `avatar-features` 任务，也支持 `--background`。两套菜单都有“头像识别”入口。对应 API：`GET /api/qq/avatars` 查看状态，`POST /api/qq/avatars` 提交 `{"action":"refresh","scopeId","userIds","force"}`；描述走 `POST /api/qq/ai-tasks`，`taskId: "avatar-features"`，可选 `scopeId`、`userIds`、`fullHistory`、`force` 和 `background`。

Agent 的 `qq_runtime.configure` 调用任何 AI 任务时自动采用后台提交，避免聊天轮次占住唯一模型名额并同步等待另一轮总结。两种引擎都拒绝工具内同步嵌套模型调用，错误代码为 `CODEX_NESTED_TURN_BLOCKED`；后台任务仍使用原并发限制、同任务锁、权限和任务时限。

## 周期行为的重启补做

周期性 QQ 业务按本地状态中持久化的时间戳判断，不依赖 Node.js 进程连续运行多久。Hub 启动时会立即检查自适应风格复盘和自我人格摘要/生成；QQ 通道启用时会立即检查恢复的普通兴趣周期、冷群兴趣与私聊兴趣，之后的普通轮询只负责唤醒这些墙上时间判断。

机器停机期间如果越过截止时间，恢复后只补做一轮。从磁盘恢复的普通兴趣周期即使候选消息超过正常在线的旧话题时限，也会获准执行这一次补做 judge，避免长时间停机把到期检查静默消费掉。普通 judge 期间抵达的真人活动继续留在 pending 中并进入滚动上下文；若 judge 批准，主模型仍会依据这份最新上下文启动。冷群到期后由兴趣模型在 `silent/topic/chatter` 中决定，私聊候选也会把频率先验和随机波动值交给兴趣模型作最终开关；普通接话、冷群话题/水群和主动私聊都必须通过统一的“兴趣批准 → 主模型内容”校验，缺少任一阶段就不发送。普通主动温度为 `0.65`，冷群/私聊启动温度为 `0.8`。低频黑话删除是长证据任务：兴趣模型以 `0.15` 做有界初筛，主模型读取完整证据终审，任一阶段失败都保留。聊天总结、印象/人格总结和知识提取始终由主模型完成。成功、静默、拒绝或失败等已经完成的检查，会按对应功能的成功/重试策略写入完成时间，并从完成时刻重新开始下一周期。不会逐个回放停机期间错过的所有周期，因此恢复时不会集中刷消息。`/api/state` 在 `qq.periodic` 暴露安全的调度器状态；普通群兴趣 pending cycle 持久化在 `data/qq-memory.json`。统一记忆读写和手动聊天摘要属于事件触发，没有需要补做的周期截止时间。兴趣厂商可在仪表盘或用 `/兴趣厂商 openrouter|deepseek|custom` 切换；冷群、私聊和知识初筛共用当前厂商，诊断时应同时确认厂商、模型、对应环境 key 和 `interest` 日志。

Bot 只要有一个群气泡确认送达，就会清空该群送达前的普通兴趣 pending cycle，让消息数与分钟频率只从送达后的真人消息重新开始。执行中的旧 judge 会被作废，但不会消费之后的新消息；单纯出现真人新活动不会作废一个已经批准的普通 judge。

冷群和主动私聊检查会把判定开始前的真人消息边界持久化在 `data/qq-personas.json`。没有更新的真人消息时，`no_new_human_messages` 会阻止再次调用厂商，即使冷却已结束或 Hub 已重启；Bot 发言不计入。旧状态回退使用上次检查时间。空闲会话正常保持安静时，可在 `interest` 日志检查这个原因。

## 验收

```bash
curl -fsS --max-time 3 http://127.0.0.1:3789/api/state | jq .
curl -fsS --max-time 3 http://127.0.0.1:3789/api/maintenance | jq .
curl -fsS --max-time 3 -o /dev/null -w '%{http_code} %{content_type}\n' http://127.0.0.1:3789/
curl -fsS --max-time 3 http://127.0.0.1:3000/get_login_info | jq .
```

| 检查项 | 正常标准 |
| --- | --- |
| Hub | `/api/state` 返回 HTTP 200 JSON |
| 维护状态 | `/api/maintenance` 返回 Codex、OneBot、搜索等有效状态 |
| 仪表盘 | `/` 返回 HTTP 200 HTML |
| OneBot | `/get_login_info` 返回当前 QQ 账号，不只是端口开放 |
| QQ 通道 | `channels.qq` 已启用，owner 与群白名单正确 |
| 日志 | 没有未解释的 fatal/error 启动失败 |

## OneBot 连接

默认地址：

```text
OneBot API:      http://127.0.0.1:3000
反向 HTTP 回调: http://127.0.0.1:3789/api/onebot/event
```

- 在协议端（LuckyLilliaBot、NapCat 或其他 OneBot 11 实现）中启用 OneBot HTTP API 和反向 HTTP 上报。LuckyLilliaBot 9 用启动参数配置，例如 `--plugin @luckylillia-dev/plugin-onebot11 --onebot-http-host=127.0.0.1 --onebot-http-port=3000 --onebot-http-post-url=http://127.0.0.1:3789/api/onebot/event`；见 `modules/qq-llbot/README.md`。
- Hub 会识别应答的协议端（`get_version_info`），通过内部 QQ 平台 API 适配；`/api/maintenance` 的 `oneBot.platform` 显示当前后端和它不支持的操作。只有需要固定后端时才设置 `CODEX_REMOTE_CONTACT_QQ_PLATFORM`。
- 若设置 access token，Hub 的 `ONEBOT_ACCESS_TOKEN` 或 `CODEX_REMOTE_CONTACT_ONEBOT_TOKEN` 必须使用相同值。
- Hub 没有 token 时只接受真实回环连接；容器跨网络命名空间时应配置 token 和明确地址，不能关闭校验。
- 扫码完成后必须重新检查 `/get_login_info`，再启用/连接 QQ 通道。

Hub 比 QQ 协议端先启动。首次连接时，端口拒绝连接或发生临时网络错误，仪表盘会显示“正在连接 QQ”，`/api/maintenance` 返回 `oneBot.starting=true`、`ok=false`。Hub 每 3 秒自动复查，最多等到启动后 45 秒。首次上线后不再使用这个等待期。超时或连接重置时，只读检查会再试一次。明确离线、账号无效、认证失败都会立即报告异常。

本项目的 LLBot 扩展通过 `get_remote_contact_status` 读取当前在线状态、账号和协议端保存的昵称，避免每次检查都联网查昵称。外部修改的昵称可能稍后才同步。全局控制器可以用 `node "$HUB_DIR/scripts/onebot-status.mjs" --wait=45` 等待就绪，传入与 Hub 相同的 `ONEBOT_API_BASE`、`CODEX_REMOTE_CONTACT_QQ_PLATFORM` 和访问令牌环境变量。加 `--details` 查看登录账号和版本。若 QQ 提示身份验证失败，需在 LLBot 重新登录。

不同 PRoot 会话可能看不到同一个 screen 套接字或工作目录。本机控制器会核对 Node 入口、父进程 screen 启动参数和项目路径。停止 Hub 后，应确认其 API 已不再监听。

### 本机 LLBot 自动更新

仅在全局 `ncc help` 列出 `llbot-update` 时使用。控制器通过 `CODEX_REMOTE_CONTACT_LLBOT_UPDATE_CONTROLLER` 接入 Hub 定时任务。首次使用执行 `ncc llbot-update on`，关闭用 `off`。用 `ncc llbot-update status` 查看版本、上次检查、待更新项目和回滚目录。`check` 只查版本，`apply` 立即尝试安装，仍会检查账号和回复队列。

Hub 启动五分钟后开始调度。控制器每六小时查询一次官方 GitHub 发布页和 CNB 仓库，按本机时间 03:00–06:00 在空闲时安装同一大版本的正式版。资源不足、正在回复、账号离线等情况会推迟安装。跨大版本、依赖清单变化、SDK 不兼容或文件校验失败时保留原版，检查状态中的 `reason`。安装期间只重启 LLBot。若原账号、插件或 OneBot 未通过验收，控制器恢复旧程序，并暂停自动安装这组失败版本。会话、配置、内置 Node 和自定义插件留在原处。

这个控制器使用 `scripts/llbot/update.py`，适用于本机 ARM64 glibc、Python 3.12、单实例纯协议部署。升级前后用 `python3 -B -m unittest discover -s scripts/llbot` 测试切换与回滚。排查反复断线时先对照 NTQQ 插件和核心更新日志。若签名请求失败后卡在取码，确认账号匹配且授权有效，可在本机 WebUI 选择原账号快捷登录。不要删除会话。

全局控制器由部署方提供。要接入自己的 Bash 控制器，先把其绝对路径保存为 `CONTROLLER`，用 `CODEX_REMOTE_CONTACT_QQ_PLATFORM=llbot` 和 `CODEX_REMOTE_CONTACT_LLBOT_UPDATE_CONTROLLER="$CONTROLLER"` 启动 Hub。控制器要支持 `llbot`、`stop-llbot`，并在 `case "$1" in` 中加入以下分支。

```bash
llbot-update)
  [ "$QQ_BACKEND" = llbot ] || exit 1
  exec env -i HOME="$HOME" PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 TERM=xterm-256color \
    python3 -I -B "$HUB_DIR/scripts/llbot/update.py" "${2:-status}" \
    "$LLBOT_DIR" "$HUB_BASE" "$LLBOT_WEBUI_PORT" "$CONTROLLER"
  ;;
```

`HUB_DIR` 指向仓库，`LLBOT_DIR` 指向安装目录，`HUB_BASE` 使用回环地址（如 `http://127.0.0.1:3789`），`LLBOT_WEBUI_PORT` 是本机管理端口。定时调用 `llbot-update auto` 时，标准输出只写更新器返回的 JSON。启动 LLBot 前，若存在 `$LLBOT_DIR/plugin-backups/ncc/switch.json` 且 `${NCC_LLBOT_SWITCHING:-}` 不为 `1`，先确认 LLBot 已停止，再执行 `"$CONTROLLER" llbot-update recover`。恢复失败或仍有实例运行时中止启动。

## 日志

默认文件：`runtime/logs/hub.jsonl`，自动轮转。启动资源档位决定单文件大小和保留份数：标准档 5 MiB × 8、均衡档 3 MiB × 8、低内存档 2 MiB × 6；显式设置的 `CODEX_REMOTE_CONTACT_LOG_MAX_BYTES`/`LOG_MAX_FILES` 优先。读取按固定大小分块进行，保留份数只占磁盘，不占 Hub 堆内存。

仓库日志查看器：

```bash
npm run ncc -- logs --tail 80
npm run ncc -- logs --errors --since 30m --summary
npm run ncc -- logs --category interest --group 群号 --tail 100
npm run ncc -- logs --category search --verbose --tail 100
npm run ncc -- logs --category agent --engine claude --tail 100
npm run ncc -- logs --trace TRACE_ID --all
npm run ncc -- logs --scope private:QQ号 --operation session
npm run ncc -- logs --operation agent.tool --slow 1000 --summary
npm run ncc -- logs -f
```

`npm run ncc -- logs --help` 列出全部选项。终端查看器和 Dashboard 从同一张表（`src/log-presentation.js`）读取字段名、取值翻译和各分类的关键字段，同一个字段在任何地方都是同一个中文名。两者都通过 `src/log-reader.js` 从最新的轮转文件开始逐块倒序读取，先过滤再取最后 N 条，所以 `--errors`、`--category agent` 这类稀疏筛选能看到保留期内的全部历史，而不是每个文件末尾的一段；读取内存只占一个固定大小的块。

交互终端默认使用卡片布局：日期变化时插入日期分隔线；每条首行为 `时间 级别符号 级别 分类 消息 [引擎] [#链路] [耗时]`，字段在下方按终端宽度换行，左侧竖线按链路着色，同一条回复流程的多行颜色一致；带发送者和内容的日志单独一行显示 `昵称 (QQ)：内容`，CQ 码折叠成 `[图片 动画表情]`、`@QQ号` 这样的短标记。输出到管道或文件时默认每条一行（`时间 级别 分类 [引擎] [链路] 消息`，级别和分类按显示宽度对齐，后接用 ` · ` 分隔的 `标签：值`），方便 grep；`--pretty`/`--oneline` 可强制任一布局，`--width N` 指定换行宽度。耗时和其它毫秒字段统一显示为 `ms`/`s`/`m`，ISO 时间显示为本地 `月-日 时:分:秒`，截断统一用 `…`。默认先显示关键字段，再显示其余字段，但省略值为 否/0/空 的次要字段；`--verbose` 连这些字段也显示，`--compact` 只保留关键字段。未知参数或取值会以退出码 2 结束，并给出列出可选值的中文错误。语义记忆层几乎每条消息都会重新同步，`memory.semantic_sync` 只在某一层的条数或结果变化时记录，避免重复条目挤占轮转空间。

全局本机控制器支持哪些过滤参数以 `ncc help` 为准。也可读取 API：

```bash
curl -fsS 'http://127.0.0.1:3789/api/logs?limit=100&level=error,warn' | jq .
curl -fsS 'http://127.0.0.1:3789/api/logs?category=interest&group=群号' | jq .
curl -fsS 'http://127.0.0.1:3789/api/logs?scope=private:QQ号&operation=session' | jq .
```

常用分类：`system`、`web`、`onebot`、`qq`、`agent`、`search`、`interest`、`learning`、`memory` 和 `lifecycle`。`agent`（智能体）同时覆盖两个引擎；加 `--engine codex` 或 `--engine claude`（API 用 `engine=`）只看其中一个。本次改动前写在 `codex` 分类下的旧条目仍能被 `--category agent` 匹配，并按智能体条目展示。新日志使用兼容旧条目的 schema v3；Agent 轮次/工具、跨会话发送、好友/加群、管理员变更和设置落盘统一带 `operation`、`outcome`、操作者角色/QQ、来源/目标会话、工具名、耗时和错误代码。动态工具参数及跨会话消息正文不会写日志。优先按 trace 追踪一条完整回复，再用 `--scope` 或 `--operation` 缩小跨会话与工具范围；摘要会额外统计操作和结果。融合追问使用 `qq` 分类，中文彩色标题依次显示进入可重置的 5 秒缓冲、引导进活跃 turn、引导失败后截断并开始替代回答，以及旧草稿完成后在发送前直接开启替代轮次。Bot 回复后的连续对话合批另用 `interest.follow_up_batch` 串起入队、达到自适应条数上限后续等 5 秒静默、冻结、唯一一次兴趣判定、关闭与失败。标点/功能短语统计只在高频候选集合变化，或群/成员每累计 25 条文字到达新检查点时写一条低噪声 `learning.language_statistics`；日志只含有界次数和比例，不复制聊天正文，也不制造含义。模型风格复盘、范围总结、黑话知识融合和深刻人物统一记忆分别使用 `learning.style_review`、`memory.scope_summary`、`memory.knowledge_update`、`memory.person_promotion`，同一链路可直接看到语言规则数、黑话更新数和人物提升数。原生 Agent commentary 与 plan 更新仍会以有界、标明引擎的 `agent` debug 诊断记录；安全 commentary 还会在 `qq` 分类产生 `QQ task progress delivered` 或失败记录。若 `agent` 诊断里的 commentary 是完整 QQ Schema JSON，Hub 会先精确校验并只提取无附件回复的可见 `text`/`bubbles`，原始 JSON 本身不会进入 QQ；已删除的文字进度/预算协议也不会制造控制轮。生命周期还会显示成功/失败气泡数；失败回执为下一轮主模型保留时会另记一条 QQ 警告。

仪表盘不再把所有功能堆在同一页，而是分成总览、通道、行为、记忆、知识、日志和设置七个视图。顶栏、侧栏和总览的引擎卡片始终标出当前引擎（Codex 或 Claude Code），并显示它的模型、思考强度、CLI 版本、连接方式、最近一次运行和队列；只有 Codex 才显示用量窗口。5 小时和 7 天窗口来自 App Server 协议：每轮 Codex 对话都会更新；Hub 手上没有 5 分钟内的数据时，会启动一次短命的 `codex app-server` 读取（约 2 秒，不跑模型，有对话正在推送时跳过；仪表盘手动刷新最快 1 分钟可再读一次）。旧版 CLI 回退到 rollout 文件和日志数据库。通道页只处理连接、白名单和联系人；智能行为页显示并持久化 Bot 增强、联网、主动兴趣、模型厂商与判定参数，同时提供当前厂商 key、搜索 provider、安全下载模式、活动生成和待回复数量等安全诊断信息。行为状态采用独立双列流，较长的人设卡不会在另一列制造大片空白；窄屏恢复为自然单列顺序。

轮询渲染会区分服务端状态与本地交互状态：旧的轮询结果不会覆盖正在操作的开关、进行中的群/记忆/网络操作、已经修改的 Bot 设置表单，以及记忆分组和自动适应详情的展开/收起状态。刷新恢复只在当前浏览器标签页的会话内生效，覆盖 Bot 设置与群 ID 草稿、记忆浏览上下文、自动适应详情展开状态和日志控件/位置，不会跨标签页同步草稿。Bot 设置保存失败会保留草稿供重试，保存成功则清除草稿。

网页日志视图每秒拉取一次完整结构化条目，按时间正序追加并默认跟随最新位置，日期变化时插入吸顶的日期分隔条。级别、分类、引擎、错误、结果和耗时分别着色，trace 标签按链路取色，同一回复流程的条目颜色一致。折叠的每条日志在消息下方用小标签显示关键字段（发送者与内容、结果、原因、群、耗时等，跳过 否/0 之类的空值），API 以 `highlights` 返回这些字段；点击展开即可看到全部 `details` 字段，也可以打开“展开详情”一次展开全部；可暂停实时刷新、关闭自动跟随、调整显示条数、按级别/模块/引擎/关键词/耗时筛选，并在展开后查看原始 JSON。页面隐藏时实时请求自动暂停。

交互终端同样按级别、分类、trace、结果/错误和耗时使用稳定的独立颜色；`--color` 可在非 TTY 输出中强制启用，`--plain` 关闭颜色，`--json` 保留机器可读原始字段。中文查看器和中文仪表盘为全部固定结构化事件统一显示中文事件名，并递归中文化启动自动学习快照、语言候选等嵌套详情；稳定的原始英文事件名仍保留在 JSON 的 `message`，API 同时提供 `messageZh` 与 `detailsZh`。人类可读输出会把多行字段压成单行。Agent 和兴趣模型的具体输出以 `debug` 级别保存并注明引擎与模型，最长 4000 字符并经过日志密钥脱敏；完整输入提示词和删除申请聊天证据不会被再次复制到日志中，Codex 子进程错误也只保留提炼后的诊断行。

### Codex 长期会话兼容性

默认的 MCP 传输下，`thread/resume` 拉起本轮 MCP 服务时 Codex 会重新列出 QQ 工具，所以工具列表、权限对应的工具集合或 Schema 变化不再强制新建线程；所有 MCP 工具目录共用一个传输指纹。配置的回复方式属于这个指纹，因为发言工具改变了整个线程的回复方式：在 `tool` 和 `final` 之间切换 `CODEX_REMOTE_CONTACT_QQ_REPLY_DELIVERY`（包括这次改动后的第一次启动）会让每个长期线程替换一次，而单个没有工具的轮次不会替换线程。使用 `CODEX_REMOTE_CONTACT_AGENT_TOOL_TRANSPORT=dynamic` 时，Codex 0.158 起恢复线程会沿用原先的动态工具，因此 Hub 保存完整的工具定义指纹，变化时用完整当前上下文新建线程。切换传输方式以及没有指纹的旧映射，会在下一次回复时替换一次；QQ 记忆、人格、权限和原 Codex 历史均保留。App Server 升级后，要同时验证传输不变时的续接和这一次性替换。

用 `qq_chat.send` 说话时，每条消息记为 `QQ chat message sent`（`reply.send_tool`，带送达/部分送达/失败条数和简短预览）；一轮既没发消息、也没选择沉默就结束时记为 `QQ agent ended its turn without sending a message`（结果 `no-message`）。生命周期日志用 `toolDelivered` 和 `toolSendCount` 标出这类回复。

工具调用的日志要一眼看出 Bot 干了什么。每次 QQ 工具调用记为信息级 `QQ native Agent tool completed`（`agent.tool`），引擎自己执行的工具（Codex 的 Shell 命令、改文件、联网搜索、生图；Claude Code 的 Read/Grep/Glob/Write/Edit/Bash/WebSearch/ToolSearch）记为 `Agent native tool completed`（`agent.native_tool`）；两者都带 `activity`（“做了什么”，如 `qq_chat.send 发消息「…」`、`Read 读文件 src/server.js 40 行`）和 `activityResult`（如 `已送达 2 条`、`退出码 0`、`失败：…`）。每轮的 `… turn finished`/`failed` 日志附上 `toolSteps`（`ToolSearch → qq_sticker.manage → qq_chat.send ×2`）和 `toolCallCount`；完成的轮次还带 `usageInput`、`usageCachedInput`、`usageOutput`（token 数；字段名避开 token 一词，因为日志脱敏会把它当成密钥）和 `cacheHitPercent`（输入中由服务商提示词缓存命中的比例；Codex 按本轮线程累计的增量算，Claude 按缓存读取占输入、缓存读取与写入之和算）。卡片布局把它单独显示成一行 `▶ … → 结果`（失败时为红色），工具步骤显示成 `工具 N 次：…`；这些记录在 `--compact` 下也会显示，面板则把它作为该行的第一个标签。摘要里永远不会出现 `qq_runtime.host_command` 的命令内容或输出、聊天记录/历史归档/记忆的搜索词、语言习惯的词条或人设取值；Claude Bash 失败时也不回显输出。原始工具参数不会离开分发器。OneBot 断开期间，全局人设刷新的推迟日志每次状态变化记一条，之后最多每十分钟一条。

引擎通过 Codex 画图时，每张图记为 `Codex drawing finished`（`agent.codex_drawing`，结果 `drawn`/`no-image`，带图片数、参考图数和耗时）。`/api/maintenance` 的 `agent.drawing` 显示 `native`、`codex` 或 `null`。

每个 Codex QQ 轮次会在 `codex app-server` 旁边多起一个短命的 Node 进程（MCP 桥），它只持有本轮 socket 路径和工具列表，随轮次结束退出。

## 安全重启 Hub

1. 查看 `/api/state`、仪表盘和最近 `lifecycle` 日志，确认没有需要保留的生成任务。
2. 只停止 Hub，不要为了前端或代码改动顺带结束 QQ/NapCat。
3. 使用当前机器原有的进程管理方式启动 Hub。
4. 重复执行 Hub、仪表盘、OneBot、QQ 通道与错误日志验收。

本机全局控制器支持时：

```bash
ncc stop-hub
ncc hub
ncc status
```

公共仓库 Linux 前台运行则按 `Ctrl+C`，再执行 `npm run ncc -- start`。

## 安全升级

让 Codex执行：

```text
请安全升级当前 Codex QQ Bot。先检查 Git 工作区、运行中的回复、data/runtime、数据库和本地环境文件；禁止 reset、clean 或覆盖本地改动。工作区允许时只做 fast-forward 更新。安装依赖并运行 npm run verify，使用现有进程管理方式只重启 Hub，然后验收 /api/state、仪表盘、OneBot、QQ channel 和错误日志。失败时保留用户数据并明确恢复或阻塞状态。
```

人工检查顺序：

```bash
git status --short --branch
git remote -v
git pull --ff-only
npm install
npm run verify
```

有本地改动时不要直接 `git pull`，先让 Codex评估冲突和更新方式。

## 常见故障

| 现象 | 常见原因 | 检查与处理 |
| --- | --- | --- |
| `3789` 不监听 | Hub 未启动、语法/配置错误、端口冲突 | `npm run verify`，看 `system` 日志和 `ss -ltnp | rg ':3789'` |
| 仪表盘 API 正常但页面 404/旧内容 | 资源未注册或运行进程仍缓存旧资源 | 检查 `src/dashboard-assets.js` 与 `modules/mac-client/Resources`，只重启 Hub |
| NapCat WebUI 可用但 `3000` 不通 | QQ 未登录或 OneBot HTTP 配置未加载 | 查看 WebUI/QQ 扫码状态和 NapCat 日志，登录后 `ncc connect` |
| `get_login_info` 401/403 | token 不一致 | 对齐 OneBot 与 Hub token，避免打印真实值 |
| QQ 通道 false | OneBot 未连接、通道未启用或设置未保存 | 检查 `/api/state`、`data/settings.json` 和 `ncc connect` |
| 白名单群不回复 | 群号不在 allowlist、未 @/回复 Bot、用户被 ban | 检查 state、`qq`/`onebot` 日志和权限 |
| Codex 回复失败 | 未登录、CLI 路径/模型不可用、队列满 | `codex --version`、登录状态、maintenance、`codex` 日志 |
| 看图时出现 `CODEX_APP_SERVER_OUTPUT_LIMIT` | App Server 在多种协议事件中重复回传工具图片的 base64，耗尽普通输出的 8 MiB 预算 | 确认 Hub 已加载当前代码：本轮实际提供的图片数据 URL 单独计入每次工具结果最多四次回传的预算。文字、未知图片和未完成协议帧仍受限，重复调用编号不会补充预算。验证后只重启 Hub。 |
| 主动兴趣不回复 | 周期为空、judge 关闭/失败、兴趣不足、结果过时 | `interest` 日志、当前厂商对应 key、模型参数和群活跃状态 |
| QQ 图片提示 `URL_PRIVATE_ADDRESS` 且解析到 `198.18/15` | 代理软件使用 Fake-IP DNS，严格下载模式按保留地址拦截 | 保持私网保护，设置 `CODEX_REMOTE_CONTACT_SAFE_FETCH_MODE=proxy-compatible` 后只重启 Hub；字面私网 IP 和其他保留地址仍会拒绝 |
| 无关文字回复出现 `image download returned HTTP 400` | 持久化的附带上下文图片保留了已过期的腾讯下载地址 | 当前/明确引用图片仍可用；附带上下文图片会排除超过两小时或无时间戳的引用，确认运行中的 Hub 已加载当前源码 |
| `/申请` 显示成功但 QQ 没变化，或 Hub 重启后普通好友申请消失 | NapCat 标准好友审批动作会在原生审批 Promise 完成前返回，而公开 API 又不能列出普通好友申请 | 部署收到申请桥 v19，并确认 `/health` 包含四项 `incoming-*-request-*` 能力。之后 `/申请 同步` 会经回环桥恢复普通/可疑好友申请及群申请。好友审批只调用一次并等待原生结果，且必须由好友列表、群列表或待处理状态确认变化后才报成功；传输结果不明时不会再经 OneBot 重复写入。可疑好友申请不能可靠拒绝。 |
| 联网失败 | key、provider、网络或超时 | `/api/maintenance` 的 provider attempts，`search` 日志 |
| `ncc` 命令不认识参数 | 调用了另一套同名控制器 | `command -v ncc`、`readlink -f`、`ncc help`；仓库命令改用 `npm run ncc --` |
| dead screen session | 异常退出留下 socket | 确认没有活进程后 `screen -wipe`，再启动 |

## 临时公网访问

设置页提供一个默认关闭的**公网临时访问**开关，底层使用 [Cloudflare Quick Tunnels](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/)。它保持 Hub 监听 `127.0.0.1`，只启动一个本地 `cloudflared` 子进程转发到 `http://127.0.0.1:3789`。

开启前，按 Cloudflare 对应平台说明安装 `cloudflared`，并确保 Hub 继承的 PATH 能找到它。仪表盘不会自动安装或下载依赖。命令缺失、启动失败或在超时内没有返回地址时，API 会明确报错，并且不会保留公网地址。

开启后：

1. 若尚无管理 token，Hub 会自动创建并持久化一个。
2. 仪表盘显示当前随机的 `https://*.trycloudflare.com` 地址；重启或重新开启后地址可能变化。
3. 把地址和 token 分开发给可信访问者；访问者在仪表盘提示框中输入 token，token 只保存在该浏览器标签页。
4. 所有非回环管理 API 仍必须携带 token；同源 CORS 只放行当前精确的隧道 Host。
5. 只有从回环地址加载的本机页面才能启停隧道或读取 token；关闭开关会终止子进程。

开关的期望状态会持久化，因此开启状态下重启 Hub 会重新创建隧道。Quick Tunnel 只适合临时开发/测试，不应作为长期生产暴露方案。需要稳定公网服务时，应使用受管的命名隧道，或带独立身份认证、限速与监控的 TLS 反向代理。

## 局域网访问

默认只使用 `127.0.0.1`。只有用户明确要求时才开启：

1. 通过本机仪表盘开启 LAN，或设置明确的 host、`ALLOW_REMOTE=1` 和随机 API token。
2. 限制 CORS，不使用无 token 的 `*`。
3. 防火墙只放行需要的局域网段，代理/VPN 对私网地址使用直连。
4. 从另一设备验证页面与带 token API；确认 token 没有进入 Git、日志或截图。
5. 长期公网访问应使用受管命名隧道，或带 TLS、访问控制和限速的反向代理，不要把 Hub 直接绑定到公网。
