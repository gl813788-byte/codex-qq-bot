# Architecture

[简体中文](ARCHITECTURE_CN.md) | English

This document is the map for changing the project without having to rediscover its boundaries from `src/server.js`.

## Runtime flow

```text
environment + runtime paths
          |
          v
    initial app state
          |
          v
 HTTP hub / channel adapter ------> QQ / OneBot
          v
 domain services -------------> memory, persona, stickers, web search
          |
          v
 infrastructure -------------> Codex CLI, files, processes, logs
```

`src/server.js` is the composition root. It wires dependencies, starts the HTTP listener and owns process shutdown. It remains transitional legacy orchestration, but Codex Agent execution, native tool/output boundaries, runtime-setting policy, settings snapshots/repository, file-Agent policy, and the HTTP server adapter now live in focused modules. New parsing, policy and persistence logic belongs in a focused module and is only wired from the composition root.

## Source layout

| Path | Responsibility | Change here when... |
| --- | --- | --- |
| `src/app/` | Application state and startup composition | changing global state shape or startup lifecycle |
| `src/infrastructure/qq-platform/` | Internal QQ platform API: the only path to the QQ protocol side | supporting another protocol side (NapCat, LuckyLilliaBot, plain OneBot 11, ...), or when a protocol side renames or changes an action; see [QQ protocol side](#qq-protocol-side) |
| `src/app/qq-codex-runtime-settings.js` | Native Codex turn-setting command policy | changing reasoning summary/personality/service-tier validation or persistence actions |
| `src/app/qq-file-agent-turn.js` | Owner/administrator/public file-Agent capability policy | changing file-task roots, sandboxing, administrator destructive-operation refusal, or task instructions |
| `src/app/qq-host-command.js` | Host permission requests per command | original sender authorization, isolated command environment, deadlines and results, shared by both engines |
| `src/qq-media/` + `src/app/qq-media-tool.js` + `src/app/qq-media-services.js` | Watching videos, hearing sound, browsing Bilibili | Media candidates and selectors, the video-platform allowlist, optional-component detection, the single-slot media queue and memory check, yt-dlp/storyboard/transcription child arguments, the read-only Bilibili client (WBI signing), QQ video and voice retrieval, and `qq_media` visual results |
| `src/qq-media/music-links.js` + `music-resolver.js` + `media-updates.js` | Songs and component updates | Music share-link parsing, trusted audio hosts, LRC parsing, Meting-based song resolution, and release checks/automatic update policy |
| `scripts/media/` | Optional media installation and the transcription child | `ncc media` install checks and the SenseVoice/VAD/CED worker input/output contract |
| `src/app/qq-voice-transcription.js` | Automatic voice transcription | How many clips are heard before routing, deadlines, `[语音]` marker replacement |
| `src/qq-human-action-stats.js` | Human action rates | Reaction, poke, recall, share and other counters, half-life and summaries; the action plan lives in `src/qq-human-behavior.js` |
| `src/qq-subagents.js` + `src/app/qq-subagent-turn.js` + `src/app/qq-subagent-tool.js` | Background sub-agents | Slots and queueing, mid-run messages and follow-ups, cancellation, visibility, the sub-agent tool subset, prompts and report prompt, `qq_agent.manage` |
| `src/qq-meme-evidence.js` + `src/app/qq-meme-study.js` | Meme sources and learning | Verify evidence for knowledge writes and limit background searches and additions |
| `src/qq-proactive-topics.js` | Proactive topics | Vary angles using delivered openings in this conversation, preserve silence and lightweight chatter |
| `src/qq-bot-life-activities.js` | The routine in action | Due-activity selection, daily runs, planned-chat and social caps, activity task prompts, real experience records and context |
| `src/qq-bot-planned-chat.js` | Planned chats | Contact candidates for the routine planner (names, relationship, timing; never message text), contact validation, hard blockers, the judge and main-model prompts, and the per-conversation privacy of chat segments |
| `src/qq-bot-drawings.js` + `src/app/qq-drawings-tool.js` | The Bot's drawing library | Drawing index and conversation visibility, content-addressed storage and pruning, the drawing half of `qq_context.images` (the picture tool itself is `src/app/qq-image-memory-tool.js`) |
| `src/app/qq-card-tools.js` | Cards and special messages | Song cards (NetEase/QQ Music/Kugou/Kuwo from `song-N`, `music-N`, id or search), Bilibili video cards (`get_mini_app_ark`), forwarded chat-record cards written under the Bot's own account, dice, rock-paper-scissors, contact shares and the per-turn cap |
| `src/host-memory.js` | Available-memory checks | MemAvailable reading, memory gates and command weight classes |
| `src/channels/http/hub-http-server.js` | HTTP request dispatch and safe error boundary | changing API/asset routing or OneBot webhook limiting |
| `src/channels/qq/` | Single QQ and OneBot message transport boundary | parsing or validating incoming QQ events |
| `src/config/` | Environment normalization and runtime defaults | adding an environment variable or changing a deployment default |
| `src/config/resource-profile.js` + `src/infrastructure/host-resources.js` | Startup resource budgets and OS/cgroup detection | CPU/memory constraints, reserved headroom, heap/concurrency/queues and image budgets; shared by startup controllers |
| `src/qq-enhancer/compress-image.js` | Bounded local image compression | First-frame JPEG previews, decoder resource limits and temporary snapshot cleanup |
| `src/qq-enhancer/` | Optional QQ reply behavior | changing context images, proactive interest or reply style |
| `src/qq-enhancer/context-images.js` + `src/app/qq-image-memory-tool.js` | Short-lived image references and on-demand inspection | five-minute-or-20-raw-message eligibility, scoped image directory, active task input validation and visual tool results |
| `src/qq-memory-image-store.js` | Memory image store | Shared by avatars and knowledge pictures: content-hash addressing, atomic writes, size/signature/hash revalidation on every read, export into task input, and pruning only of its own old unreferenced files |
| `src/qq-avatar-memory.js` + `src/app/qq-avatar-memory-tool.js` | Person avatar memory | Avatar records and recheck backoff, text features bound only to the exact described picture, conversation-scoped candidates, image-turn prompt text, background batch prompt/schema/parser, bounded download and single-worker refresh queue, manual refresh/describe target selection and status summary, plus the inspect-before-record rule of `qq_memory.avatar` |
| `src/app/qq-knowledge-image-tool.js` | Knowledge picture tool | `qq_knowledge.image` read/write scopes, image-directory selector import, attach/replace/caption/remove/inspect; pure data changes live in `src/qq-knowledge-base.js` and dashboard upload validation in `src/dashboard-knowledge-base.js` |
| `src/qq-enhancer/interest-vision.js` | Interest-model vision | Vision mode (auto/on/off), per provider/model image-support memory, image-rejection detection, bounded picture selection from judged messages, and multimodal message content |
| `src/app/qq-web-image-tool.js` | Web picture search tool | Turn-scoped `qq_search.images` selectors, download into task output, signature checks and previews; the Tavily image request lives in `src/web-search.js` |
| `src/qq-turn-actions.js` + `src/app/qq-turn-effects.js` | Group actions and duplicate handling | Hints from the offered tools, recent successful gestures by conversation and event-local receipts |
| `src/qq-self-memory.js` | First-person memory | Look up, update and forget notes by title in the original conversation through the life-state writer |
| `src/qq-main-prompt.js` | Main-model prompt boundary | role, execution order, humanlike rules and how feelings look when typed, approved proactive tasks, the one-line-per-namespace tool index, the per-turn identity block, and an opt-in compact QQ base prompt for chat-only deployments; developer instructions hold no speaker, QQ number or date and put chat-type and sender-role parts last, so they stay byte-identical for the engine's prompt cache |
| `src/qq-proactive-pipeline.js` | Two-model proactive-chat contract | interest approvals and mandatory main-model validation for ordinary interjections, cold topic/chatter, and private outreach |
| `src/qq-proactive-cycle-state.js` | In-memory ordinary-interest cycle state | counting pending messages, resetting at confirmed Bot delivery, and superseding an in-flight pre-delivery judge without consuming later messages |
| `src/qq-conversation-follow-up.js` | Post-Bot-reply continuation batch state machine | same sender or first respondent to a group topic, adaptive 3–12 minute and 2–6 message bounds, cap-without-early-judge plus five-second quiet batching, freeze-before-judge intake closure, and semantic-gate metadata |
| `src/qq-language-style.js` | QQ language-statistics candidates | group/member punctuation and functional-phrase counts plus high-frequency candidates, without assigning meanings; typing-habit ratios (spaces as separators, end punctuation, bracketed asides and actions, punctuation-only messages and bursts, kaomoji, tildes, laughter forms, short reactions) with concrete forms shared by at least two people (one in a private chat) |
| `src/qq-message-run-compaction.js` | Model-context repeat-run compaction | semantic identity, count merging, and Chinese count annotations for adjacent duplicate messages |
| `src/codex-app-server-turn.js` | One-turn Codex app-server client | `thread/start`/`thread/resume`, `turn/start`, in-flight control, direct interrupt-and-restart, inactive-turn race recovery, timeout, and interruption |
| `src/infrastructure/codex/qq-shell-probe.js` | Codex sandbox check on Android | Checks shell execution through the turn's App Server, caches the result per sandbox type and preserves QQ tools and permissions |
| `src/infrastructure/codex/qq-turn-runner.js` | QQ App Server lifecycle adapter | limits, one engine table holding every Codex/Claude Code difference, isolated child environment, native turn settings, diagnostics, fused-turn recovery, cancellation and quota refresh |
| `src/infrastructure/codex/codex-protocol-quota.js` | Codex usage from the App Server protocol | Sparse merge of `account/rateLimits/updated` and `thread/tokenUsage/updated` notifications from every Codex turn, plus a throttled short-lived `account/rateLimits/read` (no thread, no model turn) when the Hub has no recent data; current Codex no longer writes usage to rollout files or its log database |
| `src/infrastructure/agent/agent-turn-process.js` | Engine-neutral turn plumbing | Shared by both turn clients: turn and replacement-idle deadlines, NDJSON framing with an output cap, child supervision (stderr tail, termination, single exit notice), dynamic-tool result normalization and the `CODEX_*` error codes |
| `src/infrastructure/agent/agent-engines.js` | Engine facts and capabilities | Import-free table of each engine's display name, runtime, model selection and capability flags (`reportsQuota`, `modelCatalog`), plus the `agent` log category, legacy `codex` handling and per-entry engine resolution shared by the logger, log API, terminal viewer and dashboard API |
| `src/infrastructure/agent/agent-cli-version.js` | Agent CLI version probe | Cached `--version` answer for the dashboard, refreshed in the background with a minimal environment |
| `src/infrastructure/agent/agent-child-env.js` | Engine-neutral child environment helpers | Base runtime allowlist, allowlist filtering and ncc profile env parsing used by both engines' child environments |
| `src/infrastructure/claude/claude-code-turn.js` | Claude Code single-turn client | Same interface as `runCodexAppServerTurn`: `claude -p` stream-json, `--json-schema` structured output, steer/replace/interrupt, mapping sandboxes to `--restricted` tool sets, rebuilding stale sessions |
| `src/infrastructure/agent/qq-mcp-tools.js` + `qq-mcp-bridge.mjs` | Engine-neutral QQ MCP transport | Flattens the QQ tool catalog into MCP tools with annotations, serves one turn's tools over a private Unix socket, builds the Codex `mcp_servers` entry (Hub-approved, longer tool deadline) and Claude `--mcp-config`, marks always-loaded tools (`qq_chat.send`) with `_meta["anthropic/alwaysLoad"]` and leaves them undeferred as Codex dynamic tools; the stdio bridge both engines spawn forwards each call, with the engine's call id, back to the Hub so it runs under the original sender's permissions |
| `src/infrastructure/codex/codex-lean-config.js` | Opt-in lean Codex context | Off by default because the bot is also an Agent; when enabled, per-thread overrides drop connectors, plugins, browser/computer use, sub-agents, goals, the skill catalog and the checkout's AGENTS.md from QQ turns (privileged file tasks keep project docs) |
| `src/infrastructure/claude/claude-child-env.js` | Claude child environment | Allowlisted variables, the connection profile and fixed quiet switches |
| `src/infrastructure/codex/qq-native-tools.js` | QQ tool catalog and dispatcher | tool schemas with MCP annotations, per-turn call limit (the send tool has its own) and call-id deduplication, original-conversation binding for the send, visual, message, lookup and self-state tools, and mapping to existing authenticated Hub operations |
| `src/app/qq-chat-send-tool.js` | Speaking through `qq_chat.send` | which turns speak through the tool (`resolveQqReplyDelivery`); per-turn send session: argument normalization into the final output's visible fields, serialized sends, per-turn limit, refusal of delivered repeats and late calls, model-facing receipts, `finalize()` folding all receipts into one memoized reply/send pair the lifecycle records, and the one-time "did not finish" notice after a turn that spoke and then failed; delivery itself is injected by the composition root |
| `src/qq-reply-history.js` | Turn history | Deduplicate exchange excerpts and place older fragments before recent chat. Use the judge snapshot only if recent history is missing |
| `src/qq-visible-reply.js` | Visible text | Clean internal markers and flatten links in both delivery modes while retaining conditional sentences and role names |
| `src/qq-reply-delivery-prompt.js` | Delivery-mode wording | every reply-prompt sentence that differs between `tool` and `final` delivery: steered batches, persistent-resume note, the closing instruction (ordinary, private outreach, cold group), follow-up fusion prompts and the failure notice |
| `src/infrastructure/agent/agent-token-usage.js` | Per-turn token usage | input, prompt-cache hits and output per turn from Codex's thread totals or Claude's result usage, for the turn log |
| `src/infrastructure/agent/agent-tool-activity.js` | Readable tool activity | one Chinese line per tool call (QQ tools and both engines' native tools) with its result, plus the turn's tool steps; keeps host-command bodies, chat search terms, habit terms and persona values out of logs |
| `src/infrastructure/agent/agent-drawing.js` + `src/infrastructure/codex/codex-image-generation.js` + `src/app/qq-draw-tool.js` | Drawing without native image generation | decides native/Codex/none drawing at startup; runs one tool-free, read-only Codex image-generation turn per picture and imports it into the task output directory; `qq_draw.image` with a one-at-a-time queue, the host capacity gate, a per-turn cap and validated references |
| `src/qq-sticker-favorites.js` | Sticker favorites | MD5 dedupe across account favorites and the local library, local fallback storage in `data/qq-stickers`, favorite tags in `data/qq-sticker-favorites.json`, one catalog entry per picture |
| `src/qq-sticker-search.js` + `src/app/qq-sticker-tool.js` | On-demand sticker library | stable `#ref` sticker references from the label store's identity, mood/scene/meme search with recent-use penalty, and `qq_sticker.manage` search/inspect (real visual input)/label/favorite |
| `src/app/qq-message-tools.js` + `src/qq-sent-message-ledger.js` | Reactions and recall | `qq_message.act` emoji reactions on the current/quoted group message and recall of the Bot's own confirmed messages from the last two minutes, recorded in memory at the lowest send layer |
| `src/app/qq-lookup-tool.js` | Read-only QQ profile lookups | `qq_context.lookup` member/group/notice/essence facts limited to people who appeared in the conversation, never sex, age or location |
| `src/app/qq-archive-tool.js` + `fetchQqHistoryPage` in `src/qq-history-retrieval.js` | Server-side history, old files and group files | `qq_context.archive` pages and searches the original conversation's server history on the protocol side, numbers files (`hf-N`), pictures (`hi-N`), group files (`gf-N`) and folders (`gd-N`) per turn, downloads and inspects only listed selectors through the validated file/image paths, strips local image paths, logs counts only |
| `src/qq-action-claims.js` | Bracketed actions that must really happen | which bracketed actions QQ can perform (poke, sticker, picture, reaction, like, recall, favorite, dice, rps, song, Qzone, moderation, friend request), the tool evidence that backs each, refusal text and stripping |
| `src/qq-bot-expression.js` | How the Bot's feelings and vocabulary show this turn | mood → feeling and strength, per-turn typing ideas (bursts, punctuation-only bubbles, bracketed actions, more or fewer bubbles), worn-out words/openers/endings from the Bot's recent messages and a rotating set of fresh expressions; suggestions only |
| `src/qq-bot-life-state.js` + `src/qq-bot-daily-routine.js` | The Bot's continuing state | mood that follows the Bot across conversations, per-conversation first-person inner thoughts from the structured output, the daily routine (one tool-free task per routine day, rolling over at 05:00) and their prompt/tool presentations |
| `src/qq-opinions.js` + `src/app/qq-chat-growth.js` | Scoped opinions and chat adjustments | Commit after successful delivery to a human with persona locks and daily caps |
| `src/qq-account-policy.js` + `src/app/qq-account-update.js` + `src/app/qq-account-tool.js` | Public profile | Login binding, review choices and cooldowns, owner-only `qq_self.account`, scoped image validation, persistent reservations and serialized QQ platform writes |
| `src/qq-bot-personality.js` + `src/qq-affinity-command.js` | Core personality and relationships | operator-set basics, traits, speech sliders, social reactions, character sheet, lorebook and presets; character-card mapping and export; bounded self-adjustment (tool and periodic review), verified owner-directed edits, the change log and undo; the expression bias the behavior plan applies; per-person affinity, familiarity, nickname and history with per-turn/daily clamps, owner floor, half-life fading and same-scope reasons; prompt blocks for replies, lore and judges; `/好感度` parsing |
| `src/qq-character-card.js` | Character-card formats | pure parsing of Character Card V1/V2/V3, Pygmalion and Agnai JSON, PNG text chunks, `.charx` archives and free text; V2/V3 export |
| `src/qq-bot-language-habits.js` | The Bot's own language habits | scoped and global slang/symbol/kaomoji/phrase habits chosen by summaries, persona refreshes and `qq_self.language_habit`; caps, daily model-adoption limit, usage counting from delivered replies, review view and prompt block; scope slang candidates from reviewed knowledge |
| `src/infrastructure/agent/subscription-model-task.js` | Subscription classifier runner | bounded slot pool and queue for Codex/Claude interest judgments, temporary task directories, validated picture files; the engine is chosen through `runQqAgentBackgroundTask` in the turn runner's engine table |
| `src/dashboard-admin-settings.js` | Dashboard advanced-settings validation | main-model settings against the live catalog, identity/role lists and command-access toggles |
| `src/qq-cross-session.js` | Cross-session catalog and event rebinding | listing/resolving group/private selectors or safely rebinding a verified role to a target session |
| `src/qq-cross-session-search.js` | Cross-session chat-record search | chat-history read/search flow: keyword, person-QQ and approximate semantic search over every permitted session or sessions named by label/selector, with per-hit source labels; enforces the third-party private-chat boundary and assembles bounded cross-session material for interest judges |
| `src/qq-operation-log.js` | Unified QQ operation-log fields | aligning actor and source/target scope fields across Agent, administrator, social and cross-session work |
| `src/infrastructure/codex/qq-agent-output.js` | Structured QQ final-output boundary | inner-thought/reply/silence/addressing/attachment/sticker/affinity/mood schema (inner thought generated first, never delivered), the private schema used when the model speaks through `qq_chat.send` (inner thought, sent/silent, affinity, mood) and delivery compatibility translation |
| `src/app/qq-outbound-attachments.js` | Outgoing attachment preparation | writing `qq_chat.send` inline text `content` into the turn's output directory, converting output-directory pictures QQ cannot show to PNG, and turning non-pictures or failed renders into ordinary file sends with a note for the receipt |
| `src/qq-enhancer/convert-image.js` | Picture format detection and conversion | signature-based format detection, SVG safety inspection and render sizing, bounded `rsvg-convert` / `magick` conversion to PNG |
| `src/infrastructure/codex/qq-agent-attachments.js` | Codex generated-image import boundary | copying only current-turn, current-thread, signature-checked generated images into the active QQ task output, including recovery of the latest valid image for an explicit image task that omitted its attachment, while leaving file policy unchanged |
| `src/qq-inbound-files.js` | QQ inbound-file trust and transfer boundary | extracting redacted current/quoted file metadata, assigning turn-local selectors, building group/private URL lookups, and enforcing bounded downloads into the active task input |
| `src/infrastructure/storage/settings-repository.js` | Atomic settings I/O | loading or persisting `data/settings.json` without embedding filesystem code in the composition root |
| `src/qq-codex-turn-recovery.js` | Fused-turn failure isolation | detecting a replacement that exceeds its task-and-effort-specific protocol-idle window and rebuilding one fresh-thread attempt from the original prompt plus accepted fused input |
| `src/qq-reply-steering.js` | QQ follow-up fusion scheduler | a five-second quiet window reset by every new follow-up, snapshot consumption, active-turn steering with interrupt/replacement fallback, completed-draft replacement, failure retention, and active-turn identity checks |
| `src/qq-context-relevance.js` | Distant-chat semantic scoring | cached local semantic profiles and relevance scoring for older human/Bot transcript fragments |
| `src/qq-reply-targeting.js` | Fused-reply addressing policy | bounded participant candidates, structured model-selected quote/mention/plain targeting, and safe plain fallback |
| `src/qq-delivery-receipt.js` | QQ delivery truth boundary | delivered/failed bubble receipts and bounded next-turn failure context |
| `src/qq-codex-session.js` | QQ Codex session policy | temporary/persistent/auto selection, frequency thresholds, and normalized thread-map retention |
| `src/qq-outgoing-mentions.js` | Outgoing QQ mention resolver | exact name/QQ-number parsing, ambiguity rejection, group-member caching, and real `at` segment construction |
| `src/qq-knowledge-base.js` | QQ long-term knowledge domain | changing title/scope policy, slang and meme matching, frequency evidence, deletion review state or its repository |
| `src/dashboard-knowledge-base.js` | Dashboard knowledge-management boundary | validating exact scoped upserts/deletes, stale conflicts, and frequency-evidence preservation |
| `src/qq-knowledge-review.js` | Complex knowledge-review prompt boundary | bounded interest triage, full-evidence main review, and strict result parsing |
| `src/qq-history-retrieval.js` | QQ review-history boundary | Server-history pagination through the platform API, normalization, local merging and deduplication |
| `src/qq-robot-profile.js` | QQ robot-person metadata policy | official `is_robot` precedence, context-assessment normalization, low-risk command filtering and bounded robot-profile state |
| `src/qq-short-term-memory.js` | QQ short-term memory domain | legacy migration, brief/detail, overwrite and stale lifecycle |
| `src/qq-style-review.js` | Human/Bot style-review boundary | flexible main-model prompt, phrase/sentence usage review, punctuation-to-slang references with confidence/boundaries, scoped slang patches, structured parsing and safe compaction |
| `src/qq-manual-ai-task.js` + `src/qq-menu.js` | Pure manual-model-task and QQ-menu policy/presentation boundaries | changing task aliases, scope validation, force-mode guidance, or visual menu sections |
| `src/qq-command-catalog.js` + `src/qq-command-reply.js` | Single QQ command catalog and reply layout | adding a command, its permission key, menu line, description and usage; every command reply uses the shared card, `✅` result and `⚠️` warning shapes |
| `src/qq-manual-ai-task-runner.js` | Manual AI task lifecycle | Foreground results/background acceptance, task locks, bounded job history; background work keeps the existing model limiter |
| `src/infrastructure/agent/agent-process-gate.js` | Host capacity gate before agent CLI starts | Count live processes against the Android phantom limit and available memory, reserve room for just-started turns, wait or refuse with `CODEX_HOST_BUSY` |
| `src/qq-route-command.js` | Per-message routing | Resolve a model ID, number or tier, preserve quotes and keep each selection on its own queued reply |
| `src/qq-reply-model-router.js` | Small talk routing | Compare effective model and effort for the active engine. Reuse the tier from ordinary group interest checks and recognize direct greetings locally |
| `src/app/qq-native-audio.js`, `src/app/qq-video-input.js` | Multimodal input | Check voice capabilities and prepare Codex video input with a local storyboard fallback |
| `src/infrastructure/codex/codex-video-reader.js` | Video Understanding | Verify the thread’s connector and file upload support, check the current input file and prepare the app mention and viewing instructions |
| `src/infrastructure/agent/agent-background-settings.js` | Background-task model tier | Validate `ai.background` and pick the model/effort of a turn that passes `modelTier: "background"`; empty fields follow the reply settings |
| `src/infrastructure/agent/agent-tool-context.js` | Native-tool model-call boundary | Mark async tool context, reject synchronous nested models, explicitly detach background submission from the tool wait chain |
| `src/unified-memory/` | Cross-channel memory | SQLite/FTS/vector hybrid recall, QQ-id/unique-alias person resolution, AI profile promotion, cross-session person scoping, and one-shot brief injection |
| `src/*.js` | Existing domain and infrastructure modules | changing the named capability while it is migrated incrementally |
| `modules/` | Platform clients and optional integrations | changing shared UI, launchers or the QQ social bridge |
| `scripts/` | Operator and deployment commands | changing checks, deployment or the `ncc` CLI; `check.mjs` parses every file in one process and `run-tests.mjs` picks a test concurrency that fits the host (one file at a time on Android) |
| `test/` | Node test suite | every behavior change or extracted boundary |
| `data/` | Local persistent state | never source code; preserve across updates |
| `runtime/` | Logs, generated replies and temporary output | never source code; preserve while diagnosing |

## Dependency rules

1. Channel adapters normalize untrusted payloads before application logic sees them.
2. New environment settings go through `createEnvironmentConfig`; feature modules receive normalized values instead of reading `process.env` directly. Remaining direct reads in `server.js` are migration debt, not a pattern to copy.
3. Initial mutable state is created through `createInitialState`; tests and future embedded runtimes can obtain isolated state instances.
4. Domain modules must not start listeners, install signal handlers or terminate the process.
5. Filesystem, child-process and network side effects should sit behind a small exported function or factory so callers can test policy without performing the side effect.
6. Keep local data in `data/` and generated output in `runtime/`; do not import runtime files as source code.

## Configuration lifecycle

```text
process environment / config/local.env
                 |
                 v
       createEnvironmentConfig
                 |
                 v
          startup defaults
                 |
                 +---- data/settings.json overrides persisted settings
                 v
              app state
```

`config/local.env` is sourced by the repository `ncc start` command. A direct `npm start` only receives the caller's existing process environment. `data/settings.json` stores user-facing settings and overrides the corresponding startup defaults after it is loaded. Secrets should remain in the environment; see [Configuration](CONFIGURATION.md).

## Runtime boundaries

- **HTTP:** the dashboard and management API expose public state, maintenance status and logs. Non-loopback access is rejected unless remote binding and authentication are explicitly configured.
- **OneBot:** webhook payloads are authenticated (bearer token, or the OneBot 11 `X-Signature` HMAC-SHA1 of the exact body) or restricted to loopback, size-limited, normalized and deduplicated before QQ policy runs. Outgoing requests go only through the internal QQ platform API below.
- **Codex:** every main reply, owner/public file task, chat summary, persona/style summary, and complex knowledge review runs through App Server; the legacy `codex exec` reply controller has been removed. Codex owns native multi-turn tool use, plans, context compaction, Web Search, file operations and shell execution. By default (`CODEX_REMOTE_CONTACT_AGENT_TOOL_TRANSPORT=mcp`) the Hub serves its QQ tools from a per-turn MCP server added to the thread's `mcp_servers` config; Codex keeps MCP schemas behind its tool search until the model selects one, re-lists them on every `thread/resume`, and the Hub pre-approves them in Codex because its own dispatcher stays authoritative. `dynamic` keeps App Server dynamic tools through `item/tool/call`, now with `deferLoading`. Either way calls run under the original sender's permissions and the final output must match the strict schema. QQ turns keep every native Codex feature and Codex's own base instructions by default; chat-only deployments may opt into the lean per-thread config and the compact QQ base prompt. Bounded native commentary is separately sanitized and delivered as receipt-bearing task progress. When App Server wraps a commentary item in the complete QQ output object because an output schema is active, the Hub extracts visible `text`/`bubbles` only after exactly validating the object shape, `status`, addressing fields and an empty attachment list. The raw JSON envelope, plans, silent results, attachment-bearing intermediate results and final-schema JSON remain internal. Follow-up replacement, renewed task/effort deadlines and one fresh-thread recovery retain the existing semantics. Replacement protocol-idle detection uses the same effective task-and-effort window instead of a fixed one-minute cutoff. Persistent scopes reuse a thread only when its saved SHA-256 tool fingerprint matches. With dynamic tools the fingerprint covers the exact definitions, because Codex 0.158+ does not replace dynamic tools on `thread/resume`; with MCP it is one transport fingerprint, because MCP tools are listed again on resume. Catalog changes under dynamic tools, a transport change, and legacy records without a fingerprint start a fresh thread with the complete current context. The new mapping is persisted after confirmed delivery. Every child receives an isolated allowlisted environment, concurrency limits, and current model, effort, summary, personality and service-tier settings.
- **Claude Code:** with `CODEX_REMOTE_CONTACT_AGENT_ENGINE=claude`, the same turn runner calls `src/infrastructure/claude/claude-code-turn.js` instead, and the prompts, dynamic tools, structured Schema, follow-up fusion and recovery above it stay unchanged. Each turn starts one `claude -p` stream-json process: QQ tools go back to the Hub through the same per-turn MCP bridge and run with the original sender's permissions, and `ENABLE_TOOL_SEARCH=true` plus the `ToolSearch` tool keep their schemas deferred; the final output uses `--json-schema`; follow-ups are written to stdin and counted as consumed once their echoed message uuid comes back, and a replacement first sends an interrupt control request. Every turn runs with `--restricted`, `--setting-sources ''` and `--strict-mcp-config`, so file tools only reach the cwd and the turn workspace, WebFetch is not offered, and only owner/administrator file tasks get Bash. Session ids are stored as `claude:<uuid>` in the same thread mapping; after switching back to Codex those ids are ignored and a new thread is started.
- **QQ context:** after adjacent-repeat compaction, one contiguous recent window is always sent in full (group 20, explicit group 30, expanded group 48; private 30 or expanded 60). Semantic selection runs only over the older retained transcript and covers both human and Bot messages. Current text, quote and fused follow-ups form one query that is also reused across short-term, knowledge, impression and unified-memory recall.
- **QQ delivery:** the main model decides from full context whether a turn is casual or a substantive deliverable; problem solving, code, writing, summaries, and short task continuations use completion rather than the casual length hint. Before OneBot delivery, `src/qq-reply-chunks.js` splits text above the per-message safety limit into ordered bubbles at paragraph/sentence boundaries, avoiding both the old 900-character reply cut and one oversized send. Multi-sender fused turns expose bounded participants to the main model; every candidate can be selected for quote or mention through the structured `reply` object, while a missing/invalid target safely falls back to plain delivery. Legacy target markers are stripped from structured visible text before the human-style guard. The casual length budget is only a prompt hint: that guard may trim a template opener or split a short reply into bubbles, but never drops model-written content. Single-sender turns still use the relationship-based quote/mention/plain policy. OneBot bubble results are converted into delivery receipts; only delivered text enters sent-message memory, while failures are retained separately for the next model turn.
- **Model responsibilities:** the configured OpenRouter, DeepSeek, or custom OpenAI-compatible interest model is the lightweight background-decision and miscellaneous-triage plane. Provider adaptation is isolated in `src/interest-model-provider.js`; secrets stay in environment configuration while provider/model selection is persisted. It handles only bounded triggers, classification, risk labels, simple review, and whether a frozen same-sender batch after a Bot reply truly continues that exchange. The main Codex model owns conversation, summaries, tool research, topic selection, scoped term/punctuation labeling, knowledge extraction, complex reasoning, and final replies. All contextual meanings for terms, phrases and punctuation converge on the existing scoped slang knowledge variants; language profiles keep only structural usage rules and references to those entries.
- **Storage:** settings, memory and social state are local files. `data/settings.json` is loaded and atomically replaced through `src/infrastructure/storage/settings-repository.js`; the pure snapshot includes all native Codex runtime parameters. The QQ-scope-to-Codex-thread map is atomically stored in `data/qq-codex-sessions.json` without duplicating thread content. `qq-knowledge-base` preserves malformed input and enables read-only protection. Other memory load/save paths should move behind repositories incrementally. Avatars and knowledge pictures live under `data/qq-memory-images/`; records keep only image ids, and unreferenced files are pruned only when both person impressions and the knowledge base loaded safely.
- **Recurring and manual work:** `src/wall-clock-scheduler.js` only wakes domain checks. Due times stay in domain stores: ordinary-interest cycles and short-term memory use `data/qq-memory.json`, knowledge-frequency review uses `data/qq-knowledge-base.json`, and adaptive/persona clocks remain in their persona files. Startup and channel restoration run one immediate catch-up pass, and completed work establishes the next clock anchor. `/api/qq/ai-tasks`, QQ `/AI任务`, and NCC reuse the same summary/review functions, scope validation, and concurrency locks; force mode bypasses only scheduling and normal sample conditions. Automatic and manual low-frequency knowledge review both use the `qq-enhancer` structured channel for bounded interest triage, then start the main Codex model for full-evidence final review.

## QQ protocol side

The Hub never posts OneBot actions directly. Every request to the protocol side goes through `qqPlatform.call(operation, params, { signal, timeoutMs })` (`callQqPlatform` in `src/server.js`, injected into modules as `callQqPlatform` or `callAction`):

- `qq-platform-operations.js` is the contract: one camelCase operation per thing the Hub needs (`sendGroupMessage`, `getGroupHistory`, `poke`, `shareContact`, `handleRequest`, ...). Parameters and results use OneBot 11 / go-cqhttp shapes, so callers read `result.body.data` as before.
- `qq-platform-backends.js` maps operations to each backend's routes: a OneBot action (with optional payload/response translation), a route of NapCat's social bridge, a Hub-local answer, or an ordered fallback list. `false` marks what a backend cannot do; callers get `{ ok: false, unsupported: true }` without a request and say so instead of failing obscurely.
- `qq-platform-client.js` runs the routes. Fallbacks stop after an ambiguous bridge result and never retry a thrown write, so a write is not sent twice. With `CODEX_REMOTE_CONTACT_QQ_PLATFORM=auto` (default) the backend is chosen from `get_version_info` before the first call and again whenever the protocol side comes back after being unreachable. `/api/maintenance` `oneBot.platform` shows the active backend and its unsupported operations.
- `src/app/onebot-health.js` manages caching, shared in-flight checks and startup retries. The Hub and `scripts/onebot-status.mjs` use `qq-login-status.js` for the read-only `getLoginStatus` operation. The LLBot extension reads online state, account ID and nickname together from `qqProtocol.selfInfo`. If the action is missing, the probe confirms online status with `getStatus` before calling `getLoginInfo`. Other backends use standard login information. Account writes still verify the account with `getLoginInfo`.

Backends today: `llbot` (LuckyLilliaBot: native `contact` segments, camelCase history order flag, plus the actions of this project's LLBot plugin `modules/llbot-extensions/`: signed mini-app cards, sticker favorites, the ordinary friend-request list and experimental proactive friend/group requests over QQ's legacy JCE commands), `napcat` (NapCat extensions plus the optional social bridge), `onebot11` (standard actions only). A protocol side that answers 404/1404 for an action is reported as unsupported for that call.

`modules/llbot-extensions/` is a LuckyLilliaBot plugin (cordis, plain ESM, no dependencies). It injects LLBot's `onebot` service and adds OneBot actions to its `actionMap` without replacing LLBot's own, using the NTQQ protocol services (`qqProtocol.sendPB`, `ntMsgApi`, `ntFriendApi`, `ntGroupApi`, `ntUserApi`) and small protobuf/JCE codecs. Its unit tests run without LLBot (`test/llbot-extensions.test.js`).

To move to another protocol side: add one backend that starts from `onebot11.routes` and overrides only what differs, add its `get_version_info` name to detection, cover it in `test/qq-platform-client.test.js`, and teach the operator controller to start it. Callers and prompts do not change. Inbound events already arrive as standard OneBot 11 and pass through `src/channels/qq/onebot-event.js`.

## Adding a feature

1. Pick the narrowest domain module. Create a directory under `src/channels/`, `src/app/` or an existing domain when the boundary is clear.
2. Add configuration in `src/config/environment.js`, including defaulting and bounds, instead of adding another direct `process.env` read to `src/server.js`.
3. Export pure parsing and policy functions separately from side-effecting functions.
4. Wire the module in `src/server.js`; keep the wiring small.
5. Add a focused `test/<capability>.test.js` file and run `npm run verify`.

## Incremental extraction roadmap

The remaining `src/server.js` code should be reduced in behavior-preserving slices:

1. Continue moving individual dashboard/API route handlers behind the new `src/channels/http/hub-http-server.js` boundary.
2. Move QQ reply delivery into `src/channels/qq/`; OneBot API calls already go through `src/infrastructure/qq-platform/`.
3. Move the remaining legacy Codex quota readers (rollout files, log database, desktop cache) into `src/infrastructure/codex/`; Agent turn execution and protocol usage reads are already extracted.
4. Move the remaining memory persistence into repositories under `src/infrastructure/storage/`; settings are already extracted.

Each slice should keep the public API stable and land with its own regression tests. Avoid a single large file-move commit: it makes behavioral review and rollback harder.

## Change checklist

1. Identify the boundary and its untrusted inputs.
2. Preserve persisted schemas or add a compatible migration.
3. Add focused unit tests and integration coverage where side effects meet policy.
4. Run `npm run verify`.
5. Update both language versions of affected documentation and the packaged skill when operator behavior changes.
