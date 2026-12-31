# QQ / OneBot Transport / QQ 与 OneBot 传输

The Hub talks to any OneBot 11 HTTP protocol side through its internal QQ platform API (`src/infrastructure/qq-platform/`). LuckyLilliaBot (LLBot) and NapCat have dedicated backends; other implementations use the standard-actions backend. This repository includes neither QQ nor protocol-side binaries.

Hub 通过内部 QQ 平台 API（`src/infrastructure/qq-platform/`）对接任意 OneBot 11 HTTP 协议端。LuckyLilliaBot（LLBot）和 NapCat 有专门的后端，其他实现走只用标准动作的后端。仓库不包含 QQ 或协议端二进制。

## Connection / 连接

```text
OneBot API:          http://127.0.0.1:3000
Reverse HTTP target: http://127.0.0.1:3789/api/onebot/event
```

```bash
export ONEBOT_API_BASE=http://127.0.0.1:3000
# Optional. With a token, the Hub accepts events carrying it as a bearer token
# or as the OneBot 11 X-Signature HMAC that LLBot sends.
export ONEBOT_ACCESS_TOKEN=use-the-same-token-on-both-sides
# Optional: auto (default) detects the backend from get_version_info.
export CODEX_REMOTE_CONTACT_QQ_PLATFORM=auto
```

## LuckyLilliaBot 9 (headless)

LLBot 9 is a plugin host. Its pure-protocol mode (`--ntqq-mode=direct`) needs no QQ client and no X server, which suits small Linux hosts. It needs an Auth Token from https://auth.luckylillia.com, provided through its WebUI, the `AUTH_TOKEN` environment variable, or `bin/llbot/data/plugin-data/@luckylillia-dev+plugin-nt-protocol/auth_token.txt` (create it after the first start: first-start data migration resets that directory). Keep the token out of this repository.

LLBot 9 是插件宿主。纯协议模式（`--ntqq-mode=direct`）不需要 QQ 客户端和 X 服务，适合小型 Linux 主机。它需要从 https://auth.luckylillia.com 获取 Auth Token，可在 WebUI 填写、用环境变量 `AUTH_TOKEN`，或写入 `bin/llbot/data/plugin-data/@luckylillia-dev+plugin-nt-protocol/auth_token.txt`（首次启动后再写：首次启动的数据迁移会重置这个目录）。Token 不要放进本仓库。

```bash
# Unpack LuckyLillia-CLI-linux-<arch>.zip from the LuckyLilliaBot releases, then:
env -i HOME="$HOME" PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 \
  LLBOT_WEBUI_HOST=127.0.0.1 \
  ./LuckyLillia \
  --plugin @luckylillia-dev/plugin-nt-protocol \
  --plugin @luckylillia-dev/plugin-onebot11 \
  --ntqq-mode=direct --ntqq-account=<bot QQ> \
  --onebot-http-host=127.0.0.1 --onebot-http-port=3000 \
  --onebot-http-post-url=http://127.0.0.1:3789/api/onebot/event
```

- The first start downloads Node.js 24 and the plugins; the flags are saved in LLBot's own config. The login QR code is printed in the terminal and saved as `login-qrcode.png` under the instance's plugin data.
  首次启动会下载 Node.js 24 和插件，参数会保存进 LLBot 自己的配置。登录二维码打印在终端，并保存为实例插件数据下的 `login-qrcode.png`。
- `env -i` keeps Hub secrets and stray `ONEBOT_*`/`NTQQ_*` variables away from the protocol side; the WebUI stays on loopback (port 3080).
  `env -i` 防止 Hub 的密钥和多余的 `ONEBOT_*`/`NTQQ_*` 变量进入协议端；WebUI 只监听回环（端口 3080）。
- For PRoot or chroot environments without `/proc/self/ns/pid`, use core 9.2.1 or later. For repeated signing interruptions on session restore, check NTQQ 1.3.1 or later and its SDK requirements. See [operations](../../docs/OPERATIONS.md#local-llbot-automatic-updates).
  PRoot 或 chroot 缺少 `/proc/self/ns/pid` 时使用 9.2.1 或更高版本的核心。恢复会话时反复出现签名中断，先核对 NTQQ 1.3.1 及以上版本和对应的 SDK 要求。见[本机自动更新](../../docs/OPERATIONS_CN.md#本机-llbot-自动更新)。
- LLBot lacks a few actions the Hub uses; this repository's LLBot plugin `modules/llbot-extensions/` adds them: `get_mini_app_ark` (signed Bilibili/Weibo cards), `add_custom_face` (sticker favorites), `get_friend_requests` (pending ordinary friend requests), and experimental `send_friend_request` / `join_group_request` (QQ's legacy JCE requests; QQ may refuse them, and failures are reported as failures). Copy the directory to `bin/llbot/data/plugins/codex-remote-contact/` and add `--plugin luckylillia-plugin-codex-remote-contact` to the start flags. Without it those features answer "unsupported". Labels on favorite stickers stay unavailable; contact cards use LLBot's native `contact` segment.
  LLBot 缺少 Hub 用到的几个动作，由本仓库的 LLBot 插件 `modules/llbot-extensions/` 补上：`get_mini_app_ark`（签名的 B站/微博卡片）、`add_custom_face`（收藏表情）、`get_friend_requests`（待处理的普通好友申请），以及实验性的 `send_friend_request` / `join_group_request`（QQ 旧版 JCE 请求，QQ 可能拒绝，失败会如实报告）。把这个目录复制到 `bin/llbot/data/plugins/codex-remote-contact/`，并在启动参数里加 `--plugin luckylillia-plugin-codex-remote-contact`。不装插件时这些功能回答“不支持”。收藏表情的标签仍不可用；名片使用 LLBot 原生的 `contact` 消息段。
- The same extension adds `get_remote_contact_status` for local online and login checks. It never refreshes the nickname over the network. Restart LLBot once after deploying the extension.
  该扩展还提供 `get_remote_contact_status`，从协议端读取在线状态和身份，检查时无需联网刷新昵称。部署扩展后重启一次 LLBot。

If the launcher should open a manually installed LLBot app on macOS, place it at `modules/qq-llbot/LLBot.app`. That path is optional and ignored by Linux deployments.

如果 macOS 启动器需要打开手动安装的 LLBot App，可放在 `modules/qq-llbot/LLBot.app`；Linux 部署不依赖该路径。

## Logic boundary / 逻辑边界

- `src/infrastructure/qq-platform/`: every outgoing request; one backend per protocol side / 所有出站请求；每个协议端一个后端。
- `src/channels/qq/onebot-event.js`: untrusted event normalization and deduplication / 不可信事件归一化与去重。
- `src/server.js`: authenticated webhook wiring and legacy routing / 认证 Webhook 接线与待拆分路由。
- `src/qq-command-router.js`: slash commands and permissions / 斜杠指令与权限。
- `src/qq-enhancer/`: media and proactive-interest enhancements / 媒体与主动兴趣增强。

Group messages are allowlist-gated. Ordinary chat is mention/reply-driven; recognized commands and separately judged proactive-interest paths are the controlled exceptions. Owner trust is derived only after transport authentication.

群消息受白名单限制；普通对话由 @/回复触发，已识别指令和独立判定的主动兴趣是受控例外。主人身份只能在传输认证后确定。

## Verification / 验证

```bash
curl -fsS http://127.0.0.1:3000/get_login_info | jq .
curl -fsS http://127.0.0.1:3000/get_version_info | jq .data
curl -fsS http://127.0.0.1:3789/api/maintenance | jq '.oneBot.platform'
curl -fsS http://127.0.0.1:3789/api/state | jq '.channels.qq, .qq.allowedGroups'
npm run verify
```

An open port is not enough: `/get_login_info` must return the logged-in account, other actions must not answer "not logged in", and Hub state must show the intended owner and allowlist.

端口开放不代表连接完成；必须确认登录账号、其他动作不再报“未登录”，以及 Hub 中的主人和群白名单。
