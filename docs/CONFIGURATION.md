# Configuration Reference

[简体中文](CONFIGURATION_CN.md) | English

The project separates persistent user settings from secrets and process startup parameters. When deploying or editing configuration, let Codex inspect the machine and merge individual fields instead of replacing whole files.

## Sources and precedence

```text
process environment
    -> normalized startup defaults in src/config/environment.js
    -> persisted fields overridden by data/settings.json
    -> runtime changes saved atomically by the dashboard or QQ commands
```

- `npm run ncc -- start` sources `config/local.env` first.
- A direct `npm start` does not load that file; it only inherits the current process environment.
- A machine-specific global `ncc` may instead use `/root/.napcat-codex-control.env` and `/root/.codex/ncc-profiles/active.env`. Run `ncc help` before assuming its command surface.
- `data/settings.json` overrides corresponding startup defaults such as models, allowlists and proactive-reply switches.
- Keep OneBot, management API, OpenRouter and Tavily secrets in an untracked environment file.

## Files

| File | Purpose | Commit? |
| --- | --- | --- |
| `config/settings.example.json` | Persistent schema and example | Yes |
| `data/settings.json` | This machine's settings, permissions and network state | No |
| `config/local.env` | Environment and secrets used by repository `ncc start` | No; mode `600` recommended |
| `src/config/environment.js` | Authoritative environment names, defaults, bounds and normalization | Yes |
| `runtime/logs/hub.jsonl` | Structured runtime evidence, not configuration | No |
| `data/qq-human-actions.json` | Anonymous per-conversation rates of human actions (reactions, pokes, recalls, shares and more) | No |
| `runtime/media-tools/` | Optional media components (storyboard, speech models, yt-dlp) | No |
| `data/qq-bot-drawings/` | The Bot's own drawings, content-addressed (indexed in `data/qq-bot-life.json`) | No |

First-time setup:

```bash
cp config/settings.example.json data/settings.json
chmod 600 data/settings.json
npm run ncc -- setup
```

Do not copy the example over an existing settings file.

The personality store `data/qq-bot-personality.json` keeps scoped `opinions` and a login-bound `accountPolicy`. Save it separately on the local dashboard. Both `enabled` for scheduled reviews and `ownerEnabled` for direct verified owner requests in QQ chat default to off. Disable both before binding another login. Nicknames and bios are limited to 12 and 48 characters respectively. Supply up to 20 choices per list for automatic reviews. Empty lists disable automatic updates to that field. Persona and self-adjustment switches and individual locks also apply.

## Persistent settings

Minimal configuration:

```json
{
  "version": 3,
  "qq": {
    "allowedGroups": ["QQ-group-id"],
    "ownerUserIds": ["owner-QQ-id"],
    "adminUserIds": ["Bot-administrator-QQ-id"],
    "bannedUserIds": [],
    "bannedUntilByUserId": {},
    "enhancer": { "enabled": true },
    "webLookup": { "enabled": true },
    "proactive": {
      "enabled": true,
      "judgeEveryMessages": 20,
      "judgeEveryMinutes": 5,
      "judge": { "enabled": true }
    },
    "commandPermissions": {
      "publicCommands": {
        "menu": true,
        "newDialog": true,
        "stop": true,
        "summary": true
      },
      "userCommands": {}
    },
    "codexSession": {
      "defaultMode": "auto",
      "scopes": {
        "QQ-group-id": "persistent",
        "private:QQ-id": "temporary"
      }
    }
  },
  "ai": {
    "model": "gpt-5.4-mini",
    "reasoningEffort": "low",
    "reasoningSummary": "auto",
    "personality": "none",
    "serviceTier": ""
  },
  "branding": {
    "assistantName": "assistant",
    "ownerLabel": "owner",
    "assistantMentions": ["@assistant"]
  }
}
```

| Path | Meaning |
| --- | --- |
| `qq.allowedGroups` | QQ group allowlist, stored as string IDs |
| `qq.ownerUserIds` | QQ IDs with absolute owner authority |
| `qq.adminUserIds` | Owner-granted Bot administrators with full menu/Agent/cross-session access but no administrator delegation or owner impersonation |
| `qq.bannedUserIds` / `bannedUntilByUserId` | Permanent and temporary bans |
| `qq.enhancer.enabled` | QQ media, style and interest enhancements |
| `qq.webLookup.enabled` | Runtime QQ web-lookup switch, persistently editable from the dashboard |
| `qq.proactive.*` | Ordinary message/minute interest triggers and judge policy |
| `qq.commandPermissions` | Public and user-specific non-owner command access |
| `qq.codexSession.defaultMode` | Default `auto`, `persistent`, or `temporary` mode for scopes without an override |
| `qq.codexSession.scopes` | Per-group or `private:QQ-id` mode overrides; thread IDs are not stored in settings |
| `ai.*` | QQ model, reasoning effort/summary, Codex personality, and model-advertised service tier |
| `unifiedMemory.*` | Automatic writes and manual handoff behavior |
| `branding.*` | Assistant name, owner label and mention aliases |
| `network.allowLanAccess` | Persistent dashboard LAN switch |
| `network.publicTunnelEnabled` | Persistent desired state for the temporary Cloudflare Quick Tunnel; defaults to `false` |
| `network.apiToken` | Generated remote-management token; keep the real value only in untracked local settings or the environment |

The dashboard Intelligence view can persist the enhancer, web lookup, proactive-interest and judge switches plus message/minute cadence, judge model, idle timeout and recent-context size. Explicit @Bot replies do not depend on proactive interest. Switch models only to entries currently advertised by the active Codex login. Owners can inspect or change native turn parameters with `/思考强度`, `/推理摘要`, `/人格`, and `/服务档位`; service tiers are read from the selected model catalog (for example `fast`) instead of hard-coded. The Hub saves these changes atomically before acknowledging success, and App Server applies them on the next turn.

Owners can use `/会话模式` and `/会话模式 自动|长期|临时` in QQ for the current scope. The management endpoint is `POST /api/qq/session-mode` with `{"mode":"auto|persistent|temporary","scopeId":"optional group-id or private:QQ-id"}`; use `inherit` with a scope to remove its override. Repository control uses `npm run ncc -- session` and `npm run ncc -- session-mode MODE [SCOPE]`; a machine-specific global controller may expose the same commands. Actual mappings live separately in `data/qq-codex-sessions.json`. `/新对话` stops reuse of the current mapping without deleting Codex CLI's historical files.

## One-click deployment environment

These variables control installation only; they are not Hub runtime configuration:

| Variable | Default | Purpose |
| --- | --- | --- |
| `CODEX_QQ_BOT_INSTALL_DIR` | `/root/Codex-QQ-Bot` for root, otherwise `~/Codex-QQ-Bot` | Source installation directory; an existing legacy `Codex-Remote-Contact` is reused |
| `CODEX_QQ_BOT_INSTALL_STATE_DIR` | `<install-directory>.install-cache` | Source checkpoints, quarantined downloads, and archive-upgrade backups |
| `CODEX_QQ_BOT_SOURCE_BRANCH` | Repository default branch | Explicit source branch override |
| `CODEX_QQ_BOT_NCC_BIN` | First safe writable bin directory | Explicit global `ncc` wrapper destination |
| `CODEX_QQ_BOT_INSTALL_NAPCAT` | `auto` | `auto` installs only on supported native apt-get/dnf glibc Linux; Termux/PRoot, WSL, containers, macOS, and other hosts reuse an external OneBot; `required` fails early when unsupported |
| `CODEX_QQ_BOT_NODE_MAJOR` | `22` | Official Node.js major on compatible hosts; native Termux uses managed PRoot and musl uses distribution packages; every result must satisfy Node 20+ |
| `CODEX_QQ_BOT_USER_PREFIX` | `~/.local` | User-isolated Node/Codex command prefix |
| `CODEX_QQ_BOT_BOOTSTRAP_CACHE_DIR` | `~/.cache/codex-qq-bot/bootstrap` | Node/NapCat download and resumable-stage cache |
| `CODEX_QQ_BOT_MANAGED_NODE_HOME` | `~/.local/share/codex-qq-bot/node` | Project-managed Node.js directory |
| `CODEX_QQ_BOT_NAPCAT_HOME` | `~/Napcat` | NapCat official rootless Shell directory |
| `CODEX_QQ_BOT_TERMUX_DISTRO` | `debian` | PRoot distribution installed/reused from native Termux; an existing PRoot guest is never nested |
| `CODEX_QQ_BOT_TERMUX_GUEST_PROJECT_DIR` | `/opt/codex-qq-bot` | Bind path inside managed PRoot; real files remain under the Termux user's project directory |
| `CODEX_QQ_BOT_TERMUX_STATE_DIR` | `~/.local/state/codex-qq-bot` | Managed PRoot preparation state |
| `CODEX_QQ_BOT_PREPARE_AFTER_INSTALL` | `1` for npm, `0` for raw `install.sh` | Whether source installation continues through platform dependencies, Codex, npm dependencies, and `verify`; `--prepare` / `--download-only` override it |
| `CODEX_QQ_BOT_CONNECT_TIMEOUT` | `15` | curl connection timeout in seconds; wget connection/read timeout |
| `CODEX_QQ_BOT_DOWNLOAD_TIMEOUT` | `600` | Maximum seconds for each curl file download |
| `CODEX_QQ_BOT_METADATA_TIMEOUT` | `60` | Maximum seconds per source/Node manifest download with curl |
| `CODEX_QQ_BOT_DOWNLOAD_ATTEMPTS` | `3` | Maximum attempts per download, from 1 to 5 |
| `CODEX_QQ_BOT_NODE_DIST_URL` | `https://nodejs.org/dist` | Node distribution root with version directories and official-format checksums |
| `CODEX_QQ_BOT_NPM_REGISTRY` | `npm configuration` | Explicit installer registry override; no automatic third-party mirror |
| `CODEX_QQ_BOT_NPM_CACHE` | `~/.cache/codex-qq-bot/npm` | Isolated npm cache; the default respects XDG_CACHE_HOME |
| `CODEX_QQ_BOT_GIT_URL` | `https://github.com/<repository>.git` | Git remote used on API failure; must be explicit when using a custom API |
| `CODEX_QQ_BOT_TERMUX_IMAGE` | `empty` | Image/local archive for OCI proot-distro; an existing guest still takes precedence |

The behavior and decision matrix live in [One-click installation and environment plans](INSTALLATION.md). Test-only `CODEX_QQ_BOT_BOOTSTRAP_FORCE_*` variables are not a user configuration interface.

## Core environment

### Hub and security

| Variable | Default | Purpose |
| --- | --- | --- |
| `CODEX_REMOTE_CONTACT_HOST` | loopback | Explicit bind address |
| `CODEX_REMOTE_CONTACT_PORT` | `3789` | Valid Hub port |
| `CODEX_REMOTE_CONTACT_ALLOW_REMOTE` | `0` | Must be `1` for an explicit non-loopback bind |
| `CODEX_REMOTE_CONTACT_CORS_ORIGINS` | local origins | Allowed Origin list |
| `CODEX_REMOTE_CONTACT_API_TOKEN` | empty | Non-loopback management API token |

A non-loopback listener requires explicit remote allowance and a token. Wildcard CORS without a token is rejected.

### Codex

Startup automatically sizes resources with `CODEX_REMOTE_CONTACT_RESOURCE_PROFILE` (or `NCC_RESOURCE_PROFILE`): `auto` (default), `standard`, `balanced`, or `low`. Auto reserves at least 256 MiB, capped by 2 GiB, 15% of effective total memory and 25% of available memory. After estimated shared QQ/Hub usage, it budgets about 512 MiB per model process and at most one per two usable CPUs (minimum one when memory permits). Explicit settings below override generated defaults; an explicit Node `--max-old-space-size` is preserved. `NCC_MEMORY_STANDARD_MB`, `NCC_MEMORY_BALANCED_MB` and `NCC_MEMORY_MINIMUM_MB` default to `3600`, `1800` and `1024`; insufficient automatic budgets stop startup. Preview with `npm run ncc -- resources --json`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `CODEX_CLI_PATH` | path inside the macOS app | Codex executable; set it or expose `codex` on other platforms |
| `CODEX_REMOTE_CONTACT_CODEX_MODEL` | `gpt-5.4-mini` | QQ startup model |
| `CODEX_REMOTE_CONTACT_REASONING_EFFORT` | `low` | QQ startup reasoning effort |
| `CODEX_REMOTE_CONTACT_REASONING_SUMMARY` | `auto` | Detail of the App Server's displayable reasoning summary: `auto`, `concise`, `detailed`, or `none`; it is not the model's full internal reasoning and does not change reasoning effort |
| `CODEX_REMOTE_CONTACT_CODEX_PERSONALITY` | `none` | App Server personality: `none`, `friendly`, or `pragmatic` |
| `CODEX_REMOTE_CONTACT_CODEX_SERVICE_TIER` | empty | Model-advertised service-tier id such as `fast`; invalid ids are cleared against the live catalog |
| `CODEX_REMOTE_CONTACT_CODEX_MAX_CONCURRENCY` | `2` | Active jobs, bounded 1–8 |
| `CODEX_REMOTE_CONTACT_CODEX_MAX_PENDING` | `32` | Pending jobs, bounded 0–256 |
| `CODEX_REMOTE_CONTACT_QUOTA_CACHE_TTL_MS` | `30000` | Quota cache lifetime |
| `CODEX_REMOTE_CONTACT_CODEX_REPLY_TIMEOUT_MS` | `120000` | Low-effort base per-round limit for ordinary text replies |
| `CODEX_REMOTE_CONTACT_CODEX_VISION_REPLY_TIMEOUT_MS` | `180000` | Low-effort base per-round limit for replies that inspect images |
| `CODEX_REMOTE_CONTACT_CODEX_CONTEXT_SUMMARY_TIMEOUT_MS` | `90000` | Limit for `/总结聊天记录` |
| `CODEX_REMOTE_CONTACT_CODEX_SELF_PERSONA_TIMEOUT_MS` | `180000` | Self-persona summary/regeneration limit (also the daily routine and avatar features); a scope summary reads up to 300 messages |
| `CODEX_REMOTE_CONTACT_CODEX_FILE_TASK_TIMEOUT_MS` | `300000` | Owner local-file task limit |
| `CODEX_REMOTE_CONTACT_CODEX_IMAGE_GENERATION_TIMEOUT_MS` | `600000` | Image-generation limit; configurable up to 60 minutes |

The Hub classifies each Codex task and scales its base deadline by the current reasoning effort: `low ×1`, `medium ×1.5`, `high ×2`, `xhigh ×3`, `max ×4`, and `ultra ×5`. Ordinary text replies therefore start at two minutes for `low` and rise by effort, while vision, summary, file, and image tasks retain distinct bases. Values are milliseconds. Effective normal-task deadlines are capped at 30 minutes and image generation at 60 minutes. App Server owns native multi-turn tools and context compaction; the removed text budget/continue protocol no longer changes these limits. When an active QQ turn accepts steered follow-up input or a fused follow-up starts a replacement turn, it receives a fresh full task-specific window. A fused replacement must also remain protocol-idle for that full effective window before the Hub isolates it and performs the one allowed fresh-thread retry; this replaces the former fixed one-minute cutoff. `/详细配置`, `/api/state`, `/api/maintenance`, and structured Codex logs expose current native settings and task timing. The protocol-output budget (8 MiB for Codex, 64 MiB for Claude Code) is not an environment setting: a turn answering several messages at once (including steered or fused follow-up batches) gets a quarter of the base more per message after the first, up to three times it, and each picture drawn with native image generation (up to six per turn, 24 MiB each) gets its own finite echo allowance.

### Manual AI task execution options

`--force` bypasses cooldown/sample thresholds; the new `--background` option immediately returns a job id and uses the existing model queue; `--full` uses the full history limit. These options are independent and may be combined as `ncc ai-run all GROUP_ID --force --background --full`; QQ uses `/AI任务 强制 后台 全部 完整历史`. The management API accepts boolean fields `force`, `background`, and `fullHistory`. For `avatar-features`, the scope is optional, `fullHistory`/`--full` means up to 20 consecutive batches, and an optional `userIds` list (or `ncc avatars describe --qq`) names individual people. Agent tools always submit AI tasks in the background; this deadlock prevention rule requires no additional environment configuration.

### AI engine (Codex / Claude Code)

| Variable | Default | Purpose |
| --- | --- | --- |
| `CODEX_REMOTE_CONTACT_AGENT_ENGINE` | `codex` | Engine that drives the bot: `codex` or `claude`. The repository `ncc engine` command and an interactive `ncc start` write it to `config/local.env` |
| `CLAUDE_CLI_PATH` | `claude` | Claude Code executable, looked up on `PATH` by default |
| `CODEX_REMOTE_CONTACT_CLAUDE_MODEL` | `opus` | Default model for Claude Code: an alias (`fable`, `opus`, `sonnet`, `haiku`, each following the newest model of its family) or a full model name. The dashboard's main-model card lists these aliases and the current pinned versions in a drop-down (the `claude` CLI publishes no model catalog, so the list lives in `src/infrastructure/claude/claude-settings.js`); choose "Custom…" for any other model. The saved value (`ai.claude.model` in `data/settings.json`) then wins and applies from the next turn |
| `CODEX_REMOTE_CONTACT_CLAUDE_EFFORT` | empty | Claude Code reasoning effort: `low`, `medium`, `high`, `xhigh` or `max`. When empty it follows the bot's `ai.reasoningEffort` (`minimal` maps to `low`, `ultra` to `max`). Also a default: the dashboard saves `ai.claude.reasoningEffort`, where empty means "same as Codex" |
| `CLAUDE_ENV_FILE` | `~/.claude/ncc-profiles/active.env` | Optional Claude connection profile. When the file exists, its connection variables such as `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL` replace inherited ones and are re-read every turn; without it the machine's own `claude` sign-in is used |

With Claude Code, `ai.model`, the reasoning summary, the Codex personality and the service tier have no effect, and quota information only applies to Codex. The task deadlines above still apply, but every turn starts a new `claude -p` process and its cold start counts against the deadline. Claude children inherit only the variables they need to run plus `CODEX_REMOTE_CONTACT_*` markers (except names containing KEY, TOKEN, SECRET, PASSWORD or COOKIE); other Hub secrets are not passed on. They also run with `CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS=1`: task workspaces sit inside the Hub's checkout, and without it every QQ turn carried the operator's git status (branch, recent commits, git user name).

### Small talk routing

Enable **Settings → Main model → Small talk routing** on the dashboard. The active engine's main model handles complex questions. Choose a separate model and reasoning effort for small talk below it. Claude accepts aliases and custom model names. Codex uses the account catalog. Each blank field follows the main settings. Saving applies to the next turn. Switching routing off keeps the saved choices.

The Hub stores `ai.routing` in `data/settings.json`. Routing defaults to off with both models empty and effort set to `medium`. With `opus` as the main Claude model, this partial update to `POST /api/settings/ai` selects `sonnet` for small talk.

```json
{"routing":{"enabled":true,"claudeModel":"sonnet","codexModel":"","reasoningEffort":"medium"}}
```

The Hub skips automatic routing when the active engine resolves both tiers to the same model and reasoning effort. When the tiers differ, the ordinary group interest check, including follow-ups, also returns `tier` (`casual` or `main`) for eligible single text messages. Only an explicit `casual` selects the lighter tier. Missing or invalid tiers never trigger a retry or change approval. For direct chats, mentions and other messages without an interest check, the Hub recognizes clear greetings and thanks locally. Routing sends none of those messages to the interest provider.

Media, links, batches and uncertain cases use the main model. Follow-ups during a casual turn wait for fusion on the main model. In `interest.reply_route`, `combined` means the group check supplied the tier and `local` means the Hub chose locally. See `agent.turn` for the actual `modelTier`, `model` and `reasoningEffort`. Background settings are independent.

[Per-message routing](FEATURES.md#codex-agent-reply-path) has its own `route` command permission. Even with `ai.routing.enabled` set to `false`, `/route casual` uses the saved small talk settings. Choosing by name or number uses the main reasoning effort when supported, otherwise the selected Codex model's default. The turn log shows `modelTier` as `manual`.

Bot replies, background activities, subscription judgments and drawing use a single project directory, `runtime/QQ-Bot`. Sessions have independent IDs. Temporary sessions remain ephemeral, persistent sessions resume per group or private chat, and sub-agents resume per job. Inputs and outputs stay in separate task workspaces. Previous project records are preserved.

### Background-task model

The Hub's own model tasks that nobody waits for — self-persona and scope summaries, style reviews, the daily routine plan, avatar descriptions and the Bot's own routine activities — run on a separate tier. Each empty field follows the reply settings of the active engine. User-requested work (replies, `/总结`, file tasks, sub-agent jobs someone asked for) and the main model's knowledge-deletion review keep the reply settings. The dashboard's main-model card edits the tier under "Background tasks" (`ai.background` in `data/settings.json`); these variables only supply the defaults.

| Variable | Default | Purpose |
| --- | --- | --- |
| `CODEX_REMOTE_CONTACT_BACKGROUND_REASONING_EFFORT` | `medium` | Effort of background tasks on either engine: `low`, `medium`, `high` or `xhigh`; `follow` uses the reply effort. High effort mainly spends output tokens on summaries that do not need it |
| `CODEX_REMOTE_CONTACT_BACKGROUND_CLAUDE_MODEL` | empty | Claude Code model for background tasks, for example `sonnet` or `haiku`; empty follows the reply model |
| `CODEX_REMOTE_CONTACT_BACKGROUND_CODEX_MODEL` | empty | Codex model for background tasks; the dashboard only offers models from the account's catalog; empty follows the reply model |

Turn logs of background tasks carry `modelTier: "background"` next to the model and effort they used.

### Agent tools and context

| Variable | Default | Purpose |
| --- | --- | --- |
| `CODEX_REMOTE_CONTACT_AGENT_TOOL_TRANSPORT` | `mcp` | How Codex receives the Hub's QQ tools: `mcp` serves them from a per-turn MCP server (re-listed on every resume), `dynamic` keeps App Server dynamic tools. Claude Code always uses MCP. Both defer tool schemas until the model searches for a tool, except the always-loaded `qq_chat.send` |
| `CODEX_REMOTE_CONTACT_CODEX_DRAWING` | `auto` | Drawing for an engine without native image generation (Claude Code): `auto` offers the `qq_draw.image` tool when a `codex` CLI is on PATH (`CODEX_CLI_PATH`); each picture runs one Codex image-generation turn on the machine's Codex login, one at a time, behind the host capacity gate. `off` disables it. Codex itself always draws natively |
| `CODEX_REMOTE_CONTACT_CODEX_DRAWING_TIMEOUT_MS` | `240000` | Deadline of one Codex drawing turn, 30000-600000 |
| `CODEX_REMOTE_CONTACT_QQ_REPLY_DELIVERY` | `tool` | How the main model speaks in QQ: `tool` sends every message through the `qq_chat.send` tool during the turn (several times if it likes) and keeps the final structured output private; `final` keeps the older contract in which the final structured output is the one reply and native commentary is forwarded as progress. Turns without QQ tools, non-OneBot turns and owner/administrator file and image tasks always use `final` |
| `CODEX_REMOTE_CONTACT_AGENT_LEAN_CONTEXT` | `0` | Opt-in for chat-only deployments: `1` removes connectors, plugins, browser/computer use, sub-agents, goals, the skill catalog and the checkout's AGENTS.md from Codex QQ turns (owner/administrator file tasks keep AGENTS.md). The default Codex thread can use the authorized Video Understanding app, which may upload selected videos to OpenAI. Lean mode keeps local video handling. |
| `CODEX_REMOTE_CONTACT_QQ_BASE_INSTRUCTIONS` | `engine` | `engine` keeps the engine's own system prompt; `qq` swaps in the compact QQ base prompt for QQ replies |

The QQ bot is also a working Agent, so by default every native Codex feature and the engine's own system prompt stay in QQ turns; context is reduced only by deferring the 3–5k-token QQ tool catalog and by keeping the sticker library out of the prompt. Measured on Codex 0.163, a complete QQ reply request costs about 21.5k input tokens with these defaults and about 10.3k with both opt-in switches, which drop native capabilities.

### OneBot

| Variable | Default | Purpose |
| --- | --- | --- |
| `ONEBOT_API_BASE` | `http://127.0.0.1:3000` | OneBot HTTP API |
| `ONEBOT_ACCESS_TOKEN` | empty | Preferred OneBot token; sent as a bearer token to the protocol side, and webhook events are accepted with that bearer token or with its OneBot 11 `X-Signature` (HMAC-SHA1 of the body, what LuckyLilliaBot sends) |
| `CODEX_REMOTE_CONTACT_QQ_PLATFORM` | `auto` | QQ protocol side backend of the internal platform API: `auto` detects it from `get_version_info`, or `llbot`, `napcat`, `onebot11`; unknown values mean `auto` |
| `CODEX_REMOTE_CONTACT_LLBOT_UPDATE_CONTROLLER` | empty | Absolute path of a trusted local controller supporting `llbot-update auto`. Only used with an explicit `llbot` backend. The controller stores the on/off switch. |
| `CODEX_REMOTE_CONTACT_ONEBOT_TOKEN` | empty | Compatible token name |
| `CODEX_REMOTE_CONTACT_ONEBOT_TIMEOUT_MS` | `10000` | API timeout, bounded 1–30 seconds |
| `CODEX_REMOTE_CONTACT_ONEBOT_HEALTH_TTL_MS` | `15000` | Cache a successful OneBot check for 5–60 seconds. Pending and failed checks are cached for at most 3 seconds. Manual checks bypass the cache. |
| `CODEX_REMOTE_CONTACT_ONEBOT_MAX_CONCURRENCY` | `8` | Active webhooks, bounded 1–32; a slot covers parsing and remembering one event, and the judgment and reply continue after the protocol side is answered |
| `CODEX_REMOTE_CONTACT_ONEBOT_MAX_PENDING` | `32` | Pending webhooks, bounded 0–256 |

Use the same token on both sides. Without one, the webhook trusts only requests whose Host and actual peer address are both loopback.

### QQ behavior, interest and media

| Variable | Default | Purpose |
| --- | --- | --- |
| `CODEX_REMOTE_CONTACT_QQ_ENHANCER` | `1` | Set `0` to disable the startup enhancement default |
| `CODEX_REMOTE_CONTACT_QQ_MEMORY_LIMIT` | `10` | Lightweight context limit |
| `CODEX_REMOTE_CONTACT_QQ_GROUP_MEMORY_LIMIT` | `200` | Group/private rolling transcript count target, with a minimum of 20; the entire latest five-minute window is additionally retained for image recall |
| `CODEX_REMOTE_CONTACT_QQ_PROACTIVE` | `1` | Proactive-interest startup default |
| `CODEX_REMOTE_CONTACT_QQ_PROACTIVE_JUDGE` | `1` | Semantic judge switch |
| `..._JUDGE_EVERY_MESSAGES` | `20` | Ordinary unmentioned message threshold, 1–1000 |
| `..._JUDGE_EVERY_MINUTES` | `5` | Minute threshold for a non-empty cycle; `0` disables this branch |
| `..._JUDGE_PROVIDER` | `openrouter` | Interest provider: `openrouter`, `deepseek`, `custom`, or the subscription providers `codex` / `claude` (one tool-free structured turn on the local CLI login's subscription; no key needed) |
| `..._JUDGE_MODEL` | provider-specific | `openrouter/free` for OpenRouter; `deepseek-v4-flash` for DeepSeek; `default` for Codex (the account's default model, or any catalog model); `haiku` for Claude |
| `..._JUDGE_REASONING_EFFORT` | `low` | Subscription providers' reasoning effort: `minimal`, `low`, `medium` or `high` (Codex accepts only the levels the chosen model publishes) |
| `..._JUDGE_AGENT_TIMEOUT_MS` | `90000` | Whole-turn timeout for one subscription judgment, including the CLI cold start; 15000–300000 |
| `..._JUDGE_AGENT_CONCURRENCY` | `1` | Dedicated slots for subscription judgments (1–4) plus three queue places; a full queue refuses instead of using the reply queue |
| `..._JUDGE_API_KEY` | empty | Credential for the `custom` provider |
| `..._JUDGE_BASE_URL` | empty | OpenAI-compatible API root for the `custom` provider |
| `..._JUDGE_TIMEOUT_MS` | `6500` | Streaming idle timeout for HTTP providers (subscription providers use the whole-turn timeout) |
| `..._JUDGE_VISION` | `auto` | Whether the ordinary interest gate also receives up to two small JPEG previews of pictures in the judged messages: `auto` tries once per provider/model and falls back to text-only (remembered until restart) when the provider rejects image input, `on` always tries, `off` never sends pictures. Pictures go to the configured third-party interest provider |
| `CODEX_REMOTE_CONTACT_QQ_IMAGE_MAX_BYTES` | `20971520` | QQ image limit, 20 MiB by default |
| `CODEX_REMOTE_CONTACT_QQ_COMPRESSED_IMAGE_MAX_EDGE` | `1600` | Compressed inspection's longest edge, bounded 256–4096 px; automatic startup selects 1280/1600/2048 according to Hub memory |
| `CODEX_REMOTE_CONTACT_QQ_FILE_MAX_BYTES` | `52428800` | Per-file limit for model-selected inbound QQ downloads; bounded to 1 MiB–1 GiB |
| `CODEX_REMOTE_CONTACT_SAFE_FETCH_MODE` | `strict` | Safe-download mode; `proxy-compatible` additionally permits DNS names mapped into proxy Fake-IP range `198.18.0.0/15`, while literal private IPs and other reserved ranges stay blocked. A fake-IP DNS that also answers with its own unique-local IPv6 address (`fc00::/7`) is recognized: that IPv6 answer is dropped and only the IPv4 fake address is connected to. QQ avatar downloads for person memory, Bilibili and song downloads follow the same mode |
| `CODEX_REMOTE_CONTACT_QQ_BUBBLE_SEPARATOR` | `|||` | Multi-bubble separator |
| `..._BUBBLE_SEND_DELAY_MS` | `650` | Base inter-bubble delay |
| `CODEX_REMOTE_CONTACT_QQ_TYPING_PACE` | `1` | Follow-up bubbles wait in proportion to their length, like typing (capped at 4.2 s); `0` keeps the fixed learned gap |
| `CODEX_REMOTE_CONTACT_QQ_TYPING_INDICATOR` | `1` | Private chats show QQ's "typing…" status through the protocol side's `set_input_status` while a reply is generated; `0` disables it |
| `CODEX_REMOTE_CONTACT_QQ_DAILY_ROUTINE` | `1` | Plan the Bot's daily routine with one small tool-free model task per routine day (after 05:00, only while the model queue is idle); `0` disables it |
| `..._BUBBLE_MAX_CHARS` | `900` | Safe character limit per QQ message, bounded 200–4000 |
| `..._BUBBLE_MAX_COUNT` | `24` | Maximum bubbles per reply, bounded 1–64 |

The main model decides from the full context whether a turn is casual chat or a substantive deliverable. Casual replies still follow the learned group rhythm; problem solving, proofs, calculations, code, writing, translation, summaries, and short continuations of those tasks have no fixed response length and should be as long as correct completion requires. Delivery no longer hard-cuts normal model output at 900 characters, and the casual length hint never removes sentences from a reply. Any bubble above the per-message safety limit is split into ordered QQ messages at paragraph or sentence boundaries, with hard cuts used only for unbroken text. If the configured per-reply bubble ceiling is exceeded, the last sent bubble explicitly reports truncation instead of risking one oversized OneBot send.

Self-persona thresholds use `CODEX_REMOTE_CONTACT_QQ_SELF_PERSONA_*`; account sticker settings use `CODEX_REMOTE_CONTACT_QQ_ACCOUNT_STICKER_*`. Consult `src/config/environment.js` for every exact name, default and bound.

### Media, sub-agents and routine activities

| Variable | Default | Description |
| --- | --- | --- |
| `CODEX_REMOTE_CONTACT_MEDIA_TOOLS_DIR` | `runtime/media-tools` | Directory of the optional media components (installed by `npm run ncc -- media install`) |
| `CODEX_REMOTE_CONTACT_MEDIA_MAX_VIDEO_SECONDS` | `1200` | Watch budget per call; downloads may be up to three times longer; range 30–7200 |
| `CODEX_REMOTE_CONTACT_MEDIA_MAX_DOWNLOAD_MB` | `200` | Video download cap in MB, range 10–2048; also bounds QQ files (`file-N`) and workspace files (`path`) opened by `qq_media` |
| `CODEX_REMOTE_CONTACT_MEDIA_ASR_LANGUAGE` | `auto` | SenseVoice language: `auto`, `zh`, `en`, `ja`, `ko`, `yue` |
| `CODEX_REMOTE_CONTACT_MEDIA_ASR_THREADS` | `2` | Speech-recognition threads, range 1–4 |
| `CODEX_REMOTE_CONTACT_MEDIA_JOB_TIMEOUT_MS` | `300000` | Timeout of one media child process (download/transcribe/storyboard), range 30000–1800000 |
| `CODEX_REMOTE_CONTACT_MEDIA_COOKIES_FILE` | empty | Optional yt-dlp cookies.txt (signed-in Bilibili gives higher resolutions); never logged |
| `CODEX_REMOTE_CONTACT_MEDIA_VOICE_AUTO` | `1` | Enable automatic voice handling. Eligible models can listen directly. Other messages use transcription. Set to 0 to disable |
| `CODEX_REMOTE_CONTACT_MEDIA_VOICE_AUTO_MAX_SECONDS` | `90` | Longest clip transcribed automatically, range 5–600 |
| `CODEX_REMOTE_CONTACT_MEDIA_MIN_AVAILABLE_MB` | `1200` | Minimum available physical memory (MB) before a media job starts; `0` disables the check |
| `CODEX_REMOTE_CONTACT_MEDIA_AUTO_UPDATE` | `compatible` | Media component releases: `compatible` installs same-major (same 0.x minor) releases and newly added components automatically, `all` also major versions, `check` only reports, `off` disables checking |
| `CODEX_REMOTE_CONTACT_MEDIA_UPDATE_CHECK_HOURS` | `12` | Hours between release checks, range 1–336 |
| `CODEX_REMOTE_CONTACT_MEDIA_UPDATE_WINDOW` | `3-6` | Local hours when the running Hub may install updates (wraps past midnight, e.g. `23-5`); empty means any time. Outside it, pending updates are installed by the controller before the next Hub start |
| `CODEX_REMOTE_CONTACT_MEDIA_UPDATE_MIN_MB` | `1500` | Minimum available memory (MB) for the running Hub to install an update; the installer applies the same 1500 MB gate (`CODEX_REMOTE_CONTACT_MEDIA_INSTALL_MIN_MB`) |
| `CODEX_REMOTE_CONTACT_SUBAGENT_MAX_CONCURRENCY` | `1` | Background sub-agents running at once; `0` disables sub-agents and routine activities; max 4 |
| `CODEX_REMOTE_CONTACT_SUBAGENT_MAX_QUEUED` | `2` | Queued sub-agents before refusal, range 0–8 |
| `CODEX_REMOTE_CONTACT_SUBAGENT_TIMEOUT_MS` | `1200000` | Whole-turn deadline of one sub-agent run, range 60000–7200000 |
| `CODEX_REMOTE_CONTACT_SUBAGENT_MIN_AVAILABLE_MB` | `1000` | Minimum available memory (MB) before a sub-agent or routine activity starts; a sub-agent waits up to ten minutes |
| `CODEX_REMOTE_CONTACT_AGENT_PROCESS_LIMIT` | `auto` | Host process ceiling checked before every agent CLI start (replies, background model tasks, sub-agents, subscription interest judgments). `auto` is 32 on Android, where the phantom-process killer kills Termux above 32 child processes, and off elsewhere; `0` disables (for example after disabling the Android limit with adb) |
| `CODEX_REMOTE_CONTACT_AGENT_PROCESS_RESERVE` | `2` | Processes kept free after a turn starts, for its own short-lived children |
| `CODEX_REMOTE_CONTACT_AGENT_MIN_AVAILABLE_MB` | `auto` | Minimum available memory (MB) before an agent CLI starts; `auto` is 500 on Android and off elsewhere, `0` disables. Turns started in the last 15 seconds count as 300 MB each |
| `CODEX_REMOTE_CONTACT_AGENT_CAPACITY_WAIT_MS` | `90000` | How long a QQ reply waits for room before it is refused; background model tasks wait a third of it, sub-agents at least five minutes, interest judgments never wait (no room means no approval) |
| `CODEX_REMOTE_CONTACT_LIFE_ACTIVITIES` | `1` | Really carry out the online parts of the daily routine; `0` disables |
| `CODEX_REMOTE_CONTACT_LIFE_ACTIVITY_DAILY_LIMIT` | `5` | Routine activities per day, range 0–24 |
| `CODEX_REMOTE_CONTACT_LIFE_ACTIVITY_MIN_GAP_MINUTES` | `60` | Minimum minutes between routine activities, range 10–720 |
| `CODEX_REMOTE_CONTACT_LIFE_CHATS_PER_DAY` | `2` | Planned chats per day (routine segments where the Bot reaches out to a chosen contact or group), range 0–3; `0` plans none. They also need proactive chat and the interest model enabled |
| `CODEX_REMOTE_CONTACT_LIFE_QZONE_POSTS_PER_DAY` | `1` | Daily cap of the Bot's own Qzone posts (owner/administrator requests are not counted) |
| `CODEX_REMOTE_CONTACT_LIFE_QZONE_COMMENTS_PER_DAY` | `3` | Daily cap of the Bot's own Qzone comments |
| `CODEX_REMOTE_CONTACT_SOCIAL_FRIEND_REQUESTS_PER_DAY` | `3` | Daily cap of friend requests from ordinary conversations |

A memory spike makes a phone kill the whole session, so media jobs, sub-agents and routine activities check MemAvailable in `/proc/meminfo` before starting; owner host commands (`qq_runtime.host_command`) are checked by weight too (500 MB for ordinary commands, 1500 MB for installs, extraction and media work, 3500 MB for parallel test runs) and refused before execution when memory is short.

### Web lookup and judge provider

| Variable | Default | Purpose |
| --- | --- | --- |
| `CODEX_REMOTE_CONTACT_QQ_WEB_LOOKUP` | `1` | QQ web lookup |
| `CODEX_REMOTE_CONTACT_QQ_WEB_PROVIDER` | `auto` | Preferred provider |
| `CODEX_REMOTE_CONTACT_QQ_WEB_PRESET` | `balanced` | Provider preset |
| `CODEX_REMOTE_CONTACT_QQ_WEB_PROVIDERS` | empty | Explicit provider order |
| `CODEX_REMOTE_CONTACT_QQ_WEB_TIMEOUT_MS` | `12000` | Overall lookup timeout |
| `CODEX_REMOTE_CONTACT_QQ_WEB_ATTEMPT_TIMEOUT_MS` | derived | Per-provider timeout |
| `TAVILY_API_KEY` | empty | Tavily credential |
| `OPENROUTER_API_KEY` | empty | OpenRouter interest-model credential |
| `OPENROUTER_BASE_URL` | official endpoint | OpenRouter endpoint |
| `DEEPSEEK_API_KEY` | empty | DeepSeek interest-model credential |
| `DEEPSEEK_BASE_URL` | official endpoint | DeepSeek endpoint |

Switch providers from Intelligence in the dashboard or with the owner command `/兴趣厂商 openrouter|deepseek|custom`; `/兴趣模型 model-id` overrides the provider default. Credentials remain environment-only and are never persisted to `data/settings.json`. OpenRouter uses strict JSON Schema, while DeepSeek and custom compatible services use JSON Object mode. Run `npm run ncc -- search-config` to initialize the repository environment. Diagnose `/api/maintenance` and the `search` / `interest` logs before editing prompts.

### Logs

- The Hub has one QQ/OneBot message transport. Legacy `CODEX_REMOTE_CONTACT_IMESSAGE_*` and `CODEX_REMOTE_CONTACT_REMOTE_EXECUTION_*` variables are ignored.
- Logging uses `CODEX_REMOTE_CONTACT_LOG_LEVEL` (`debug` by default), `LOG_CONSOLE`, `LOG_CONSOLE_LEVELS`, `LOG_MAX_BYTES` and `LOG_MAX_FILES` with the same prefix.
- SQLite operations are bounded by `CODEX_REMOTE_CONTACT_SQLITE_TIMEOUT_MS` and `CODEX_REMOTE_CONTACT_SQLITE_MAX_OUTPUT_BYTES`.

## Local environment example

```bash
export CODEX_CLI_PATH=/usr/local/bin/codex
export ONEBOT_API_BASE=http://127.0.0.1:3000
export ONEBOT_ACCESS_TOKEN=use-a-real-random-value
export OPENROUTER_API_KEY=use-a-real-secret
export TAVILY_API_KEY=use-a-real-secret
export CODEX_REMOTE_CONTACT_SAFE_FETCH_MODE=proxy-compatible
export CODEX_REMOTE_CONTACT_LOG_LEVEL=debug
```

```bash
chmod 600 config/local.env
npm run ncc -- status
```

Never paste real secrets into issues, screenshots, chat transcripts or Git diffs.

## Changing configuration code

1. Parse, default and bound a new variable in `src/config/environment.js`.
2. Pass the normalized value to its consumer; do not add another direct `process.env` read to `server.js`.
3. Extend `test/environment-config.test.js`.
4. Update both languages and the maintenance skill.
5. Run `npm run verify`.
