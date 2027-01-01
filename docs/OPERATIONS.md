# Operations and Troubleshooting

[简体中文](OPERATIONS_CN.md) | English

This page starts after deployment. For installation, platform selection, Termux/PRoot, root rules, and interrupted-run recovery, use [One-click installation and environment plans](INSTALLATION.md). To have Codex execute and validate the work, use [Deploy with Codex](DEPLOY_WITH_CODEX.md).

```bash
./一键部署.command
```

## Distinguish the two `ncc` commands

| Entry | Purpose | Common commands |
| --- | --- | --- |
| `npm run ncc -- <command>` | Public repository setup/status helper | `setup`, `status`, `qq`, `groups`, `session`, `session-mode`, `start`, `logs`, and others |
| Global `ncc` | A machine-specific NapCat + Hub lifecycle controller | Run `ncc help` first; this machine may offer `all`, `connect`, `session`, `session-mode`, and `stop-hub` |

Public instructions use `npm run ncc -- ...` so deployment does not overwrite an existing global controller with the same name.

## Preflight

```bash
cd /root/Codex-QQ-Bot
node --version
codex --version
git status --short --branch
npm run verify
npm run ncc -- status
```

Require Node.js 20+, a zero verification exit code and readable configuration. A running process alone does not prove that Hub or OneBot is usable.

`npm run verify` is safe on a phone: the syntax check parses every file inside one process, and `npm test` (`scripts/run-tests.mjs`) runs test files one at a time on Android (Termux/PRoot), where the phantom-process killer and memory spikes otherwise take down the whole Termux session. Elsewhere it runs as many files in parallel as CPUs and available memory allow. `CODEX_REMOTE_CONTACT_TEST_CONCURRENCY` or `npm test -- --test-concurrency=N` overrides the choice.

## Starting

### Let Codex start it

```text
Inspect and start Codex QQ Bot using docs/OPERATIONS.md. Distinguish the global ncc from the repository helper, preserve existing data/runtime/config and Git changes, and do not reset the worktree. After startup, verify the Hub, dashboard, OneBot get_login_info, QQ channel and error logs. Pause only if I must scan a QR code, then continue connection and acceptance testing.
```

### Repository entry

```bash
npm run ncc -- setup
npm run ncc -- start
```

- Linux: loads `config/local.env`, then runs `npm start` in the foreground. Stop with `Ctrl+C`.
- macOS: may use the project's launchd launcher.
- Direct `npm start`: does not source `config/local.env`; export variables in the current shell first.

For a long-running service, let Codex reuse the machine's established systemd, screen, launchd or container setup. Before adding a manager, document its working directory, environment source, logs and restart policy, then test a restart.

### Machine-specific full stack

If `ncc help` identifies the local NapCat controller:

```bash
ncc status
ncc all
ncc connect
```

`ncc all` starts NapCat and Hub. After the user scans QQ, Codex runs `ncc connect`. Do not mix arguments between the global and repository controllers.

On this configured machine the global controller starts QQ from the stable `NAPCAT_WORK_DIR` (default `/root/.local/share/napcat`). Relative QQ cache databases therefore stay outside whichever repository or shell directory invoked `ncc`; an explicit environment override may select another persistent directory.

Startup takes one snapshot of available physical memory, usable CPUs, and nested cgroup v1/v2 memory/CPU quotas. It reserves system headroom before estimating QQ, Hub heap, model/OneBot concurrency, queues, image size and compression dimensions; swap does not increase the budget. This estimates safe operating limits without stress-testing the machine. `ncc resources` previews the machine controller's snapshot; `npm run ncc -- resources --json` provides a fresh estimate. `npm start` uses the same planner. Explicit concurrency, image, compression and Node heap settings take precedence; `NCC_RESOURCE_PROFILE` still accepts `standard`, `balanced` or `low`. A running stack retains its saved budget until restart. No resident monitor is started. `ncc all` starts Hub before QQ and removes a newly started Hub if QQ startup fails. QQ runs in its own `screen` session; Xvfb runs detached in its own session without a `screen` wrapper. Before every start (`all`, `hub`, `napcat`) the controller removes leftovers of an Android kill or a crashed Hub: dead `screen` sockets, X11 sockets/locks without a live X server, `xvfb-run` temp directories, stale PID files and, only while no Hub runs, orphaned per-turn agent processes and their temp directories; `ncc cleanup` runs the same cleanup by hand. QQ starts with `--no-zygote --in-process-gpu` and an in-process network service (`NCC_QQ_PROCESS_FLAGS`; an empty value restores Electron's defaults), which folds QQ's six processes into two and saves about 250 MB.

### Switching the AI engine

The bot can be driven by Codex or Claude Code. Running `npm run ncc -- start` in a terminal first asks which one to use this time; pressing Enter keeps the last choice. Non-interactive starts (launchd, scripts) do not ask and use the value saved in `config/local.env`. You can also switch on its own:

```bash
npm run ncc -- engine            # show the current engine
npm run ncc -- engine claude     # or codex
npm run ncc -- claude-login      # Claude Code sign-in and auth test
```

A Hub that is already running only changes engine after a restart. The machine-specific controller offers the matching `ncc engine [codex|claude]` and `ncc claude-status`, and `ncc all` / `ncc hub` also ask first in a terminal; if the running Hub uses the other engine, it asks whether to restart. The `agent.engine` field in `/api/maintenance` shows which engine the running Hub actually uses.

Claude Code uses the machine's own `claude` sign-in by default. To go through a relay, put `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` (or `ANTHROPIC_API_KEY`) in `~/.claude/ncc-profiles/active.env`; it is re-read every turn, so the Hub does not need a restart.

Session mode can be managed from the QQ menu or `ncc`:

```bash
npm run ncc -- session
npm run ncc -- session-mode auto
npm run ncc -- session-mode persistent GROUP_ID
npm run ncc -- session-mode temporary private:QQ_ID
npm run ncc -- session-mode inherit GROUP_ID
```

On supporting machine-specific controllers, use `ncc session` and `ncc session-mode ...`. Omitting scope changes the default; a group ID or `private:QQ_ID` changes an override. A running Hub persists through `/api/qq/session-mode`; offline control safely updates `data/settings.json` for the next start.

Owners and Bot administrators can use cross-session operations directly in QQ:

```text
/跨会话 列表 [filter]
/跨会话 查看 group:GROUP_ID 最近30
/跨会话 发送 private:QQ_ID | message
```

The native Agent may also select a session focus for one turn; compatible history, memory, knowledge and QQ tools then operate on that target until focus changes or clears. Only Hub-known sessions resolve, ambiguous bare numbers are rejected, and a real send requires an explicit owner/administrator request.

Only the owner manages administrators:

```text
/Bot管理员
/Bot管理员 添加 QQ_ID
/Bot管理员 删除 QQ_ID
```

Administrators receive the full menu and Agent but cannot change the administrator list. Their file requests are judged and refused when they delete important files, overwrite critical source/config/data/credentials, damage `.git`, dependencies or runtime state, or request another ambiguous unrecoverable destructive action.

### Requesting host access for a command

On Android, the first QQ turn with an explicit workspace or read-only sandbox runs `/bin/true` in that sandbox through its Codex App Server. A nonzero exit logs one `agent.shell_probe` event. New and resumed threads using that sandbox type keep their QQ tools with the native shell disabled. Restarting the Hub resets the check. The check leaves terminal settings alone and never forwards a failed command to the host.

Host command failures log `PROCESS_EXIT_ERROR` with the exit code or `PROCESS_TIMEOUT` for a timeout. Only the tool caller receives command output.

Ordinary replies and file tasks retain their native workspace restrictions. When the owner directly requests program startup (for example, “start my cc”), network execution, or changes outside the project, the Bot can call `qq_runtime.host_command` to request host execution for that specific command. Codex and Claude Code use the same Hub entry point; this does not depend on keyword routing into a file task or permanently unlock the conversation sandbox.

The Hub authorizes only the original verified sender of the turn: owners may execute; Bot administrators retain project capabilities but cannot obtain host access; ordinary users cannot use this entry point. Changing QQ focus, claiming an identity in tool arguments, and proactive chat cannot grant access. The Bot decides whether to ask the human first from the risk, target clarity, and existing authorization. It must wait for a necessary answer, while clearly authorized tasks need no repeated confirmation.

Commands run in Bash without shell profiles or inherited Hub/provider credentials. The deadline defaults to 30 seconds and is capped at 120 seconds, with a 64 KiB output limit; cancellation or timeout terminates the command's process group. Each call id executes once, with no automatic retry after failure. Exit code 0 still requires checking the actual task result. Use the machine's existing session manager for a requested persistent interactive program and verify startup; starting in the background does not mean a window appeared on the user's screen. Logs contain actor, tool, and outcome metadata, not command text, reasons, or output. Attachments must still enter the current output directory.

### Media components, sub-agents and memory protection

Watching videos and hearing voice clips need optional components; both NCC controllers show and install them:

```bash
npm run ncc -- media            # ffmpeg, dsh-video-storyboard, sherpa-onnx, models and yt-dlp
npm run ncc -- media install    # installs into runtime/media-tools (models are SHA-256 pinned)
npm run ncc -- media check      # compares installed components with their latest releases
npm run ncc -- media update     # installs compatible releases, self-tests, rolls back on failure
npm run ncc -- media update-all # the same including major versions
npm run ncc -- media uninstall  # removes only the media directory this project created
```

Installation downloads and extracts about 200 MB of models, a heavy step: the script refuses to continue while available memory is below 1500 MB (`CODEX_REMOTE_CONTACT_MEDIA_INSTALL_MIN_MB`). On a phone, stop the Bot first (`ncc stop-hub` / `ncc stop-napcat`); the Hub detects new components within a minute without a restart. At run time every media job, sub-agent and routine activity checks available memory before starting and refuses or waits when it is short; updates are logged as `media.update` and shown under `media.updates` in `/api/maintenance`; pending updates the running Hub could not install are applied by both controllers (`install-media-tools.sh apply-pending`) before the Hub starts; the log operations are `media.tool`, `media.voice`, `agent.subagent` and `memory.life_activity`, and `npm run ncc -- logs --category agent` shows sub-agent state changes.

Every agent CLI start (QQ replies, background model tasks, sub-agents and subscription interest judgments) also passes one host capacity gate. Android 12+ kills the whole Termux app once it owns more than 32 child processes, so on Android the gate counts live processes (the same count memguard prints) plus processes reserved by turns started in the last 15 seconds, and checks available memory. A turn that would leave fewer than `CODEX_REMOTE_CONTACT_AGENT_PROCESS_RESERVE` processes free waits: a QQ reply up to `CODEX_REMOTE_CONTACT_AGENT_CAPACITY_WAIT_MS`, a background task a third of that, a sub-agent at least five minutes; an interest judgment does not wait and simply does not approve. A turn still without room fails with `CODEX_HOST_BUSY` instead of crashing QQ, the Hub and every agent together. Waiting is logged as `agent.capacity`; `/api/maintenance` shows the gate under `agent.capacity`. After disabling the Android limit with adb, set `CODEX_REMOTE_CONTACT_AGENT_PROCESS_LIMIT=0`.

LuckyLilliaBot uses `modules/llbot-extensions/`. Restart the protocol service when idle after updating the extension. Run the read-only `/加好友 查询 QQ` first. The extension checks current group membership, uses the same source for the settings lookup and submission, and stops for existing pending requests. After submission it only reads friends and the latest 50 requests. Check the QQ client before considering another attempt if the outcome is uncertain. Business code 1 means QQ refused the submission. The other person can request the Bot from its QQ contact card. QQ may retain state 9 (no verification) after a successful add-back. The extension checks direction and a fresh friend list before offering “免验证加回”. For such a contact, an owner or Bot administrator running `/加好友 QQ` approves the record once and checks the friend list without sending a new request. `/申请 列表` refreshes incoming friend requests and `/申请 同步` also refreshes group requests.

On NapCat, proactive friend-add needs social bridge v20 (`outgoing-friend-request-submit` in the `/health` capabilities). After updating `modules/napcat-social-bridge/`, redeploy it through NapCat's plugin flow and restart NapCat; the restart may require a new QR login, so do it while idle and with the owner's agreement. With an older bridge, `/加好友` answers that it is unsupported instead of reporting success. Bridge routes accept only direct loopback calls and refuse any request carrying forwarding headers such as `X-Forwarded-For` or `CF-Connecting-IP`; for a remote QR login, never tunnel the whole port 6099 — forward only the WebUI paths and close the tunnel right after login.

## Manual AI task center

QQ `/AI任务` and both NCC surfaces read the same task catalog and execute through a loopback-only management API:

```bash
npm run ncc -- ai-tasks
npm run ncc -- ai-run chat-summary GROUP_ID
npm run ncc -- ai-run scope-summary private:QQ_ID
npm run ncc -- ai-run style-review GROUP_ID --force
npm run ncc -- ai-run global-persona
npm run ncc -- ai-run knowledge-review --force
npm run ncc -- ai-run all GROUP_ID --full
npm run ncc -- ai-run all GROUP_ID --force --background
```

Tasks are `chat-summary` (chat summary plus knowledge extraction), `scope-summary` (scope persona-evidence/memory summary), `style-review` (group style review), `global-persona` (global persona refresh), `knowledge-review` (two-model review of a due low-frequency slang item), `avatar-features` (describe QQ avatars that have no text features or changed; an optional group or `private:QQ_ID` scope limits it to those people, `--full` processes up to 20 consecutive batches, and force retries parked avatars), and `all`. In QQ, send `/AI任务 TASK`; `/AI任务 强制 TASK` explicitly selects force mode.

A normal manual run bypasses the automatic schedule's due-time gate while retaining normal task data thresholds. `--force` additionally bypasses cooldown and normal sample thresholds. It never bypasses QQ owner/menu permissions, group allowlists, the loopback API restriction, concurrency locks, OneBot identity, or the requirement for actual data. A forced knowledge review only broadens candidate selection and still follows interest-model triage, main-model final review, and stale-change guards; it never deletes directly. These tasks use the current QQ model and existing task deadlines, and require a running Hub.

The new `--background` option combines independently with `--force` and `--full`; QQ uses `/AI任务 强制 后台 全部`, and the local management API accepts `background: true`. Background submission immediately returns HTTP 202 and a job id: accepted does not mean completed. Inspect recent job states through `/AI任务`, `ncc ai-tasks`, or `jobs` in `/api/qq/ai-tasks`; actual results use the existing summary/memory and log paths. The current Hub process retains the latest 50 job records; restarting does not replay manual jobs.

### Avatar memory

Both NCC surfaces expose the person-avatar memory directly; the Hub must be running and the write commands use the same loopback-only management API:

```bash
npm run ncc -- avatars                                   # counts, refresh queue, download errors
npm run ncc -- avatars refresh GROUP_ID                  # queue avatars of people seen in a group
npm run ncc -- avatars refresh --qq QQ_ID,QQ_ID --force  # re-download now, ignoring the 3-day recheck
npm run ncc -- avatars describe                          # one description batch for every known person
npm run ncc -- avatars describe GROUP_ID --all           # up to 20 batches for one group
npm run ncc -- avatars describe --qq QQ_ID --force       # fetch if needed, then describe again
```

A bare number is a group scope, as in `ai-run`; individual people use `--qq`. Refresh only queues downloads (single worker, spaced out) and returns immediately; `describe` runs the `avatar-features` task and accepts `--background`. Both menus include an avatar entry. The API is `GET /api/qq/avatars` for status and `POST /api/qq/avatars` with `{"action":"refresh","scopeId","userIds","force"}`; describing goes through `POST /api/qq/ai-tasks` with `taskId: "avatar-features"` plus optional `scopeId`, `userIds`, `fullHistory`, `force` and `background`.

Agent calls to AI tasks through `qq_runtime.configure` automatically submit in the background, preventing a reply from holding the only model slot while synchronously waiting for a summary. Both engines reject synchronous nested model calls from tools with `CODEX_NESTED_TURN_BLOCKED`; background work still uses the original concurrency limiter, task locks, permissions, and deadlines.

## Restart catch-up for recurring behavior

Recurring QQ domain work is based on timestamps saved in local state, not on how long the Node.js process has stayed alive. Hub startup immediately checks adaptive style reviews and self-persona summary/generation. Enabling the QQ channel immediately checks restored ordinary-interest cycles plus cold-group and private-interest due times. The normal poll then continues as a wake-up mechanism.

If the machine was off past a deadline, only one overdue run is performed. A restored ordinary-interest cycle is allowed to reach its catch-up judge even when the saved candidate is older than the normal online stale-topic limit; this one-time exception prevents a long shutdown from silently consuming the overdue check. Human activity arriving during an ordinary judge remains pending and enters rolling context; an approval still starts the main model against that latest context. When a cold group becomes due, the interest model chooses `silent`, `topic`, or `chatter`. A private candidate likewise sends its frequency prior and random variation roll to the interest model for the final start decision. Ordinary interjection, cold topic/chatter, and private outreach must all pass the enforced `interest approval -> main content` contract; a missing stage prevents delivery. Ordinary proactive judgment uses temperature `0.65`, and cold/private start judgment uses `0.8`. Low-frequency slang deletion is a long-evidence task: the interest model performs bounded triage at `0.15`, the main model reviews the full evidence, and failure in either stage keeps the entry. Conversation, impression and persona summaries plus knowledge extraction remain main-model work. A successful, silent, declined or failed completed check writes its completion timestamp according to that feature's retry policy, and the next interval starts there. Missed intervals are not replayed one by one, so recovery cannot produce a message burst. `/api/state` exposes the safe scheduler snapshot at `qq.periodic`; ordinary pending-cycle state is persisted inside `data/qq-memory.json`. Unified-memory reads/writes and manual chat summaries are event-driven and have no periodic deadline to catch up.

A confirmed delivered Bot bubble clears the group's pre-delivery ordinary-interest pending cycle, so cadence and minute timing restart only from later human messages. An in-flight old judge is superseded without consuming those later messages; human activity alone does not supersede an already-approved ordinary judge.

Cold-group and private-outreach checks persist the pre-judgment human-message watermark in `data/qq-personas.json`. Without a newer human message, `no_new_human_messages` blocks another provider call even after cooldown or restart; Bot messages do not count. Existing state falls back to the previous check time. Inspect the `interest` logs for this reason when an idle conversation correctly stays quiet.

## Acceptance checks

```bash
curl -fsS --max-time 3 http://127.0.0.1:3789/api/state | jq .
curl -fsS --max-time 3 http://127.0.0.1:3789/api/maintenance | jq .
curl -fsS --max-time 3 -o /dev/null -w '%{http_code} %{content_type}\n' http://127.0.0.1:3789/
curl -fsS --max-time 3 http://127.0.0.1:3000/get_login_info | jq .
```

| Check | Pass condition |
| --- | --- |
| Hub | `/api/state` returns HTTP 200 JSON |
| Maintenance | `/api/maintenance` exposes valid Codex, OneBot and lookup state |
| Dashboard | `/` returns HTTP 200 HTML |
| OneBot | `/get_login_info` returns the logged-in QQ account |
| QQ channel | `channels.qq` is enabled with correct owner and allowlist |
| Logs | No unexplained fatal/error startup failure |

## OneBot connection

Defaults:

```text
OneBot API:          http://127.0.0.1:3000
Reverse HTTP target: http://127.0.0.1:3789/api/onebot/event
```

- Enable the OneBot HTTP API and reverse HTTP reporting in the protocol side (LuckyLilliaBot, NapCat or another OneBot 11 implementation). LuckyLilliaBot 9 takes them as start flags, for example `--plugin @luckylillia-dev/plugin-onebot11 --onebot-http-host=127.0.0.1 --onebot-http-port=3000 --onebot-http-post-url=http://127.0.0.1:3789/api/onebot/event`; see `modules/qq-llbot/README.md`.
- The Hub detects which protocol side answers (`get_version_info`) and adapts through the internal QQ platform API; `/api/maintenance` `oneBot.platform` shows the backend and what it cannot do. Set `CODEX_REMOTE_CONTACT_QQ_PLATFORM` only to pin one.
- If an access token is configured, use the same value in Hub `ONEBOT_ACCESS_TOKEN` or `CODEX_REMOTE_CONTACT_ONEBOT_TOKEN`.
- Without a token, Hub accepts only actual loopback connections. Cross-namespace containers should use an explicit address and token, not disabled validation.
- After QR login, check `/get_login_info` again before enabling or connecting the QQ channel.

The Hub starts before the QQ service. On initial connection refusal or a transient transport error, the dashboard shows “Connecting to QQ” and `/api/maintenance` reports `oneBot.starting=true` with `ok=false`. The Hub rechecks every 3 seconds until 45 seconds after startup. This grace period ends at the first successful connection. The read-only probe retries a timeout or dropped socket once. An explicit offline status, invalid account or authentication failure is reported immediately.

The LLBot extension reads current online state, account ID and the protocol's existing nickname through `get_remote_contact_status`, avoiding a remote nickname lookup on every check. Nickname changes made elsewhere may take time to appear. A machine controller can wait for readiness with `node "$HUB_DIR/scripts/onebot-status.mjs" --wait=45` using the Hub's `ONEBOT_API_BASE`, `CODEX_REMOTE_CONTACT_QQ_PLATFORM` and access token environment variables. Add `--details` to show the login and version. If QQ rejects the session, sign in again through LLBot.

When two PRoot sessions cannot see the same screen socket or working directory, the local controller checks the Node entry point and parent screen launch arguments against the project path. After stopping the Hub, confirm that its API is no longer listening.

### Local LLBot automatic updates

Use this only when the global `ncc help` lists `llbot-update`. The controller connects to the Hub's periodic tasks via `CODEX_REMOTE_CONTACT_LLBOT_UPDATE_CONTROLLER`. Use `ncc llbot-update on` to enable updates and `off` to disable them. Use `ncc llbot-update status` for versions, last check, pending updates and the rollback directory. `check` only checks versions. `apply` attempts installation immediately and still checks the account and reply queue.

Scheduling starts five minutes after Hub startup. The controller checks official GitHub releases and CNB every six hours and installs stable releases in the same major version from 03:00 to 06:00 local time when idle. Low resources, active turns or offline accounts defer installation. A major version change, changed dependency manifest, incompatible SDK or failed integrity check leaves the original version in place. Inspect `reason` in the status. Only LLBot restarts during an update. If the original account, plugins or OneBot fail verification, the controller restores the old program and suspends automatic installation of that failed combination. Sessions, settings, bundled Node and custom plugins stay in place.

The controller uses `scripts/llbot/update.py` for this single-instance, direct-mode ARM64 glibc installation with Python 3.12. Run `python3 -B -m unittest discover -s scripts/llbot` to test switching and rollback. For recurring disconnects, check the NTQQ plugin and core changelogs first. If a failed signing request leaves QR retrieval stuck, verify the account and authorization, then try quick login with that account in the local WebUI. Preserve the saved session.

The deployment supplies the global controller. To integrate your own Bash controller, store its absolute path in `CONTROLLER` and start the Hub with `CODEX_REMOTE_CONTACT_QQ_PLATFORM=llbot` and `CODEX_REMOTE_CONTACT_LLBOT_UPDATE_CONTROLLER="$CONTROLLER"`. Implement `llbot` and `stop-llbot` and add this branch to `case "$1" in`.

```bash
llbot-update)
  [ "$QQ_BACKEND" = llbot ] || exit 1
  exec env -i HOME="$HOME" PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 TERM=xterm-256color \
    python3 -I -B "$HUB_DIR/scripts/llbot/update.py" "${2:-status}" \
    "$LLBOT_DIR" "$HUB_BASE" "$LLBOT_WEBUI_PORT" "$CONTROLLER"
  ;;
```

Set `HUB_DIR` to the checkout, `LLBOT_DIR` to the installation, `HUB_BASE` to a loopback URL such as `http://127.0.0.1:3789`, and `LLBOT_WEBUI_PORT` to the local management port. For `llbot-update auto`, write only the returned JSON to stdout. Before launching LLBot, if `$LLBOT_DIR/plugin-backups/ncc/switch.json` exists and `${NCC_LLBOT_SWITCHING:-}` differs from `1`, confirm LLBot has stopped and run `"$CONTROLLER" llbot-update recover`. Abort startup if recovery fails or an instance is still running.

## Logs

The default JSONL file is `runtime/logs/hub.jsonl` with rotation. The startup resource tier sets the file size and retained count: 5 MiB × 8 on standard, 3 MiB × 8 on balanced and 2 MiB × 6 on low; an explicit `CODEX_REMOTE_CONTACT_LOG_MAX_BYTES`/`LOG_MAX_FILES` takes precedence. Reads go through fixed-size chunks, so retained files cost disk, not Hub heap.

Repository viewer:

```bash
npm run ncc -- logs --tail 80
npm run ncc -- logs --errors --since 30m --summary
npm run ncc -- logs --category interest --group GROUP_ID --tail 100
npm run ncc -- logs --category search --verbose --tail 100
npm run ncc -- logs --category agent --engine claude --tail 100
npm run ncc -- logs --trace TRACE_ID --all
npm run ncc -- logs --scope private:QQ_ID --operation session
npm run ncc -- logs --operation agent.tool --slow 1000 --summary
npm run ncc -- logs -f
```

`npm run ncc -- logs --help` lists every option. The terminal viewer and the dashboard read field labels, value translations and each category's key fields from the same table (`src/log-presentation.js`), so a field has one Chinese name everywhere. Both read through `src/log-reader.js`, which walks the rotated files from the newest one backwards in fixed-size chunks and filters before taking the last N entries, so sparse filters such as `--errors` or `--category agent` see the whole retained history instead of the tail of each file; memory use stays at one chunk.

An interactive terminal uses the card layout by default: a divider marks each new day; the first line of an entry is `time level-symbol level category message [engine] [#trace] [latency]`, fields wrap below it at the terminal width, and the left bar takes the trace's color so the lines of one reply flow match; entries with a sender and text get their own `nickname (QQ)：text` line, with CQ codes folded into short markers such as `[图片 动画表情]` or `@QQ_ID`. Output to a pipe or file stays one line per entry (`time level category [engine] [trace] message` with the level and category columns aligned by display width, followed by `label：value` fields joined by ` · `) for grep; `--pretty`/`--oneline` force either layout and `--width N` sets the wrap width. Durations and other millisecond fields are always shown as `ms`/`s`/`m`, ISO times as local `MM-DD HH:MM:SS`, and truncation uses `…`. By default key fields come first, then the other fields except secondary ones whose value is false/0/empty; `--verbose` shows those too and `--compact` keeps only the key fields. An unknown option or value exits with code 2 and a Chinese error naming the valid choices. Semantic memory layers resync after nearly every message, so `memory.semantic_sync` is logged only when a layer's count or outcome changes and repeated entries no longer crowd out the rotation budget.

Use `ncc help` for filters supported by the machine-specific controller. API examples:

```bash
curl -fsS 'http://127.0.0.1:3789/api/logs?limit=100&level=error,warn' | jq .
curl -fsS 'http://127.0.0.1:3789/api/logs?category=interest&group=GROUP_ID' | jq .
curl -fsS 'http://127.0.0.1:3789/api/logs?scope=private:QQ_ID&operation=session' | jq .
```

Useful categories include `system`, `web`, `onebot`, `qq`, `agent`, `search`, `interest`, `learning`, `memory` and `lifecycle`. `agent` covers both engines; add `--engine codex` or `--engine claude` (API: `engine=`) to keep one of them. Entries written before this change under `codex` are still matched by `--category agent` and shown as agent entries. New schema-v3 entries remain readable alongside old logs. Agent turns/tools, cross-session sends, friend/group additions, administrator changes and settings writes share operation/outcome, actor, source/target session, tool, duration and error-code fields; tool arguments and cross-session message bodies are omitted. Start with a trace, then narrow cross-session or tool work with `--scope` and `--operation`; summaries also count operations and outcomes. Follow-up fusion uses the `qq` category and the same colored localized presentation for entry into the resettable five-second buffer, direct old-turn interruption and replacement, and replacement of an already-completed draft before delivery. Post-Bot continuation batching is separately traceable as `interest.follow_up_batch`, covering queue, adaptive-cap quiet-window renewal, freeze, the single interest decision, closure and failure. Punctuation/functional-phrase counters emit the low-noise `learning.language_statistics` operation only when a frequent candidate set changes or a scope/member reaches another 25-text-message checkpoint; these entries contain bounded counts and ratios but no copied message text or invented meaning. Model style reviews, scope summaries, slang-knowledge updates and unified-person promotion use `learning.style_review`, `memory.scope_summary`, `memory.knowledge_update` and `memory.person_promotion`, so one trace exposes the reviewed language-rule counts, slang patch count and promoted-person count. Native Agent commentary and plan updates remain bounded `agent` debug diagnostics tagged with the engine; safe commentary additionally produces `QQ task progress delivered` or failure records under `qq`. If an `agent` commentary diagnostic contains a complete QQ Schema object, the Hub exactly validates it and extracts only visible `text`/`bubbles` from an attachment-free reply; the raw JSON never enters QQ, and the removed text progress/budget protocol never creates control rounds. Lifecycle details also expose delivered and failed bubble counts; a separate QQ warning confirms when a failed receipt was retained for the next model turn.

The dashboard separates Overview, Channels, Behavior, Memory, Knowledge, Logs and Settings instead of stacking every feature on one page. The header, sidebar and Overview engine card always name the active engine (Codex or Claude Code) with its model, reasoning effort, CLI version, connection, last run and queue; the Codex usage window appears only for Codex. Its 5-hour and 7-day windows come from the App Server protocol: every Codex turn updates them, and when the Hub has no data younger than 5 minutes it starts one short-lived `codex app-server` read (about 2 seconds, no model turn, skipped while a turn is reporting; a manual dashboard refresh may read again after one minute). Older CLIs fall back to rollout files and the log database. Channels only manages connections, allowlists and contacts. Intelligence displays and persistently controls the Bot enhancer, web lookup, proactive interest, model provider and judge tuning, with safe diagnostics for the selected provider key, search provider, safe-download mode, active generations and pending replies. Behavior state uses independent desktop columns so a tall persona card does not leave a large hole in the other column, then returns to a natural single-column order on narrow screens.

The polling renderer separates server state from local interaction state. It does not replace active switches, an in-flight group/memory/network operation, a dirty Bot-settings form, or the open/closed state of memory and adaptive-learning details with a stale poll response. Reload recovery is session-scoped to the same browser tab and covers Bot-setting and group-input drafts, memory browsing context, adaptive-learning expansion state, and log controls/position; it does not synchronize drafts between tabs. Failed Bot-setting saves retain the draft for retry, while successful saves clear it.

The browser Live Logs view fetches complete structured entries every second, keeps chronological order, follows the latest row by default and marks each new day with a sticky divider. Level, category, engine, error, outcome and latency have distinct colors, and trace tags take a per-trace color so the entries of one reply flow match. Each collapsed row shows its key fields as chips under the message (speaker and text, outcome, reason, group, latency; false/0-style empty values are skipped), returned by the API as `highlights`; click a row to expand every `details` field inline, or switch on Expand details for all rows. Operators can pause live refresh, turn off follow mode, change the row limit, filter by level, module, engine, text and latency, and open raw JSON from an expanded row. Requests pause while the page is hidden.

Interactive terminal output uses stable, independent colors for level, category, trace, outcome/error and latency. Use `--color` to force ANSI outside a TTY, `--plain` to disable it and `--json` for raw machine-readable fields. The Chinese viewer and dashboard share Chinese event names for every fixed structured event and recursively localize nested details such as startup adaptive-learning snapshots and language candidates, while JSON retains the stable original English `message` and the API adds `messageZh` plus `detailsZh`. Human output folds multiline values onto one line. Concrete agent and interest-model output is retained at `debug` level with its engine and model, bounded to 4,000 characters and passed through log secret redaction; full input prompts and deletion-application chat evidence are not duplicated into logs, and Codex child failures retain only extracted diagnostic lines.

### Codex persistent-session compatibility

With the default MCP transport, Codex lists the QQ tools again whenever `thread/resume` starts the per-turn MCP server, so catalog, permission-dependent tool set and schema changes no longer force a new thread; every MCP catalog shares one transport fingerprint. The configured reply delivery is part of it, because the send tool changes how the whole thread replies: switching `CODEX_REMOTE_CONTACT_QQ_REPLY_DELIVERY` between `tool` and `final` (including the first start after this change) replaces each persistent thread once, while a single turn without tools keeps the thread. With `CODEX_REMOTE_CONTACT_AGENT_TOOL_TRANSPORT=dynamic`, Codex 0.158+ restores a thread's original dynamic tools on resume, so the Hub stores the exact tool-definition fingerprint and starts a fresh thread with the complete current context when it changes. Switching transport, and legacy mappings without a fingerprint, are replaced once on the next reply; QQ memory, persona, permissions, and original Codex history remain intact. After an App Server upgrade, verify both an unchanged-transport resume and the one-time replacement.

Speaking through `qq_chat.send` logs every message as `QQ chat message sent` (`reply.send_tool`, delivered/partially-delivered/failed counts and a short preview), and a turn that ended without sending and without choosing silence as `QQ agent ended its turn without sending a message` (outcome `no-message`). The lifecycle log marks such replies with `toolDelivered` and `toolSendCount`.

Tool calls are logged so that one glance says what the Bot did. Every QQ tool call is an info entry `QQ native Agent tool completed` (`agent.tool`) and every tool the engine ran itself (Codex shell commands, file edits, web search, image generation; Claude Code Read/Grep/Glob/Write/Edit/Bash/WebSearch/ToolSearch) is `Agent native tool completed` (`agent.native_tool`); both carry `activity` ("what it did", for example `qq_chat.send 发消息「…」` or `Read 读文件 src/server.js 40 行`) and `activityResult` (for example `已送达 2 条`, `退出码 0`, `失败：…`). The turn's `… turn finished`/`failed` entry adds `toolSteps` (`ToolSearch → qq_sticker.manage → qq_chat.send ×2`) and `toolCallCount`; a finished turn also carries `usageInput`, `usageCachedInput`, `usageOutput` (token counts; the names avoid the word "token", which the log redaction treats as a secret) and `cacheHitPercent`, the share of the input served from the provider's prompt cache (Codex: the thread total's growth during the turn; Claude: cache reads over input plus cache reads and writes). The card layout prints the activity as its own `▶ … → result` line (red when it failed) and the steps as `工具 N 次：…`; these entries also show in `--compact`, and the dashboard shows the activity as the first chip of the row. The summaries never contain `qq_runtime.host_command` bodies or output, chat-history/archive/memory search terms, language-habit terms or persona values; Claude Bash failures do not echo their output. Raw tool arguments never leave the dispatcher. While OneBot is down, the self-persona refresh deferral is logged once per state change and then at most every ten minutes.

With an engine that draws through Codex, each picture logs `Codex drawing finished` (`agent.codex_drawing`, `drawn`/`no-image`, picture and reference counts, duration). `/api/maintenance` `agent.drawing` reports `native`, `codex` or `null`.

Each Codex QQ turn starts one extra short-lived Node process, the MCP bridge, next to `codex app-server`; it holds only the per-turn socket path and tool list and exits with the turn.

## Safe Hub restart

1. Inspect `/api/state`, the dashboard and recent lifecycle logs for active work.
2. Stop only Hub; do not stop QQ/NapCat for a code or dashboard change.
3. Start Hub through the existing process manager.
4. Repeat Hub, dashboard, OneBot, QQ-channel and error-log checks.

When supported by the global controller:

```bash
ncc stop-hub
ncc hub
ncc status
```

For the public foreground Linux path, press `Ctrl+C` and run `npm run ncc -- start` again.

## Safe upgrade

```text
Safely upgrade the current Codex QQ Bot. Inspect the Git worktree, active replies, data/runtime, databases and local environment first. Do not reset, clean or overwrite local changes. Use only a fast-forward update when the worktree permits it. Install dependencies, run npm run verify, restart only Hub through the existing process manager, and verify /api/state, dashboard, OneBot, QQ channel and error logs. Preserve user data and report any recovery or blocker explicitly.
```

Manual inspection order:

```bash
git status --short --branch
git remote -v
git pull --ff-only
npm install
npm run verify
```

Do not pull directly over local changes; let Codex assess conflicts and update strategy.

## Common failures

| Symptom | Likely cause | Check and action |
| --- | --- | --- |
| Nothing listens on `3789` | Hub stopped, syntax/config failure or port conflict | Run `npm run verify`; inspect `system` logs and `ss -ltnp | rg ':3789'` |
| API works but dashboard is 404/stale | Asset not registered or old process cache | Check `src/dashboard-assets.js` and `modules/mac-client/Resources`; restart only Hub |
| NapCat WebUI works but `3000` does not | QQ not logged in or OneBot HTTP config not loaded | Inspect WebUI/QR and NapCat logs; run `ncc connect` after login |
| `get_login_info` returns 401/403 | Token mismatch | Align OneBot and Hub tokens without printing them |
| QQ channel is false | OneBot unavailable, channel disabled or state not saved | Inspect state, settings and `ncc connect` |
| Allowlisted group does not reply | Wrong group, no mention/reply, or sender banned | Inspect state plus `qq` and `onebot` logs |
| Codex generation fails | Login, CLI path, model access or queue pressure | Check CLI/version/login, maintenance and `codex` logs |
| Image inspection ends with `CODEX_APP_SERVER_OUTPUT_LIMIT` | App Server echoes base64 tool images in multiple protocol events, exhausting the ordinary 8 MiB output budget | Run the current Hub code: exact image data URLs supplied by this turn have a separate allowance of up to four echoes per tool result. Text, unknown images and unfinished frames remain bounded; duplicate call ids do not replenish the allowance. Restart only Hub after verification. |
| Proactive interest stays silent | Empty cycle, disabled/failed judge, low interest or stale result | Inspect `interest` logs, the selected provider credential/model, judge policy and group activity |
| QQ images report `URL_PRIVATE_ADDRESS` and DNS returns `198.18/15` | Proxy software uses Fake-IP DNS and strict safe-download mode blocks the reserved address | Keep private-address protection and set `CODEX_REMOTE_CONTACT_SAFE_FETCH_MODE=proxy-compatible`, then restart only Hub; literal private IPs and other reserved ranges remain blocked |
| An unrelated text reply logs `image download returned HTTP 400` | A persisted incidental context image kept an expired Tencent download URL | Current/quoted images remain eligible, but context-image collection now excludes references older than two hours or without a timestamp; confirm the running Hub has the current source |
| `/申请` reports success but QQ does not change, or an ordinary friend request disappears after a Hub restart | NapCat's standard friend-request action returns before its native approval promise settles, and its public API cannot list ordinary friend requests | Deploy incoming-request bridge v19 and confirm `/health` reports the four `incoming-*-request-*` capabilities. `/申请 同步` then reads pending ordinary/suspicious friend and group requests through the loopback bridge. Friend approval awaits the native promise exactly once; success additionally requires the friend list, group list, or pending state to confirm the change. An ambiguous transport result is not retried through OneBot. Suspicious friend requests cannot be reliably rejected. |
| Web lookup fails | Credential, provider, network or timeout | Inspect maintenance provider attempts and `search` logs |
| `ncc` rejects a documented command | Wrong same-name controller | Inspect `command -v ncc`, `readlink -f`, `ncc help`; use `npm run ncc --` for repository commands |
| Dead screen socket | Previous abnormal exit | Confirm no live process, run `screen -wipe`, then restart |

## Temporary public access

The Settings page has a default-off **Temporary public access** switch backed by [Cloudflare Quick Tunnels](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/). It keeps the Hub on `127.0.0.1` and starts a local `cloudflared` child process that forwards only to `http://127.0.0.1:3789`.

Before enabling it, install `cloudflared` using Cloudflare's platform instructions and make sure the executable is on the PATH inherited by the Hub. The dashboard never installs or downloads the dependency. If it is missing, fails to start, or does not return a URL within the startup timeout, the API returns an error and no public URL is retained.

When enabled:

1. The Hub creates a persistent management token if one does not already exist.
2. The dashboard displays the active random `https://*.trycloudflare.com` URL. The address can change after a restart or re-enable.
3. Send the address and token separately to a trusted visitor. The visitor enters the token in the dashboard prompt; it is stored only in that browser tab.
4. Every non-loopback management API request still requires the token. Same-origin CORS is admitted only for the exact active tunnel host.
5. Only a loopback-loaded dashboard can start or stop the tunnel or retrieve the token. Disabling the switch terminates the child process.

The desired switch state is persisted, so an enabled tunnel is recreated when the Hub restarts. Quick Tunnels are intended for temporary development/testing, not durable production exposure. For a stable public service, use a managed named tunnel or TLS reverse proxy with independent identity controls, rate limits and monitoring.

## LAN access

The default remains `127.0.0.1`. Enable LAN only on explicit request:

1. Use the loopback dashboard switch, or configure an explicit host, `ALLOW_REMOTE=1` and a random API token.
2. Restrict CORS; never use unauthenticated `*`.
3. Limit firewall access to required private subnets and bypass private addresses in proxy/VPN rules.
4. Test the page and token-authenticated API from another device, and confirm the token is absent from Git, logs and screenshots.
5. For durable public access, use a managed named tunnel or TLS reverse proxy with authentication and rate limits; do not bind Hub directly to the public internet.
