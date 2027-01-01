---
name: codex-qq-bot
description: |
  Maintain, modify, deploy, operate, and diagnose the Codex QQ Bot project and
  its QQ protocol side (LuckyLilliaBot or NapCat over OneBot 11) from a Codex
  or Claude Code session. Use for work on the local Codex-Remote-Contact
  checkout, including QQ message behavior, proactive interest, prompts,
  memory/persona, dashboard/API, configuration, tests, deployment, logs,
  startup, login recovery, OneBot, LuckyLilliaBot, NapCat, ncc, and switching
  the bot between the Codex and Claude Code engines.
---

# Codex QQ Bot maintenance

This project connects QQ/NapCat/OneBot to a local agent CLI: Codex (default)
or Claude Code, chosen at startup. Treat it as a stateful local service: source
code may change, but user configuration, runtime data, login state, secrets,
and unrelated worktree changes must be preserved.

## Source priority

Do not copy the full product manual into this skill. Read the authoritative
source for the task:

- Repository rules: `AGENTS.md`
- Architecture and source ownership: `docs/ARCHITECTURE*.md`
- Environment and persisted settings: `docs/CONFIGURATION*.md`
- Runtime, logs, recovery, and acceptance: `docs/OPERATIONS*.md`
- Public installation and upgrade behavior: `docs/INSTALLATION*.md`
- Codex-operated deployment: `docs/DEPLOY_WITH_CODEX*.md`
- User-facing behavior: `docs/FEATURES*.md`

Keep English and Simplified Chinese documents structurally synchronized. Keep
the tracked `skills/codex-qq-bot/SKILL.md` byte-identical with every installed
copy that exists: `~/.codex/skills/codex-qq-bot/SKILL.md` for Codex and
`~/.claude/skills/codex-qq-bot/SKILL.md` for Claude Code.

## Local runtime

On this configured machine:

- Checkout: `/root/Codex-Remote-Contact`
- Machine controller: `ncc` / `/root/napcat-codex-control.sh`
- Persistent controller config: `/root/.napcat-codex-control.env`
- QQ protocol side: LuckyLilliaBot 9 in pure-protocol mode (`QQ_BACKEND=llbot`
  in the controller config; no QQ client or Xvfb), installed at
  `/root/LuckyLillia`, screen `llbot`, log `/root/LuckyLillia/llbot-screen.log`,
  WebUI `http://127.0.0.1:3080` (loopback). NapCat (died 2026-11) stays
  installed as `QQ_BACKEND=napcat`; its WebUI was `http://127.0.0.1:6099/webui`.
- OneBot API: `http://127.0.0.1:3000`
- Hub and dashboard: `http://127.0.0.1:3789`
- Structured log default: `runtime/logs/hub.jsonl`
- Tests: plain `node --test` runs 7 files at once here; that exhausts memory
  and Android kills the whole Termux session (protocol side, Hub and the
  agent), even with the stack stopped. `npm test` (`scripts/run-tests.mjs`)
  detects Android and runs one file at a time, and `npm run check` parses
  every file inside one process (it used to start hundreds of `node --check`
  children, four at a time, and killed the session too), so `npm run verify`
  is the serial suite (about 2.5 min). Run it while the stack is stopped (ask
  first otherwise); with the stack up run only the narrow test files with
  `node --test --test-concurrency=1 <files>`. The
  limit is sudden memory spikes, not process ownership: starting services
  (`ncc all`, `ncc hub`, `ncc napcat`) from an agent session is fine. Local
  media work (ASR/storyboard/yt-dlp runs, model download and extraction) is a
  spike too and has killed the session: never run it while the stack is up.
  On this machine every command is reviewed by
  `/root/memguard/review-command.sh` (memory, free swap and Android's 32
  phantom-process limit): the Claude Code PreToolUse hook
  (`~/.claude/hooks/memory-guard.sh`) and interactive root bash
  (`/root/memguard/shell-guard.bash` from `~/.bashrc`) use it; `ncc all` /
  `ncc napcat` need confirmation below 3000 MB available or 1500 MB free swap.
  The `memguard` daemon (`ncc memguard`, auto-started by `ncc all|hub|napcat`)
  terminates expendable work (tests, media, downloads, installs, background
  CLIs; at the limit a per-turn `codex app-server` or Hub `claude -p ...
  --strict-mcp-config` turn) before Android kills Termux, and never touches
  QQ/NapCat, the Hub or an interactive Claude. Its loop never forks (builtins,
  `[[ =~ ]]`, FIFO `read -t` instead of `sleep`): forking at 31/32 would
  trigger the kill itself. Disabling the phantom-process killer needs adb
  (`~/disable-phantom-killer.sh` in Termux, with wireless debugging paired on
  the phone); afterwards set `MEMGUARD_PHANTOM_LIMIT=0` and
  `CODEX_REMOTE_CONTACT_AGENT_PROCESS_LIMIT=0`. Check `ncc status` after any
  heavy step.
- Crashes on this phone were mostly the 32-process limit, not RAM: the idle
  stack is about 18 processes, and every agent turn adds its CLI (Codex 2,
  Claude 1) plus a QQ MCP bridge. Every agent CLI start passes the Hub's
  capacity gate (`src/infrastructure/agent/agent-process-gate.js`,
  `agent.capacity` logs, `/api/maintenance` `agent.capacity`): replies wait
  for room, interest judgments do not, and no room fails with
  `CODEX_HOST_BUSY` instead of killing Termux. An interactive Claude Code
  session adds 2-5 processes and ~350 MB while it works.
- Interactive Codex CLI: `~/.codex/config.toml` sets
  `features.daemon_auto_start = false`. Its shared app-server daemon socket
  path exceeds the Unix socket limit under PRoot, and PRoot's remap is private
  to one Termux session, so a daemon becomes unreachable (`app server did not
  become ready`). The Hub is unaffected because it runs
  `codex app-server --stdio` per turn.

The repository helper is a different command surface and remains available as
`npm run ncc -- <command>`. Inspect `command -v ncc`, its resolved path, and
`ncc help` before assuming which controller is installed. Do not replace an
existing same-name controller or create extra shortcut scripts.

Do not start the removed `~/.claude-to-im` daemon. This setup uses
LuckyLilliaBot (or NapCat) + OneBot + the current Hub.

## QQ protocol side

Every request to the protocol side goes through the internal QQ platform API
(`src/infrastructure/qq-platform/`): `callQqPlatform(operation, params,
options)` with camelCase operations from `qq-platform-operations.js`; never
post a OneBot action directly or pass action names around. Each protocol side
is one backend in `qq-platform-backends.js` (`llbot`, `napcat`, `onebot11`)
mapping operations to actions, payload/response translations, NapCat's social
bridge, Hub-local answers or fallback lists; `false` means unsupported and
callers must say so instead of pretending. A thrown write is never retried on
another route, and an ambiguous bridge result stops the chain.
`CODEX_REMOTE_CONTACT_QQ_PLATFORM` defaults to `auto` (detected from
`get_version_info`, again after the protocol side comes back); the controller
passes `QQ_BACKEND`. `/api/maintenance` `oneBot.platform` lists the active
backend and its unsupported operations. A new protocol side means one new
backend plus controller start/stop functions; callers stay unchanged.

LuckyLilliaBot facts on this machine:

- The Hub and ncc use `probeQqLogin` through the QQ platform API. LLBot's
  project extension serves `get_remote_contact_status` directly from
  `qqProtocol.selfInfo`. It avoids network nickname refreshes. Without the
  action, confirm online status before reading login info. For a shell check
  use `CODEX_REMOTE_CONTACT_QQ_PLATFORM=llbot node scripts/onebot-status.mjs --details`.
  During the first 45 seconds of Hub startup, `oneBot.starting=true` means
  the service is still connecting. It rechecks every 3 seconds. Actual
  logout and authentication failures still need attention.

- Login needs the Auth Token in
  `bin/llbot/data/plugin-data/@luckylillia-dev+plugin-nt-protocol/auth_token.txt`
  (mode 600; never print or commit it). First-start data migration wiped a
  token written beforehand. The session is saved next to it, so restarts do
  not need a new QR code unless QQ invalidates it (a password change kicks it
  with code 1001 and LLBot shows a new QR code by itself).
- `ncc login` prints the current QR code and the PNG path; send the PNG to the
  user. A code lasts about two minutes and is renewed automatically.
- For recurring LLBot problems the owner prefers official upgrades first.
  Trace the failure, check `ncc llbot-update status` and `ncc llbot-update check`,
  inspect the official core and plugin changelogs and verify compatibility
  before considering any new local fix. Avoid patching vendor bundles.
- `get_login_info` can return cached identity while logged out. Check the
  WebUI online state and a live `getFriendList` call through the QQ platform
  client. On 2026-12-28 a reset during NTQQ 1.1.9's repeated authorization
  refresh led to signing errors during session restore and a stalled QR loop.
  The saved session was still good. With valid authorization and a matching
  saved account, WebUI quick login restored it. A real kick, invalid account
  or an explicit logout needs separate handling. Never delete the session.
  NTQQ 1.3.1+ avoids resetting an unchanged token and syncs the restored UIN.
- Installed on 2026-12-28: CLI 2.1.9, core 9.2.2 (SDK 1.3.3), NTQQ and
  linux-arm64-glibc native package 1.3.2, OneBot 1.3.2. Core 9.2.1+ handles
  missing PRoot namespaces. Only legacy cores with bare namespace reads
  need the machine controller's fallback.
- The machine controller opts this Hub into `src/app/llbot-update-scheduler.js`.
  `ncc llbot-update on|off` persists the switch. With it on, the Hub checks
  every 6h, installing compatible stable versions at 03:00–06:00 local
  when idle and resources allow. `apply` is immediate and still checks
  the login and queue. Major or dependency changes need review. The updater
  verifies GitHub CLI zip and CNB plugins, stages outside active directories,
  checks native loading, restarts only LLBot, verifies the original account,
  active plugins and Hub OneBot health and rolls back on failure. Inspect
  `/root/LuckyLillia/plugin-backups/ncc/status.json` for the result and
  backup path. Run `python3 -B -m unittest discover -s scripts/llbot` too.
- LLBot's own plugins (`plugin-nt-protocol`, `plugin-onebot11` in
  `bin/llbot/data/plugins/@luckylillia-dev/`) come from the CNB registry
  `https://npm.cnb.cool/luckylillia/i/-/packages` (npmjs may lag). Its WebUI market updates them, but that needs LLBot running.
  Offline (2026-12-11, NTQQ 1.1.3→1.1.9, OneBot 1.1.0→1.2.0): check
  `dist.integrity`, extract, `npm install --omit=dev --omit=peer
  --legacy-peer-deps --ignore-scripts --install-strategy=hoisted` with the
  `@luckylillia-dev` scope on CNB, then delete the host-shared packages
  (`SHARED_SPECIFIERS` in `llbot-core.js`: plugin-sdk, cordis, @cordisjs/http, @cordisjs/timer, cosmokit,
  schemastery, @standard-schema/spec, @satorijs/element, @satorijs/protocol;
  a second cordis copy breaks services). Check the native package with
  `native/platform.cjs` `resolveNativeRoot` and the loader's `loadNative`
  under `bin/llbot/node`, then swap directories with the old ones moved to
  `/root/LuckyLillia/plugin-backups/` (never inside `data/plugins`, which
  LLBot scans). Trust in `instances/default/plugins.json` is by name, so
  versions can change. Peers must stay within the core's plugin-sdk (9.2.2
  ships 1.3.3). The core (npm `@luckylillia-dev/luckylillia`) updates from
  the WebUI; offline, do what its `CoreUpdater` does: verify the tarball,
  stage it in `bin/llbot/.llbot-update/staging-<v>`, move each entry the
  package carries into place with the old one moved to
  `.llbot-update/backup-<old>` (never `data/` or the bundled `node`), write
  `installed-files.json`, and check startup in PRoot. The startup flags
  `ncc` passes are declared by the plugins' `llbot.launch` manifests.
- The controller starts it with `env -i` (no Hub secrets) and repeats the
  OneBot flags, so its HTTP API stays on `127.0.0.1:3000` and events post to
  the Hub. It sends events with `X-Signature` only when a token is set; the
  Hub verifies that HMAC. LLBot logs request tokens in plaintext, so this
  machine keeps the loopback link without a token.
- This project's LLBot plugin `modules/llbot-extensions/` (package
  `luckylillia-plugin-codex-remote-contact`) adds `get_mini_app_ark`,
  `add_custom_face`, `get_friend_requests`, `inspect_friend_request` and experimental
  `send_friend_request` / `join_group_request` (legacy JCE
  `friendlist.addFriend` and `ProfileService.GroupMngReq`; QQ may refuse
  them). `ncc llbot` copies it into
  `bin/llbot/data/plugins/codex-remote-contact/` when it changed and passes
  `--plugin`; a changed plugin needs an LLBot restart. LLBot logs
  `已注册 OneBot 扩展动作` on load. Still unsupported: labels on favorite
  stickers; NapCat's bridge-only pending list is covered by the native group,
  doubt and ordinary friend-request sync. Contact cards use native `contact`
  segments. Restart LLBot or the Hub only after reading
  `/api/maintenance` `agent.queue` in a separate step: a restart during a
  turn drops its `qq_chat.send` bubbles.
- memguard protects `LuckyLillia` and `/llbot/` processes; `ncc llbot`/`ncc qq`
  are reviewed as stack starts.

## Required workflow

1. Read `AGENTS.md`, the relevant authoritative document, and
   `git status --short --branch` before editing.
2. For a bug, inspect structured logs and trace the actual message lifecycle
   before changing code. State the cause, not only the symptom.
3. Run the narrowest relevant test as a baseline. Separate pre-existing
   failures from the requested change.
4. Make the smallest focused change in the owning module. Add a regression test
   for behavior changes.
5. Run `npm run verify` before handoff.
6. For a running-stack change, check active generation before restarting, then
   restart only the affected service and perform live acceptance.

Preserve dirty worktrees, `data/`, `runtime/`, local databases, `config/local.env`,
login files, profile files, and secrets. Never use reset, clean, forced checkout,
or broad deletion as an update strategy.

## Architecture boundaries

`src/server.js` is a transitional composition root. It may wire dependencies,
but new parsing, validation, domain policy, persistence, or independent
subsystems belong in focused modules.

| Area | Owner |
| --- | --- |
| Environment parsing and defaults | `src/config/` |
| Initial mutable state and startup composition | `src/app/` |
| Untrusted OneBot normalization | `src/channels/qq/` |
| HTTP dispatch and security boundary | `src/channels/http/` |
| Proactive interest and media enhancement | `src/qq-enhancer/` |
| Main model contract and tool guide | `src/qq-main-prompt.js` |
| Per-command host permission requests | `src/app/qq-host-command.js` |
| Two-model proactive approval | `src/qq-proactive-pipeline.js` |
| Ordinary interest cycle state | `src/qq-proactive-cycle-state.js` |
| Follow-up fusion | `src/qq-reply-steering.js` |
| Server-side history, old files, group files (`qq_context.archive`) | `src/app/qq-archive-tool.js` |
| App Server turn execution | `src/infrastructure/codex/` and `src/codex-app-server-turn.js` |
| Claude Code turn execution, child env | `src/infrastructure/claude/` |
| Engine-neutral turn deadlines, framing, child supervision, env helpers, QQ MCP tool server and bridge | `src/infrastructure/agent/` |
| Opt-in lean Codex config (off by default) | `src/infrastructure/codex/codex-lean-config.js` |
| Structured final output (inner thought, sticker, mood) | `src/infrastructure/codex/qq-agent-output.js` |
| Sticker search, reactions/recall, profile lookups | `src/qq-sticker-search.js`, `src/app/qq-sticker-tool.js`, `src/app/qq-message-tools.js`, `src/app/qq-lookup-tool.js` |
| Sticker favorites: MD5 dedupe, account-or-local storage, favorite tags | `src/qq-sticker-favorites.js` (`data/qq-sticker-favorites.json`, files in `data/qq-stickers`) |
| Bot mood, inner thoughts, daily routine | `src/qq-bot-life-state.js`, `src/qq-bot-daily-routine.js` |
| How mood and vocabulary show this turn (typing ideas, worn-out words, fresh expressions) | `src/qq-bot-expression.js` |
| Bracketed actions that must really happen (claims, evidence, refusal, stripping) | `src/qq-action-claims.js` |
| Per-turn token usage and prompt-cache hits in turn logs | `src/infrastructure/agent/agent-token-usage.js` |
| Core personality, affinity, `/好感度` | `src/qq-bot-personality.js`, `src/qq-affinity-command.js` |
| Character-card import/export (V1/V2/V3, PNG, CHARX, text) | `src/qq-character-card.js` |
| Videos, songs, voice, Bilibili (`qq_media`), the optional media components and their updates | `src/qq-media/`, `src/app/qq-media-tool.js`, `src/app/qq-media-services.js`, `scripts/media/` |
| Voice messages heard before routing | `src/app/qq-voice-transcription.js` |
| Human action rates and the per-turn action plan | `src/qq-human-action-stats.js`, `src/qq-human-behavior.js` |
| Background sub-agents (`qq_agent`) | `src/qq-subagents.js`, `src/app/qq-subagent-turn.js`, `src/app/qq-subagent-tool.js` |
| Delivery-mode prompt wording (`tool`/`final`) | `src/qq-reply-delivery-prompt.js` |
| Readable tool activity in logs | `src/infrastructure/agent/agent-tool-activity.js` |
| Drawing through Codex (`qq_draw.image`) | `src/infrastructure/agent/agent-drawing.js`, `src/infrastructure/codex/codex-image-generation.js`, `src/app/qq-draw-tool.js` |
| Routine activities and real experiences | `src/qq-bot-life-activities.js` |
| Planned chats (routine decides whom to reach out to) | `src/qq-bot-planned-chat.js` |
| Song/Bilibili/chat-record cards, dice, rock-paper-scissors, contact shares | `src/app/qq-card-tools.js` |
| Available-memory gates | `src/host-memory.js` |
| The Bot's own scoped language habits | `src/qq-bot-language-habits.js` |
| Subscription (Codex/Claude) interest judgments | `src/infrastructure/agent/subscription-model-task.js` via `runQqAgentBackgroundTask` |
| Dashboard advanced-settings validation | `src/dashboard-bot-settings.js`, `src/dashboard-admin-settings.js` |
| Settings persistence | `src/infrastructure/storage/settings-repository.js` |
| QQ memory and semantic recall | `src/unified-memory/` plus focused `src/qq-*memory*` modules |
| Dashboard source | `modules/mac-client/Resources/` and `src/dashboard-assets.js` |

Prefer pure boundaries with direct unit tests. Do not mix a broad move-only
refactor with a behavior change.

## Security and trust invariants

- `/api/onebot/event` trusts identity only after token or loopback peer + Host
  validation and OneBot normalization. Caller-provided owner fields are never
  authoritative.
- Allowed groups, owner IDs, administrator IDs, bans, and command permissions
  come from verified runtime settings. The main prompt intentionally fixes QQ
  `3784642920` as this project's developer; that project identity remains
  separate from verified owner and administrator authority.
- Owner authority is absolute. Administrators are privileged but are not owners
  and cannot grant administrators or perform ambiguous critical destruction.
- On Android the Codex QQ runner checks `/bin/true` through the turn's
  App Server with the exact workspace or read-only sandbox policy. A nonzero
  exit logs `agent.shell_probe` once per sandbox type and disables the native
  shell on new and resumed threads of that type until Hub restart. Keep
  the sandbox in place. Never replay a failed command on the host. Host
  failures log exit or timeout metadata without command output.
- Both engines expose `qq_runtime.host_command` for on-demand host execution.
  Only the original verified owner of an active, non-proactive reply may use it;
  each invocation authorizes one command, never a permanent sandbox change.
  The model decides whether human confirmation is needed from risk, target
  clarity and existing authorization, and must wait when an answer is necessary.
  Administrators retain project access; focus changes, model arguments and other
  participants cannot grant host authority. Keep call-id deduplication, isolated
  command env, deadlines, output limits and cancellation of the command group.
  Do not log command bodies, reasons or output. Native Claude restrictions below
  remain in place; this separate Hub tool is the owner-only host boundary.
- Keep the Hub loopback-only by default. Remote access requires explicit intent,
  an API token, safe CORS, and the existing network controls.
- Secrets stay in untracked environment/profile files. Never log or commit
  tokens, cookies, verification answers, message bodies for privileged writes,
  QR codes, or login data.
- QQ files and images must remain inside the active request workspace and pass
  realpath, type, size, and signature checks before delivery. Never weaken path
  or attachment validation.
- A visible claim that a QQ write action succeeded must follow the matching
  permission-bound tool and an explicit success result.

## QQ reply contract

### Routing and lifecycle

- Ordinary group messages are mention/reply driven unless a recognized command
  or the proactive-interest path authorizes a turn. Private messages use the
  normal reply path.
- A OneBot webhook slot covers parsing and remembering one event only:
  `src/channels/http/onebot-lifecycle-intake.js` answers NapCat once
  `processQqReplyEvent` calls `onAccepted`, and the judgment/turn continue
  tracked (shutdown waits for them like open requests). Holding the slot for
  whole lifecycles filled the low-profile queue (2 active, 8 pending) and
  NapCat events were refused with 429 and lost (2026-11-18).
- Only learned slang with at least two letters/digits/CJK characters starts an
  immediate interest judge (`isDistinctiveQqKnowledgeTerm`); “？”, “（”, “6”
  stay context only. They once caused 71 of 116 judgments in two days.
- One scope has one lifecycle from routing through delivery and cleanup. New
  Bot-triggering messages during generation enter the quiet-window fusion path;
  prefer steering, then interrupt/restart when steering cannot accept them.
- `/stop` cancels only the active lifecycle and its pending fusion batch.
  `/新对话` additionally clears the conversation-scoped context and reusable
  thread mapping.
- QQ tools reach both engines as a per-turn MCP server (Codex: thread
  `mcp_servers` config with `default_tools_approval_mode = "approve"`, because
  the Hub dispatcher stays authoritative; Claude: `--mcp-config` plus
  `ENABLE_TOOL_SEARCH=true` and `ToolSearch`). Schemas stay deferred until the
  model searches for a tool, so the prompt keeps only the one-line namespace
  index; put usage contracts in tool descriptions, not the prompt.
  `CODEX_REMOTE_CONTACT_AGENT_TOOL_TRANSPORT=dynamic` keeps App Server dynamic
  tools with `deferLoading`.
- The main model speaks through `qq_chat.send` (`src/app/qq-chat-send-tool.js`,
  default `CODEX_REMOTE_CONTACT_QQ_REPLY_DELIVERY=tool`): each call delivers
  bubbles/attachments/sticker to the original conversation at once through
  the same parser, attachment import, guards, addressing and senders as a
  final reply (later sends default to plain, workspace kept), resets the
  interest cycle on delivery, and returns the receipt. It is the one
  always-loaded tool (`_meta["anthropic/alwaysLoad"]`; no `deferLoading` as a
  Codex dynamic tool) and has its own per-turn limit (12). The final output is
  then private (`qqAgentToolModeOutputSchema`: innerThought, sent/silent,
  affinity, mood); the lifecycle records all receipts as one exchange and
  never resends. Native commentary is only logged. Markdown links are
  flattened to "text URL" before delivery (`src/qq-markdown-links.js`, code
  spans untouched) because QQ shows them raw. Repeats of delivered
  content, late calls, and stale cold/private outreach sends are refused; a
  turn that spoke and then failed sends one "rest did not finish" notice.
  `final` restores the single structured reply; turns without QQ tools,
  non-OneBot turns and owner/administrator file and image tasks always use it.
  Sub-agent report turns run with source `onebot` so they are delivered.
  The session owns its end: `finalize()` (memoized summary the lifecycle
  records), `appendNotice()` (once, only after a delivered send); server.js
  only wires `attachQqChatSendSession`, `getQqReplyDelivery` and
  `getQqChatToolDelivery`. Every mode-dependent prompt sentence lives in
  `src/qq-reply-delivery-prompt.js`; the Claude adapter tells the model which
  mode it is in (`formatClaudeAdapterInstructions`, keyed on the
  `qq_chat__send` MCP tool).
- Persistent thread reuse requires the stored tool fingerprint to match. MCP
  tools are re-listed on every `thread/resume`, so all MCP catalogs share one
  transport fingerprint; dynamic tools are fixed at `thread/start` (Codex
  0.158+), so their exact catalog is fingerprinted. The configured reply
  delivery (`tool`/`final`) is part of the MCP fingerprint, so switching it
  replaces each persistent thread once; a turn without tools keeps it. Changed dynamic catalogs, a
  transport switch, or unknown fingerprints start a new thread with the
  complete current context; preserve QQ memory and old Codex history. Verify
  unchanged resume and one-time replacement after App Server upgrades. Claude Code
  session ids live in the same mapping as `claude:<uuid>`; the Codex path drops
  them after an engine switch, and a missing Claude session is rebuilt once
  with the full prompt.
- Delivery is receipt-bearing. Only confirmed bubbles enter sent-message memory;
  failures are retained separately for the next turn.
- Every reply turn, including persistent resumes, must receive its current task
  input/output paths. Ordinary file attachments must already exist under that
  output directory; rejected paths produce a warning and failed receipt even
  when the accompanying text was sent. Do not auto-import ordinary files.
  `qq_chat.send` attachments may instead carry text `content` + `name`
  (512 KB each, 1 MB per send); the Hub writes it into the output directory
  (`src/app/qq-outbound-attachments.js`), because the Codex non-owner
  sandbox on PRoot fails file writes. Right before sending, output-directory
  pictures QQ cannot show become PNG (`src/qq-enhancer/convert-image.js`,
  signature-based; SVG via `rsvg-convert` after refusing entities, external
  stylesheets and non-`#`/non-raster-`data:` references; BMP/TIFF/ICO/AVIF/
  HEIC via `magick` with a fixed coder); non-pictures and failed renders go
  as files with a receipt note. Upload timeouts follow NapCat's own
  (10 s + size at 256 KB/s), and local paths reach NapCat as `file://` URIs
  with `%` escaped (NapCat decodes them). Never render SVGs through
  ImageMagick or loosen the SVG reference check. Segment-less OneBot
  messages (QQ's "file received" tip after a private file send arrives as
  one from the peer) are dropped before routing (`isEmptyOneBotMessage`).
- Protocol output budgets (Codex 8 MiB, Claude 64 MiB) scale with the
  messages a turn answers (`scaleProtocolBytesForWorkload`: +25% per extra
  message, max 3x): the starting batch via `workloadMessageCount`, steered or
  replacement batches via `steer`/`restart(input, { messageCount })`.
  Natively generated pictures echo as base64 in imageGeneration items, legacy
  `image_generation_end` events and raw `image_generation_call` items;
  `protocol-image-budget.js` gives each drawn picture (6 per turn, 24 MiB
  each) a finite echo allowance, only when first seen inside such an item.
  Never widen it to text or unlisted pictures. Before this, one drawn picture
  failed chat replies with `CODEX_APP_SERVER_OUTPUT_LIMIT`. A failed reply
  must not promise an automatic retry that does not exist.
- Drawn pictures are delivered by their saved path: prompts
  (`QQ_GENERATED_IMAGE_DELIVERY_RULE`) tell the model to list the
  `generated_images` path in `attachments`, which the Hub validates and
  imports, and never to copy, convert or encode the picture as text. On this
  PRoot host the non-owner sandbox fails every shell command (bubblewrap:
  "unsupported host mount at /tmp/codex-daemon-0/…") and file edits, so
  models used to retry writing the picture's base64 through `apply_patch`;
  each `fileChange` echo carries the whole text twice and failed the reply
  with `CODEX_APP_SERVER_OUTPUT_LIMIT` (2026-11-07/08). Never widen the image
  budget to text to hide that.
- A "stack until the draft is complete" follow-up mode was tried on
  2026-11-07 and reverted the same day at the user's request: in busy groups
  the finished draft kept being rewritten and replies were delayed for
  minutes. Keep the five-second steer-first fusion.
- `qq_context.history` reads only the Hub's rolling buffer.
  `qq_context.archive` (`src/app/qq-archive-tool.js`) pages/searches the
  original conversation's NapCat server history (`before` cursor, search
  scans at most 500), numbers files `hf-N`, pictures `hi-N`, group files
  `gf-N` and folders `gd-N` per turn, and downloads/inspects only listed
  selectors through `downloadQqInboundFile` and `executeQqImageMemoryTool`.
  It never follows cross-session focus, keeps only bare file names and
  http(s) URLs for archived pictures (no local paths), and logs counts only
  (`history.archive`).
- `qq_context.history` keyword or `userId` searches also cover other sessions.
  Every cross-session hit must name its session, selector, line, time and
  sender. Ordinary requesters reach groups and their own private chat; other
  people's private chats require verified owner or administrator authority.
  Named `sessions` targets resolve only among permitted scopes, so names never
  reveal a hidden private chat. Log counts only, never terms or message bodies.
- Earlier images stay selectable in the original group/private scope while
  within five minutes OR the latest 20 raw messages (before repeat compaction,
  including text and Bot replies). Keep the full five-minute storage window
  even when it exceeds the ordinary transcript count target. Prompts expose a
  paged image directory; `qq_context.images` rechecks eligibility and returns
  validated visual input on demand. It must not follow cross-session focus.
  Preserve task-input realpath, type, size and signature checks, refresh the
  directory on persistent resumes/fusion, and clear references on `/新对话`.
- The model may choose `qq_context.images` with `mode: "compressed"` when an
  original exceeds the machine budget or a preview is sufficient. Keep the
  bounded source download, decoder memory/time/thread/disk limits, validated
  output path/type/signature and explicit detail-loss/first-frame disclosure.
  Compression uses local ImageMagick (`magick`); missing support fails clearly.
  A validated task-input path may be used by the engine's native image reader
  when dynamic-tool images are not displayed. Never expose it in QQ replies.
- App Server echoes dynamic-tool image data in protocol notifications. Keep
  the ordinary 8 MiB output cap and a separate finite allowance only for exact
  image data URLs supplied by this turn (up to four echoes per tool result).
  Duplicate call ids must not replenish credits; unknown images, text and
  unfinished frames remain bounded. Cover large/multiple image echoes and
  exhausted credits when changing the NDJSON reader or tool-result path.
- Person impressions carry QQ avatar memory. A single-worker bounded queue
  downloads a speaker's avatar through the safe-fetch policy (2 MiB, 3-day
  recheck, failure backoff) into the content-addressed
  `data/qq-memory-images/` store. Text features are the default evidence and
  bind to the exact described image id; a changed avatar moves old features
  into bounded history. Background description is one read-only, tool-free
  vision turn per batch (at most 6, every 30 minutes, `avatar-features` AI
  task); two failed attempts park an avatar until it changes. Never infer a
  real person's identity or sensitive attributes, and never treat an avatar
  match as a photo of that person.
- `qq_search.images` exists only with a Tavily key and web lookup enabled.
  Only URLs from this turn's search results can be downloaded, through the
  safe-fetch policy, into the task output directory; keep the signature/size
  checks and the inspect-before-send guidance. Sending still goes through
  validated structured attachments.
- `qq_media` (analyze/music search/bilibili) is bound to the original
  conversation. `analyze` merged the old parse/video/audio/music-listen
  tools: `using` (info/frames/speech/voice/music/subtitle/audio_file) is the
  Bot's choice, empty means automatic by media kind (video: frames+speech,
  voice: speech, song: music, audio file: music with song tags/lyrics or
  >= 90 s, else speech); a video's sound works without frames, and
  `audio_file` writes an .m4a into the turn output directory. Sources are
  turn selectors (`video-N`/`music-N`/`audio-N` from the message, quote,
  forwarded records and, for QQ videos/voices, earlier messages inside the
  image window: 5 minutes or the latest 20), `bili-N`/`song-N` results from
  this turn, or video links (Bilibili/Douyin/Kuaishou/YouTube/AcFun/Xigua/
  Weibo/Xiaohongshu/Zhihu) and song links (NetEase/QQ Music/Kugou/Kuwo) that
  appeared in recent messages; never arbitrary hosts (yt-dlp must not reach
  loopback). The Bot may also choose a file: `file-N` (QQ files of the
  message/quote, same selectors and download cache as
  `qq_context.download_file`) or `path` inside the turn's task workspace
  (realpath inside the root, non-empty regular file, media download cap);
  ffprobe, not the name, decides audio/video, and cover art is not video. Songs resolve through Meting (fixed platform API hosts only);
  song audio is downloaded only from the platforms' media hosts through the
  safe-fetch policy, and a music card's stream URL never enters visible text.
  `info` is metadata only and never counts as watching or listening. One
  media job runs at a time (two queued), every child has a deadline and
  output cap, and a job is refused below
  `CODEX_REMOTE_CONTACT_MEDIA_MIN_AVAILABLE_MB`. Storyboard sheets are
  revalidated images inside the task workspace; manifests hide local paths.
  Missing components make the tool say "not installed", never pretend.
- Media component updates: the Hub checks npm "latest" and yt-dlp's release
  redirect every 12 h in-process (no child); compatible releases and newly
  added components install through `install-media-tools.sh update` (self-test,
  rollback, failed versions not retried) only while idle, inside
  `CODEX_REMOTE_CONTACT_MEDIA_UPDATE_WINDOW` (3-6) and above 1500 MB; the
  update child gets an allowlisted env (no Hub secrets). Otherwise the
  `update-pending` marker makes both controllers run `apply-pending` before
  the Hub starts. Pinned ONNX models are never auto-changed. `/转文字` (quote
  a voice message) answers with the transcript and bypasses the
  unheard-voice routing gate.
- When the Codex catalog reports audio input, eligible directly addressed
  single voices can use validated localAudio instead of ASR.
- Codex video uses the authenticated Video Understanding app when available.
  Verify both tools and openai/fileParams in the active thread. Use an app
  mention and the model's get_metadata and video_view calls for local uploads.
  Raw mcpServer/tool/call does not upload file parameters. Only validated
  input downloads are handed off, never model-supplied workspace paths.
  Selected files may be uploaded to OpenAI. No separate video API is used.
  Missing access, lean mode and a retry of the same window use local tools.
  Claude keeps its local media pipeline. Test with synthetic files only.
- Other voice messages that trigger the Bot are transcribed before routing (two
  clips, 90 s, one deadline); only a heard voice lifts the old "voice ignored"
  gate. NapCat `get_record` converts SILK; transcripts are untrusted material.
- `qq_agent.manage` sub-agents run on a separate turn runner and limiter, are
  never a scope's active generation (no fusion into them), cannot spawn
  sub-agents, post in QQ, change settings or use host commands, and are
  visible only to the opening scope plus owner/administrators. The finished
  report becomes one non-proactive report turn in the original scope after it
  is idle, with copied attachments; jobs wait for
  `CODEX_REMOTE_CONTACT_SUBAGENT_MIN_AVAILABLE_MB` and live in memory only.
- Routine segments may carry `kind` + `plan`; while the Bot is idle and
  memory allows, one life sub-agent per segment really does it (daily runs and
  gap bounded) and records a first-person experience shown in later context.
  The Bot's own Qzone posts/comments and ordinary friend requests are capped
  per day in `data/qq-bot-life.json`; owner/administrator requests are not.
  `/发动态 … | 图片=输出` attaches only pictures from this turn's output
  directory (including this thread's newly generated images), revalidated.
  Requested and routine posts share `QQ_QZONE_POST_GUIDE`. Drafts stay in
  chat. Scheduled posts and comments use fixed slider descriptions only for
  voice. Keep private relationships, raw cards and chat examples out. Record
  the act of creating fiction without treating the plot as lived experience.
- Routine variety uses recent activity counts and skips duplicate plans.
  Kinds are surf/meme/video/music/read/browse/learn/qzone/post/
  draw/chat; the planner gets a random day flavor, suggested kinds, yesterday's
  kinds and recent experiences, and each segment says `online`. Spontaneous
  cold-group/private outreach is skipped (`routine_offline`) while the current
  segment is offline; replies are unaffected.
- Surfing can follow Bilibili discovery into `qq_media.analyze` with a
  `bili-N` selector. Metadata alone does not establish a viewing experience.
  The isolated `meme` segment uses the activity budget once per routine day,
  up to four distinct web queries, and at least two matching result URLs.
  `src/app/qq-meme-study.js` permits at most one new public entry, never
  replacement or eviction. Never put chat context in this task.
- `src/qq-proactive-topics.js` varies openings with recent actual outreach.
  Open conversation can include improvised jokes, playful hypotheticals
  and original writing. Claims about real events and origins need evidence.
  Keep source checks in knowledge ingestion. Neither delivery path needs a
  second model pass. Cancel stale outreach when activity resumes. The first
  speaker after an explicit group topic can enter normal follow-up judgment
  without a reply target.
- Planned chats: `kind=chat` names one `contact` (`private:QQ`/`group:ID`)
  from the candidates offered to the planner (names, relationship labels,
  timing, never message text); the parser drops others and caps them at
  `CODEX_REMOTE_CONTACT_LIFE_CHATS_PER_DAY`. When due (own daily count, not
  the sub-agent gap) the Hub applies hard blockers (two unanswered Bot
  messages, already talking, outside usual hours), then the existing
  private/cold-group judge with `routinePlan` must approve and the main model
  may stay silent; requires proactive chat and the interest model enabled.
  A chat segment's contact and plan are visible only in its target scope.
  Logs carry kind, target type, outcome and reason only.
- Drawings: with an engine whose `imageGeneration` capability is true,
  routines may contain `kind=draw`; the life sub-agent draws and the Hub
  stores that turn's generated pictures in `data/qq-bot-drawings/` (index in
  `data/qq-bot-life.json`, 30 max, unreferenced files pruned). Chat drawings
  are saved scoped to their conversation; `qq_context.images` serves both
  conversation images (`image-…`) and drawings (`d-…`, only those visible in
  the original conversation; background turns reach drawings only), and its
  `use` action copies either into the turn's output directory.
- The per-turn action plan (react, reaction-only, poke back, watch, listen,
  favorite) follows measured human rates from `data/qq-human-actions.json`
  (anonymous, per scope, the Bot's own actions excluded) or defaults; it is a
  suggestion, and actions still count only after tool success.
- Keep the compact interaction guide in `src/qq-turn-actions.js` aligned with
  the authorized specs on new and resumed turns. Only successful gesture
  types enter the five-minute conversation history (last four). Identical
  reactions, pokes and cards share per-event receipts via
  `src/app/qq-turn-effects.js`. Preserve separate plays of dice and rps.
  A visible gesture can finish a turn without a text announcement.
- The speaker fallback in `src/unified-memory/qq-memory-items.js` supplements
  semantic hits with three recent personal notes and two active short-term
  notes. Keep group-member, private and current-speaker checks. Search the
  full permitted knowledge range before limiting results. Preserve short-term
  ids for detail and overwrite, including on fused follow-ups.
- `qq_self.memory` uses `src/qq-self-memory.js` and the existing Bot life writer.
  Only the active original reply scope can search, remember or forget.
  Keep notes local to that scope (32 per scope, 512 total, up to three in
  the prompt), separate from persona changes, task execution and transient
  thoughts. Never log note contents. Test concurrent writes and rollback.
- Incoming sticker labels remain drafts until an explicit favorite. Match
  inspected and saved bytes before applying tags. Repeated immutable media
  analyses reuse a text receipt only after source authorization. Keep file
  revalidation and permit different windows, modes and exports.
- `qq_sticker.manage` searches the merged sticker catalog on demand (the
  prompt carries only its size) and returns stable `#ref`s derived from the
  label store's identity; `inspect` returns real visual input in the same tool
  result. Stickers are sent through the structured `sticker` field as their
  own final bubble. `qq_message.act` reacts to the current/quoted group message
  (at most two per turn) or recalls the Bot's own confirmed message from the
  last two minutes (in-memory ledger at the lowest send layer). Its cards
  (two per turn): song cards pass title/singer/cover with the platform id
  because NapCat's primary music signer rejects a bare id; Bilibili cards
  accept only a BV/av id or b23.tv link, fetch facts from the Bilibili API and
  sign through `get_mini_app_ark` for the canonical www.bilibili.com page;
  chat-record cards use the Bot's own QQ id and nickname for every node.
  `qq_context.lookup` reads member/group/notice/essence facts only for people
  who appeared in the conversation and never returns sex, age or location.
  These and `qq_self.state` stay bound to the original conversation.
- `qq_memory.avatar` and `qq_knowledge.image` are visual tools bound to the
  original conversation like `qq_context.images`. Avatar candidates follow
  person-impression visibility (group members seen there plus quoted/@/named
  people; a private chat exposes only the contact and named people). `record`
  requires an `inspect` of the same avatar in the same turn. Knowledge
  pictures (at most 4 per scoped variant) come only from the current image
  directory, follow knowledge write scopes, and survive text edits. Every
  memory-image read revalidates size, signature and hash; prune only
  unreferenced files older than one hour and only when both owning stores
  loaded safely. Proxy fake-IP machines need
  `CODEX_REMOTE_CONTACT_SAFE_FETCH_MODE=proxy-compatible` for avatars,
  Bilibili and songs. This phone's proxy answers every name with
  `198.18.x.x` plus a `fc00::` IPv6 fake address; the policy drops that ULA
  answer only when a 198.18/15 answer accompanies it (before 2026-12-10 it
  blocked every Bilibili/avatar fetch even in proxy-compatible mode).

### Proactive interest

- The interest model is a bounded background gate. It decides whether to start;
  the main model reads the original message, quote, latest context, images,
  memory, and persona and writes any visible content.
- Persona → Learning → Interest triggers controls QQ nickname following,
  custom triggers and ignored learned terms. Use the effective list for
  matching, the dashboard and the judge. Confirmed renames retire the old
  keyword, even across persona regeneration. Explicit mention aliases stay
  separate. Test with synthetic names and never rename a live account to test.
- Ordinary unmentioned messages share a persisted per-group pending cycle.
  Message-count and non-empty minute thresholds are alternative triggers for
  the same cycle; empty cycles never call the provider.
- After a delivered Bot reply, same-sender continuation candidates use both an
  adaptive 3-12 minute window and an adaptive 2-6 message cap. Rapid messages
  share a five-second quiet batch. Reaching the cap seals direct intake but
  must not judge early; later rapid traffic renews the quiet timer and remains
  available in rolling context. Freeze only after five continuous quiet seconds.
  Freeze intake before exactly one interest-model call, and never reopen that
  Bot-reply anchor during or after the judgment. Timing/count statistics only
  bound candidacy; the model must confirm semantic continuity before the main
  model starts. Approved later messages may join the active main-model fusion
  buffer without another interest call. Messages directed to someone else,
  commands, topic shifts, and expired windows stay on their normal route.
- Human messages arriving during an ordinary judge remain pending and are
  already present in rolling context. If the judge approves, activity alone
  must not discard that approval; start the main model with the latest remembered
  context. A confirmed Bot delivery still supersedes an older pre-delivery judge
  without consuming post-delivery messages.
- The main model retains structured `status: "silent"` when, after reading the
  real context, it has no worthwhile response, is unwilling to continue, or
  safety requires silence. Do not silently revoke approval in Hub routing before
  the main model receives the turn.
- The ordinary judge may see at most two pictures from the judged messages as
  small JPEG previews prepared lazily right before the provider call (10-second
  budget, optional on failure). `..._JUDGE_VISION=auto` tries once per
  provider/model, resends the same judgment as text on an image rejection
  without spending the format retry, and remembers that model; `off` sends no
  pictures. A picture alone never justifies approval.
- Ordinary group and private-outreach judges may receive bounded cross-session
  material from `src/qq-cross-session-search.js`: the sender's recent messages
  in other sessions plus semantically related records, each labeled with its
  source session. Load it lazily only before a provider call, keep it optional
  on failure, and never include third-party private chats in background judges.
- Cold-group and private-outreach results retain their activity-staleness guards.
  Persist each check's pre-judgment human-message watermark; without newer human
  messages, cooldown expiry, Bot activity and restarts must not call the provider
  again. Preserve human messages arriving during judgment; legacy state falls
  back to the previous check time.
  A decline, provider failure, invalid structure, missing credential, or missing
  two-model approval never starts visible proactive chat.
- Providers `codex` and `claude` run each judgment as one tool-free, read-only,
  ephemeral structured turn on the local CLI login (subscription quota) through
  `runQqAgentBackgroundTask`, in a dedicated bounded slot pool (default 1 slot,
  3 queued, refusal when full) that never uses or blocks the reply limiter.
  Their timeout is a whole-turn deadline including the CLI cold start. Strict
  agent Schemas drop `maxLength`/`minLength`; validators keep the limits.
  The custom provider's URL is loopback-only because it receives the key.
- Interest-model output must not contain a reply draft or style instructions.
  Invalid structure gets at most the documented format retry; transport failures
  and rate limits are not blindly retried.
- Punctuation and functional-phrase counters produce only group/member
  candidates and assign no meaning. Summary/style main-model tasks merge every
  stable term, phrase, or punctuation meaning into scoped `slang` variants.
  Keep memes in `meme`. Automatic writes require actual group member text
  or web search results. Never use the Bot's own outputs as evidence. Language profiles retain only structural usage,
  confidence/evidence, boundaries, and knowledge-title references;
  deterministic fallback must not manufacture slang meaning.
- Keep these paths observable through structured operations:
  `interest.follow_up_batch`, `learning.language_statistics`,
  `learning.style_review`, `memory.scope_summary`,
  `memory.knowledge_update`, `memory.person_promotion`,
  `memory.avatar_refresh`, `memory.avatar_features`,
  `memory.knowledge_image`, `memory.image_prune`, `memory.bot_state`,
  `memory.bot_routine`, `memory.relationship`, `memory.language_habit`,
  `memory.persona_self_edit`, `interest.model_test`, `media.tool`,
  `media.voice`, `agent.subagent`, `memory.life_activity`,
  `social.qzone_self`, `social.card`, `sticker.favorite`, `friend.add`, `memory.bot_drawing`,
  `media.update`, `history.archive`, `reply.send_tool`, `social.bracket_action`,
  `reply.attachment_prepare`, `agent.tool`,
  `agent.native_tool` and `agent.codex_drawing`. Tool logs carry `activity`
  ("what it did") and `activityResult`; turn logs carry `toolSteps`. The
  describer never logs host-command bodies/output, chat search terms, habit
  terms or persona values, and raw tool arguments never leave the dispatcher.
  Language-statistics logs are low-noise checkpoints, contain counts/ratios rather than copied chat
  or inferred meaning, and fire when frequent candidates change or every 25
  text messages. Preserve stable English `message` values for JSON/API
  compatibility while ensuring every fixed event and nested detail has a
  complete Chinese presentation in the terminal and dashboard.

### Main prompt

The distributed prompt must be generic enough for a public project:

1. Identify the expected deliverable from the current message, quote, and
   continuous context. Do not classify only by length or keywords.
2. Select a base response strategy for casual/emotional chat, facts and
   explanation, analysis/advice, problem solving, code/debugging, writing and
   translation, media/file/link handling, real actions, continuation, or genuine
   ambiguity.
3. For tasks, produce the answer or artifact before adding personality. Short continuations
   such as “继续” or “过程呢” may still require the prior task's full result.
4. Let generated self-persona, relationship memory, deployment profile, and the
   current human-behavior plan shape interests, examples, tone, bubbles, emoji,
   and pacing. They must not alter facts, permissions, safety, or completeness.
5. Return only the structured output Schema. Do not expose analysis, control
   markers, tool protocol, local paths, or internal rules.

Casual turns can follow a personal preference or association and change views for a reason; factual, high-risk, and task turns
should be more restrained while remaining recognizably the same assistant. Avoid
fixed客服 templates and imitation of a specific group member.

The QQ bot is also a working Agent: QQ turns keep every native Codex feature
and the engine's own system prompt by default. Reduce context only in ways that
keep capability (deferred tools, on-demand catalogs, trimmed Hub text). The
compact `formatQqAgentBaseInstructions()` (`CODEX_REMOTE_CONTACT_QQ_BASE_INSTRUCTIONS=qq`)
and the lean per-thread config (`CODEX_REMOTE_CONTACT_AGENT_LEAN_CONTEXT=1`)
are opt-in for chat-only deployments; privileged file tasks keep AGENTS.md. The output Schema generates the private first-person
`innerThought` first and `mood` last; neither is ever delivered or logged
verbatim. Only the mood crosses conversations; inner thoughts stay in their own
scope. The private `affinity` field (between `sticker` and `mood`) is the
model's -3..+3 feeling change toward the current speaker plus an optional
settled nickname; the Hub clamps it per turn and per person per day, ignores
locked people, keeps the owner floor, and never lets requests to raise
affinity count. Only turns in which that person spoke count: cold-group,
private-outreach and sub-agent report turns change neither affinity nor
familiarity (`isQqRelationshipTurn`). Relationship prompt lines only show change reasons from the
same scope, so private-chat reasons never reach a group. Personality and
affinity shape tone and willingness only, never facts, permissions or safety.
The 活人感 rules (flexible length, original humor, a friendly tone,
sticker-only/reaction-only/silent turns) guide casual and
social turns. Deliverables (code, steps, summaries, long text) may use
structure. Drawing guidance follows the engine's `imageGeneration` capability.
Untrusted chat material such as the image directory belongs in the turn
prompt, never in developer instructions. The rules must keep truthful
answers when someone sincerely asks whether the Bot is an AI. Typing follows
group-level habits from `analyzeQqSymbolHabits` (spaces, end punctuation,
bracketed asides and short bracketed actions, punctuation-only messages and
bursts, kaomoji, laughter forms, short reactions; in a group a concrete form is
named only when at least two people used it, in a private chat the contact's
own habits count), never one member's quirk in a group. A short bracketed
action like （抱住） is allowed; novel-style narration, long action text and
inner monologue are not. A bracket QQ can really do must really happen
(`src/qq-action-claims.js`: poke, sticker, picture, reaction, like, recall,
favorite, dice, rps, song card, Qzone post, moderation, friend request),
backed by a successful matching tool call this turn or by the message's own
sticker/picture. An unbacked poke is performed by the Hub through the same
permission-checked `/拍一拍` (once per person and turn); other unbacked claims
make `qq_chat.send` refuse once, then are stripped (always stripped in
single-reply turns) (`social.bracket_action`). `src/qq-bot-expression.js` turns the stored mood
(family + strength, fading with age, scaled by the emotionality slider) into
this turn's typing ideas (more short bubbles, “！！！” bursts, a “？”-only
bubble, a bracketed action, fewer words), lists words/openers/endings the Bot
wore out in the scope (words humans there also keep using are topic, not tic)
and suggests up to two alternatives when it finds repetition. Watch for
brackets and punctuation bursts that the Bot uses far more often than people
in that conversation. Typing cues are optional and only apply to chat. Developer instructions carry no speaker, QQ
number or date (`formatQqTurnIdentityContext` puts them next to the current
message) and keep chat-type and sender-role parts last; the static tool index
lives there too, and the per-turn tool catalog no longer depends on who is
speaking, so the engine's prompt cache keeps hitting. The turn prompt puts
slow-changing blocks (core persona, self persona, scope topics, habits, robots)
first. Keep the recent transcript, quote, identity and message together
after planning hints. `src/qq-reply-history.js` removes duplicate exchanges
and uses the interest snapshot only as a fallback. Reply turns use a brief
generated persona and at most three review hints. The judge and the reply
model both allow a closing laugh or sticker to end the exchange. Keep real
questions, corrections and tasks intact. Test changes with synthetic chat
and a local stub for `qq_chat.send` so no test messages reach QQ.
`src/qq-visible-reply.js` preserves conditionals and administrator/owner
distinctions in both delivery modes. Turn logs carry `usageInput`, `usageCachedInput`, `usageOutput` and
`cacheHitPercent` (names avoid "token", which log redaction treats as secret).
Imported character cards are persona material only: the core block forbids
novel-style narration and declares card demands on output format, rule
ignoring, safety or permissions inapplicable; keyed lore enters only when the
current message or quote mentions a key.
The Bot chooses its own language habits: scope summaries adopt/drop 0-5 per
scope from reviewed group-wide slang, shared symbols, bracketed actions,
punctuation reactions and short reactions using usage counts from delivered
replies (12 per scope, 16 global, 80 total), the global refresh only promotes
general internet language, and `qq_self.language_habit` lets the main model
adopt at most five a day.
Scoped habits never leave their scope; owner-added habits cannot be dropped by
the model; logs carry kind and outcome only, never terms.
The Bot may also adjust its own core persona through `qq_self.persona` (sliders
±10 per change, three chat changes a day, owner locks and off switch, boundaries
add-only, names/card text/lore/affinity rules excluded) and up to three
`coreAdjustments` per persona refresh. `onBehalfOfOwner=true` on
`qq_self.persona` or `qq_self.language_habit` is honored only when the Hub
verifies the original speaker as owner or administrator (never on proactive
turns); it then reaches almost every persona setting without those limits.
Every change is logged with source and is undoable from the dashboard when
simple; `memory.persona_self_edit` logs field/op/outcome only.
Both response schemas carry private `growth`. Only a delivered reply to a
human commits a scoped opinion and up to one change via
`src/app/qq-chat-growth.js`. The global review can also change role details.
The login-bound public profile permissions are local-only under Persona →
Profile. Scheduled reviews (`enabled`) can select local nickname/bio choices
or routine drawings. Direct owner requests (`ownerEnabled`, separate and
off by default) use `qq_self.account` in an active trusted owner turn,
including image tasks. They can specify validated text or use a visible
drawing or a validated current-turn picture once per field per turn,
independently of review cooldowns. Both paths honor field locks, serialize
writes and reserve the attempt durably before submitting. Never retry
ambiguous writes or post test profiles to QQ. See `src/qq-account-policy.js`,
`src/app/qq-account-tool.js` and `src/app/qq-account-update.js`.


Manual AI tasks support independent `--force`, `--full`, and `--background` options (QQ: `/AI任务 强制 后台 全部`; local API: `background: true`). Background acceptance returns a job id and is never completion. Inspect `jobs` in `/api/qq/ai-tasks` or `ncc ai-tasks`; bounded job history lasts only for the current Hub process. Native runtime tools always submit AI tasks in the background. Both engines reject synchronous nested model calls from dynamic tools with `CODEX_NESTED_TURN_BLOCKED`; never raise global concurrency to hide that deadlock. Background work retains the normal limiter, task locks, permissions, and deadlines.

## Agent engines

`CODEX_REMOTE_CONTACT_AGENT_ENGINE` (`codex` or `claude`) selects the engine;
the engine table in `src/infrastructure/codex/qq-turn-runner.js` is the only
switch point. The Claude adapter `src/infrastructure/claude/claude-code-turn.js`
keeps the exact `runCodexAppServerTurn` contract (options, result,
`steer`/`restart`/`interrupt` controls, and `CODEX_*` error codes) so prompts,
tools, output parsing, fusion, and recovery above it stay engine-neutral. Keep
it that way: do not branch on the engine outside the runner, config,
maintenance status, and controllers. Both adapters build on
`src/infrastructure/agent/` for deadlines, NDJSON framing, child supervision,
tool-result normalization, errors, and env helpers; change shared behavior
there instead of in one adapter. Engine display facts and capability flags
(`reportsQuota`, `modelCatalog`) live in
`src/infrastructure/agent/agent-engines.js`: outside the runner, check a
capability rather than an engine name. Agent turn, tool, progress, and model
output logs use the `agent` category with `details.engine`; legacy `codex`
entries are read as Codex agent entries. `/api/state` `ai.active*` and
`/api/maintenance` `agent` describe the engine actually running, and the
dashboard, QQ `/状态`, and menu show it.

Claude invariants that must not be weakened:

- Every turn runs `claude -p` with `--restricted`, `--setting-sources ''`,
  `--strict-mcp-config`, `--permission-mode dontAsk` and
  `--permission-prompts none`, so the operator's personal settings, hooks and
  claude.ai connectors never reach QQ users and file tools stay inside the cwd
  and the turn's writable roots.
- Bash is offered only when the caller passes `shellAccess` (verified owner or
  administrator file tasks). Claude has no OS sandbox around Bash, unlike the
  Codex workspace-write sandbox.
- WebFetch is never offered; it could reach loopback OneBot/Hub APIs.
  WebSearch follows `webSearchMode`.
- QQ tools reach the Hub only through the per-turn MCP bridge and its
  private Unix socket, and run through the same `onDynamicToolCall` dispatcher
  with the original sender's permissions; Codex uses the same bridge.
- The child env comes from `buildIsolatedClaudeChildEnv`: an allowlist plus
  non-secret `CODEX_REMOTE_CONTACT_*` markers. Connection keys come from the
  optional `~/.claude/ncc-profiles/active.env` profile, otherwise the machine's
  `claude` login is used.
- Claude's model and effort are dashboard-editable (`ai.claude` in
  `data/settings.json`, validated by `src/infrastructure/claude/claude-settings.js`);
  `CODEX_REMOTE_CONTACT_CLAUDE_MODEL`/`_EFFORT` are only defaults. The runner
  reads them per turn through `resolveEngineSettings`. With Claude active the
  dashboard reads the Codex model list only on "refresh" (`catalog.peek()`
  otherwise), so opening settings never starts a codex process.
- All Bot model calls launch in `runtime/QQ-Bot` with distinct sessions.
  Keep the shared cwd empty and task inputs and outputs in separate sibling
  workspaces. Pass the roots explicitly and preserve per-scope resume policy.
- `/路由` or `/route` lists single-reply model choices. The separate `route`
  permission defaults to owners and Bot administrators. A selector plus text
  or a quote goes through `src/qq-route-command.js`. The reply lease carries
  the model and effort. Keep manual turns separate in steering, send-time
  fusion and dequeue, including when automatic routing is disabled. Verify
  `agent.turn` has `modelTier: "manual"` and the next reply uses normal routing.
- Optional dashboard small talk routing (`ai.routing`, off by default) skips
  routing when the active engine's effective model and effort match. When
  tiers differ, the ordinary group interest check also returns `tier` for
  eligible text. Direct chats and mentions use conservative local greeting
  detection. Never start a separate model call for routing. Missing or invalid
  tiers, media and batches use main. See `src/qq-reply-model-router.js`.
  Check `agent.turn` fields `modelTier` (casual/main), `model` and
  `reasoningEffort`. Follow-ups to a casual turn wait for send-boundary
  fusion on the main model. The background tier is independent.
- Hub-internal background tasks (self-persona/scope summaries, style reviews,
  routine planning, avatar descriptions, life sub-agents) pass
  `modelTier: "background"` and run on `ai.background`
  (`src/infrastructure/agent/agent-background-settings.js`): empty fields
  follow the reply settings, the effort defaults to `medium`. On 2026-12-03..06
  they were about a third of the Claude quota at opus/high (persona refreshes
  alone wrote ~8K output tokens each). User-requested work and the main
  model's knowledge-deletion review keep the reply tier.
- Claude children get `CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS=1`; task
  workspaces are inside the checkout, so otherwise every QQ turn carried the
  operator's git status and git user name. Claude Code already uses a 1-hour
  prompt cache on the subscription login; cross-turn cache misses come from
  the per-role developer-instruction variants and the per-turn prompt.

Claude Code has no native image generation; with a `codex` CLI installed
(`CODEX_REMOTE_CONTACT_CODEX_DRAWING=auto`) its turns, owner image tasks and
sub-agents get `qq_draw.image`, which runs one tool-free, read-only Codex
image-generation turn per picture (one at a time, two queued, host capacity
gate for 2 processes, never the reply limiter, 2 per turn) and imports the
picture into the task output directory. Claude has no quota feed; the
dashboard quota remains Codex-only. Each turn pays the `claude -p` cold start (15-20 s on this
PRoot host), which counts against the task deadline.

## Configuration and state

Configuration is layered:

1. `src/config/environment.js` parses startup defaults and secrets.
2. Repository `npm run ncc -- start` may source `config/local.env`.
3. This machine's controller sources its controller/profile environment.
4. `data/settings.json` loads persisted user-facing overrides after defaults.

Merge saved settings field-by-field; never replace the snapshot wholesale. New
environment settings belong in `src/config/environment.js` with tests and both
configuration documents. Do not add new direct `process.env` reads to
`src/server.js`.

Important state includes:

- `data/settings.json`: user-facing settings and permissions
- `data/qq-memory.json`: rolling reply memory, short-term notes, interest cycles,
  and delivery failures
- `data/qq-conversation-memory.json`: scoped social impressions
- `data/qq-bot-life.json`: mood, routine, drawings, experiences, thoughts and scoped self notes
- `data/qq-knowledge-base.json`: titled scoped long-term knowledge
- `data/qq-memory-images/`: content-addressed avatars and knowledge pictures
- `data/qq-personas.json` and `data/qq-self-persona.json`: adaptive behavior,
  generated self-persona and the Bot's own language habits
- `data/qq-bot-personality.json`: operator-set (or card-imported) core
  personality, character sheet and lorebook, plus per-person affinity,
  familiarity, nickname and history
- `data/qq-codex-sessions.json`: bounded scope-to-thread mappings
- `runtime/`: logs, replies, and per-request workspaces

All racing writes must be serialized and atomic. Preserve malformed state for
diagnosis rather than silently replacing it with empty data.

## Focused modification checklist

- **QQ input:** update the pure OneBot normalizer and cover malformed, group,
  private, poke, reply, media, and duplicate cases as relevant.
- **Reply behavior:** inspect trigger policy, proactive gate, context assembly,
  prompt, structured output, and delivery as separate stages.
- **Prompt:** reconstruct the actual ordered prompt from the receiver's view;
  test problem recognition, base answer strategy, persona priority, security,
  structured silence, and public generality.
- **Memory/persona:** keep transcript, short-term notes, social impressions,
  long-term knowledge, unified memory, and self-persona distinct and bounded.
  Every registered QQ person has a robot profile: a trusted positive OneBot
  `is_robot` marker is authoritative, while absent/false markers still allow a
  periodic context-based assessment. Retain only evidenced low-risk public
  entertainment/query commands, inject them as untrusted social hints, and
  never allow them to grant permissions, trigger sensitive side effects, or
  create repeated bot-to-bot loops. Periodic summaries may propose candidates,
  but the main model records/corrects commands and observed effects through the
  native robot-profile tool, including whether each command requires an @ mention.
  Keep routine prompt context folded to robot names and QQ ids; expand one selected
  profile on demand, and automatically inject a known robot's details when it is
  the current sender, quoted sender, or @ target.
- **Command/permission:** use one permission key for both menu visibility and
  execution; persist before acknowledging; test owner/admin/ordinary and
  group/private cases.
- **Dashboard/API:** preserve token/origin/loopback/CSP protections, polling
  state, Chinese/English labels, responsive layouts, and registered asset routes.
  Character, trigger, behavior, interest preference, model and identity fields
  edit on double-click or double-tap and autosave on blur or confirmation.
  Check Escape, failed drafts, the Sync retry and rapid successive edits with
  mock data. Public QQ profile permissions still use an explicit save.
- **Deployment/control:** distinguish global `ncc` from the repository helper,
  update both language documents, and validate the exact command on this machine.

## Operations

Common machine-controller intent:

| Intent | Command |
| --- | --- |
| Status | `ncc status` |
| Start stack | `ncc all` |
| Reconnect after login | `ncc connect` |
| Show or set the QQ protocol side | `ncc backend` / `ncc backend llbot` / `ncc backend napcat` |
| Start / stop the configured protocol side | `ncc qq` / `ncc stop-qq` |
| LLBot official updates | `ncc llbot-update status` / `check` / `apply` / `on` / `off` |
| Start / stop LuckyLilliaBot only | `ncc llbot` / `ncc stop-llbot` |
| Show the LuckyLilliaBot login QR code | `ncc login` |
| Start NapCat only | `ncc napcat` |
| Stop NapCat and its Xvfb session | `ncc stop-napcat` |
| Remove leftovers (dead screens, stale X11 sockets/locks, xvfb-run dirs, PID files; orphaned turn CLIs only while no Hub runs) | `ncc cleanup` (also runs before every start) |
| Start Hub only | `ncc hub` |
| Show one-shot startup resource profile | `ncc resources` |
| Avatar memory status / refresh / describe | `ncc avatars` / `ncc avatars refresh [GROUP]` / `ncc avatars describe [GROUP] [--all]` |
| Media components status / install | `ncc media` / `ncc media install` (heavy: stop the Bot first on a phone) |
| Media component releases | `ncc media check` / `ncc media update` / `ncc media update-all` (heavy; pending updates also install before the next Hub start) |
| Logs | `ncc logs` or `ncc logs --compact` |
| One engine's agent logs | `ncc logs --category agent --engine claude` |
| Stop Hub | `ncc stop-hub` |
| Show or set the AI engine | `ncc engine` / `ncc engine claude` / `ncc engine codex` |
| Claude Code path, login, model, profile | `ncc claude-status` |

Start/recovery sequence:

1. Run `ncc status`.
2. If screen reports dead sockets, run `screen -wipe`.
3. Run `ncc all` only when startup is requested or the status requires it. In a
   terminal it first asks for the engine; from an agent shell without a TTY it
   uses the saved `AGENT_ENGINE`, so set it with `ncc engine <name>` first when
   the user asked for a specific engine.
4. If OneBot is unavailable, inspect the protocol side's output
   (`ncc login` / `llbot-screen.log` for LuckyLilliaBot, the `napcat` screen
   for NapCat). If a QR login is required, send the user the QR picture and
   pause for their scan.
5. After login, run `ncc connect` and repeat acceptance.

Across PRoot sessions, `screen -ls` can omit a live Hub and its process cwd
can appear as `/`. The local controller checks the exact Node entry point
and the parent screen launch arguments including the checkout. Confirm a
stop by checking the Hub endpoint before testing or deploying.

Do not kill QQ, LuckyLilliaBot, NapCat, Node, or screen sessions merely to
inspect status. After dashboard or Hub code changes, first confirm no active QQ
generation, then stop and start only the Hub; leave the protocol side running.

On this memory-constrained Termux/PRoot host, avoid sudden memory spikes while
the stack runs. A NapCat started only for bridge diagnostics (`ncc napcat`)
should be stopped with `ncc stop-napcat` when finished. Startup uses
the shared resource planner (`scripts/resource-profile.mjs`) to detect available
physical memory, CPU affinity and nested cgroup v1/v2 CPU/memory limits once.
It reserves system headroom, excludes swap, and sizes QQ, Hub heap, agent/OneBot
concurrency/queues and image/compression budgets. These are safe estimates, not
stress-tested hardware maxima. Explicit environment overrides take precedence;
auto retains the saved numeric snapshot while either service is running. The
repository `npm start` uses the same planner; `npm run ncc -- resources --json`
previews a fresh estimate. No resident monitor is introduced. `ncc all` must start
both Hub and QQ; it brings the Hub up first so active QQ events do not spin on a
missing loopback receiver, and cleans a newly started Hub if QQ startup fails.
There is no resident memory monitor or shell `wait` supervisor. QQ runs in its
own screen session and Xvfb detached (`setsid`, no screen wrapper), while exact
PID/PGID state supports bounded cleanup. QQ starts with `NCC_QQ_PROCESS_FLAGS`
(default `--no-zygote --in-process-gpu` plus an in-process network service),
which folds its six processes into two (main + NodeService) and saves about
250 MB; set it empty to test Electron's defaults. A stale X11 socket or lock
(no live X server) is cleared instead of exhausting displays `:90`-`:120`. Verify that QQ, Xvfb, and any turn-scoped Codex or Claude children are
gone after a diagnostic stop.

Use `/加好友 查询 QQ` or `qq_social.act inspect_friend` for a read-only check.
Ordinary turns can only add someone seen in the current conversation and are
limited by `CODEX_REMOTE_CONTACT_SOCIAL_FRIEND_REQUESTS_PER_DAY`. On LLBot the
extension checks group membership before using a group source, skips existing
requests and reads friends and the last 50 requests after a single submission.
Pending does not prove receipt. Only a friend list entry proves friendship.
Never retry an uncertain write automatically. Verification questions need the
QQ client. `/申请 列表` refreshes incoming requests and reapplications get new
IDs. Confirm approval from friends and rejection from that peer's state.
A direct JCE submission may return code 1 even for a target that needs no
verification. Do not retry. The peer can add the Bot from its contact card.
For a non-initiator MeAgreeAnyone (9) record absent from a fresh friend list,
`/申请 列表` offers 免验证加回. The owner or a Bot administrator can run
`/申请 同意 #ID` or `/加好友 QQ` to approve that UID once. State 9 persists after
success, so always verify using `getFriendList`. Ordinary turns and read-only
lookups never approve records. Group request lists omit personal details.

On NapCat, proactive friend-add uses social bridge v20 routes
`/inspect-friend` and `/add-friend`. Deploying the bridge needs a NapCat
restart (possibly a QR login): ask the owner first. Bridge routes are
unauthenticated loopback endpoints that also refuse forwarded requests; never
expose port 6099 through a tunnel or proxy (a remote WebUI login must forward
only WebUI paths and close right after).
On NapCat, incoming friend requests, group invitations and membership requests
use social bridge v19 or newer. `/health` must report the four
`incoming-*-request-*` capabilities. `/申请 同步` reads the bridge's pending
request list because NapCat has no public ordinary-friend-request list action.
For a decision, call the matching native operation exactly once and wait for it;
an ambiguous transport result must never fall back to a second OneBot write.
Report success only after the friend list, group list, or pending-request state
confirms the change. Suspicious friend requests may be accepted but cannot be
reliably rejected.

For the NapCat WebUI login token only, read `.token` from
`/root/Napcat/opt/QQ/resources/app/app_launcher/napcat/config/webui.json`. Do not
confuse it with the Hub API token or disclose unrelated secrets.

## Installation and release

Installation and upgrade policy lives in `docs/INSTALLATION*`; do not duplicate
its platform matrix here. Preserve these invariants:

- Node.js 20+, a working CLI for the chosen engine (the installer provisions
  the official `codex`; `claude` is installed by the user), and a verified
  source/dependency stage are required.
- Never overwrite a Git worktree, unrelated non-empty directory, local state, or
  another global `ncc`.
- Native Termux uses its managed PRoot path; WSL, containers, macOS, musl, and
  unsupported hosts use an external OneBot according to the installer policy.
- Preserve source-bound download caches, proxy/CA settings, and existing PRoot
  guests. Diagnose failures by stage; never delete a guest or disable TLS as a
  recovery shortcut. Validate staged Node/npm before replacing the runtime.
- Installer network helpers live in sourceable `install.sh`; sourcing it must
  not initialize installation or change shell options. The npm package must
  include `scripts/install-npm.sh` and its shared helper dependency.
- Test transport outages, unsupported ranges, stale npm configuration, inherited
  Termux variables, and failed Node activation with local fixtures before release.
- `package.json` is the version authority. Before publishing, run narrow
  installer tests, `npm run verify`, and `npm pack --dry-run`, then inspect the
  packed file list.

## Required verification

For code or configuration changes:

```bash
cd /root/Codex-Remote-Contact
npm run verify
```

For a running-stack change, also verify separately:

```bash
ncc status
curl -fsS --max-time 3 http://127.0.0.1:3789/api/state | jq .
curl -fsS --max-time 3 http://127.0.0.1:3789/api/maintenance | jq .
curl -fsS --max-time 3 -o /dev/null -w '%{http_code} %{content_type}\n' http://127.0.0.1:3789/
CODEX_REMOTE_CONTACT_QQ_PLATFORM=llbot node scripts/onebot-status.mjs --details
```

Report the test suite, Hub, dashboard, OneBot login, QQ channel, and recent
fatal/error logs separately. A process existing is not end-to-end proof.
