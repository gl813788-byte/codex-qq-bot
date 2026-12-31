#!/usr/bin/env bash
set -euo pipefail

resolve_script_path() {
  local source="${1:-$0}"
  while [ -L "$source" ]; do
    local dir
    dir="$(cd -P "$(dirname "$source")" && pwd)"
    source="$(readlink "$source")"
    [[ "$source" != /* ]] && source="$dir/$source"
  done
  cd -P "$(dirname "$source")" && pwd
}

SCRIPT_DIR="$(resolve_script_path "$0")"
PROJECT_DIR="${GPT_QQ_BOT_HOME:-$(cd "$SCRIPT_DIR/.." && pwd)}"
ENVIRONMENT_DETECTOR="$PROJECT_DIR/scripts/install-environment.sh"
TERMUX_PROOT_SCRIPT="$PROJECT_DIR/scripts/termux-proot.command"

if [ -z "${CODEX_QQ_BOT_TERMUX_GUEST_ACTIVE:-}" ] &&
  [ -f "$ENVIRONMENT_DETECTOR" ] &&
  [ "$(bash "$ENVIRONMENT_DETECTOR" --platform)" = "termux" ]; then
  [ -x "$TERMUX_PROOT_SCRIPT" ] || {
    printf '[ncc] 错误：缺少 Termux PRoot 入口：%s\n' "$TERMUX_PROOT_SCRIPT" >&2
    exit 1
  }
  exec bash "$TERMUX_PROOT_SCRIPT" "$@"
fi

export PATH="${CODEX_QQ_BOT_MANAGED_NODE_HOME:-${CODEX_QQ_BOT_USER_PREFIX:-$HOME/.local}/share/codex-qq-bot/node}/bin:${CODEX_QQ_BOT_USER_PREFIX:-$HOME/.local}/bin:$PATH"
SETTINGS_FILE="$PROJECT_DIR/data/settings.json"
LOCAL_ENV_FILE="$PROJECT_DIR/config/local.env"
DEPLOY_SCRIPT="$PROJECT_DIR/scripts/deploy.command"
SETUP_COMPLETE_KEY="CODEX_REMOTE_CONTACT_NCC_SETUP_COMPLETED"
ENVIRONMENT_PREPARED_KEY="CODEX_REMOTE_CONTACT_NCC_ENVIRONMENT_PREPARED"
ENVIRONMENT_SOURCE_KEY="CODEX_REMOTE_CONTACT_NCC_ENVIRONMENT_SOURCE"
HUB_URL="${GPT_QQ_BOT_HUB_URL:-http://127.0.0.1:3789}"
LOG_FILE="${CODEX_REMOTE_CONTACT_LOG_FILE:-$PROJECT_DIR/runtime/logs/hub.jsonl}"
ONEBOT_API_BASE_DEFAULT="http://127.0.0.1:3000"
QQ_WEB_SEARCH_PRESET="${CODEX_REMOTE_CONTACT_QQ_WEB_PRESET:-balanced}"
QQ_WEB_SEARCH_PROVIDERS="${CODEX_REMOTE_CONTACT_QQ_WEB_PROVIDERS:-tavily,bing,baidu,so360,sogou,duckduckgo}"
QQ_WEB_SEARCH_TIMEOUT_MS="${CODEX_REMOTE_CONTACT_QQ_WEB_TIMEOUT_MS:-12000}"
QQ_WEB_SEARCH_ATTEMPT_TIMEOUT_MS="${CODEX_REMOTE_CONTACT_QQ_WEB_ATTEMPT_TIMEOUT_MS:-6500}"

log() {
  printf '[ncc] %s\n' "$*"
}

die() {
  log "错误：$*" >&2
  exit 1
}

pause() {
  printf '\n按回车继续...'
  read -r _ || true
}

ask_yes_no() {
  local prompt="$1"
  local default="${2:-Y}"
  local answer
  printf '%s [%s] ' "$prompt" "$default"
  read -r answer || true
  answer="${answer:-$default}"
  [[ "$answer" != [nN]* ]]
}

need_node() {
  command -v node >/dev/null 2>&1 || die "需要 Node.js。请直接运行 ncc 启动首次部署。"
}

ensure_settings() {
  local created_local_state="0"
  mkdir -p "$PROJECT_DIR/data" "$PROJECT_DIR/config" "$PROJECT_DIR/runtime/logs" "$PROJECT_DIR/runtime/replies"
  if [ ! -f "$SETTINGS_FILE" ]; then
    cp "$PROJECT_DIR/config/settings.example.json" "$SETTINGS_FILE"
    log "已创建 $SETTINGS_FILE"
    created_local_state="1"
  fi
  if [ ! -f "$LOCAL_ENV_FILE" ]; then
    touch "$LOCAL_ENV_FILE"
    created_local_state="1"
  fi
  if [ "$created_local_state" = "1" ] && [ -z "$(env_file_value "$LOCAL_ENV_FILE" "$SETUP_COMPLETE_KEY")" ]; then
    mark_setup_state "0"
  fi
}

json_update() {
  need_node
  local script="$1"
  node - "$SETTINGS_FILE" "$script" <<'NODE'
const fs = require("fs");
const file = process.argv[2];
const script = process.argv[3];
const data = JSON.parse(fs.readFileSync(file, "utf8"));
const fn = new Function("data", script);
fn(data);
data.updatedAt = new Date().toISOString();
fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
NODE
}

csv_to_json_array_js() {
  local raw="$1"
  RAW_VALUE="$raw" node - <<'NODE'
const raw = process.env.RAW_VALUE || "";
const values = [...new Set(raw.split(/[,\s，、]+/).map((item) => item.trim()).filter(Boolean))];
process.stdout.write(JSON.stringify(values));
NODE
}

set_env_value() {
  local key="$1"
  local value="$2"
  mkdir -p "$(dirname "$LOCAL_ENV_FILE")"
  touch "$LOCAL_ENV_FILE"
  local tmp="$LOCAL_ENV_FILE.tmp.$$"
  grep -v "^export ${key}=" "$LOCAL_ENV_FILE" > "$tmp" 2>/dev/null || true
  printf "export %s=%q\n" "$key" "$value" >> "$tmp"
  mv "$tmp" "$LOCAL_ENV_FILE"
  chmod 600 "$LOCAL_ENV_FILE"
}

env_file_value() {
  local file="$1"
  local key="$2"
  [ -f "$file" ] || return 0
  sed -n "s/^export ${key}=//p; s/^${key}=//p" "$file" | tail -n 1 | sed "s/^'//; s/'$//"
}

mark_setup_state() {
  set_env_value "$SETUP_COMPLETE_KEY" "$1"
}

calculate_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$@" | sha256sum | awk '{print $1}'
  else
    shasum -a 256 "$@" | shasum -a 256 | awk '{print $1}'
  fi
}

dependency_fingerprint() {
  local files=("$PROJECT_DIR/package.json")
  [ -f "$PROJECT_DIR/package-lock.json" ] && files+=("$PROJECT_DIR/package-lock.json")
  { calculate_sha256 "${files[@]}"; node -p '[process.platform, process.arch, process.versions.modules].join(":")'; } | calculate_sha256
}

current_source_id() {
  local source_marker="$PROJECT_DIR/.codex-qq-bot-install-source"
  local value=""
  if [ -r "$source_marker" ]; then
    value="$(sed -n 's/^archive_sha256=//p' "$source_marker" | head -n 1)"
    [ -n "$value" ] && {
      printf 'archive:%s:packages:%s\n' "$value" "$(dependency_fingerprint)"
      return
    }
  fi
  if command -v git >/dev/null 2>&1 && git -C "$PROJECT_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    value="$(git -C "$PROJECT_DIR" rev-parse HEAD 2>/dev/null || true)"
    [ -n "$value" ] && {
      printf 'git:%s:packages:%s\n' "$value" "$(dependency_fingerprint)"
      return
    }
  fi
  printf 'unmarked\n'
}

environment_is_prepared() {
  local prepared=""
  local prepared_source=""
  prepared="$(env_file_value "$LOCAL_ENV_FILE" "$ENVIRONMENT_PREPARED_KEY")"
  prepared_source="$(env_file_value "$LOCAL_ENV_FILE" "$ENVIRONMENT_SOURCE_KEY")"
  [ "$prepared" = "1" ] || return 1
  [ -n "$prepared_source" ] || return 1
  [ "$prepared_source" = "$(current_source_id)" ] || return 1
  command -v node >/dev/null 2>&1 || return 1
  command -v npm >/dev/null 2>&1 || return 1
  command -v codex >/dev/null 2>&1 || return 1
  [ "$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || printf '0')" -ge 20 ] || return 1
  [ -d "$PROJECT_DIR/node_modules" ] || return 1
  (cd "$PROJECT_DIR" && npm ls --global=false --include=dev --include=optional --depth=0 --silent >/dev/null 2>&1) || return 1
}

setup_is_complete() {
  local state
  state="$(env_file_value "$LOCAL_ENV_FILE" "$SETUP_COMPLETE_KEY")"
  if [ "$state" = "1" ]; then
    return 0
  fi
  if [ "$state" = "0" ]; then
    return 1
  fi

  # Existing installations from before v1.1.7 already have both local files.
  # Adopt them without forcing a new first-run wizard, then persist the decision.
  if [ -f "$SETTINGS_FILE" ] && [ -f "$LOCAL_ENV_FILE" ] && command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
    local major
    major="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || printf '0')"
    if [ "$major" -ge 20 ]; then
      mark_setup_state "1"
      log "已识别并接管现有部署，后续直接进入 ncc 常规菜单。"
      return 0
    fi
  fi
  return 1
}

mask_secret() {
  local value="$1"
  if [ -z "$value" ]; then
    printf '<未设置>'
  elif [ "${#value}" -le 8 ]; then
    printf '****'
  else
    printf '****%s' "${value: -4}"
  fi
}

search_config() {
  ensure_settings
  local tavily_key provider
  tavily_key="${TAVILY_API_KEY:-${CODEX_REMOTE_CONTACT_TAVILY_API_KEY:-}}"
  [ -n "$tavily_key" ] || tavily_key="$(env_file_value "$LOCAL_ENV_FILE" TAVILY_API_KEY)"
  [ -n "$tavily_key" ] || tavily_key="$(env_file_value "$LOCAL_ENV_FILE" CODEX_REMOTE_CONTACT_TAVILY_API_KEY)"

  provider="auto"
  [ -n "$tavily_key" ] && provider="tavily"

  set_env_value "CODEX_REMOTE_CONTACT_QQ_WEB_LOOKUP" "1"
  set_env_value "CODEX_REMOTE_CONTACT_QQ_WEB_PRESET" "$QQ_WEB_SEARCH_PRESET"
  set_env_value "CODEX_REMOTE_CONTACT_QQ_WEB_PROVIDERS" "$QQ_WEB_SEARCH_PROVIDERS"
  set_env_value "CODEX_REMOTE_CONTACT_QQ_WEB_PROVIDER" "$provider"
  set_env_value "CODEX_REMOTE_CONTACT_QQ_WEB_TIMEOUT_MS" "$QQ_WEB_SEARCH_TIMEOUT_MS"
  set_env_value "CODEX_REMOTE_CONTACT_QQ_WEB_LOOKUP_TIMEOUT_MS" "$QQ_WEB_SEARCH_TIMEOUT_MS"
  set_env_value "CODEX_REMOTE_CONTACT_QQ_WEB_ATTEMPT_TIMEOUT_MS" "$QQ_WEB_SEARCH_ATTEMPT_TIMEOUT_MS"
  if [ -n "$tavily_key" ]; then
    set_env_value "TAVILY_API_KEY" "$tavily_key"
  fi

  log "联网搜索配置已保存到 $LOCAL_ENV_FILE"
  log "搜索预设：$QQ_WEB_SEARCH_PRESET"
  log "厂商顺序：$QQ_WEB_SEARCH_PROVIDERS"
  log "优先厂商：$provider"
  log "Tavily key：$(mask_secret "$tavily_key")"
}

# These checks can target a newly typed URL. Keep credentials from the
# current shell out of the unauthenticated setup probe.
probe_onebot() {
  ONEBOT_API_BASE="$1" ONEBOT_ACCESS_TOKEN="" CODEX_REMOTE_CONTACT_ONEBOT_TOKEN="" \
    node "$SCRIPT_DIR/onebot-status.mjs" "${@:2}"
}

show_status() {
  ensure_settings
  printf '\nCodex QQ Bot 状态\n'
  printf '项目目录：%s\n' "$PROJECT_DIR"
  printf '配置文件：%s\n' "$SETTINGS_FILE"
  printf '本地环境：%s\n' "$LOCAL_ENV_FILE"
  printf 'Node: %s\n' "$(command -v node >/dev/null 2>&1 && node --version || echo missing)"
  printf 'npm: %s\n' "$(command -v npm >/dev/null 2>&1 && npm --version || echo missing)"
  printf 'AI 引擎：%s\n' "$(engine_label "$(current_engine)")"
  printf 'Codex: %s\n' "$(command -v codex >/dev/null 2>&1 && command -v codex || echo missing)"
  printf 'Claude Code: %s\n' "$(command -v claude >/dev/null 2>&1 && command -v claude || echo missing)"
  printf 'OneBot: '
  local onebot_base
  onebot_base="$(grep '^export ONEBOT_API_BASE=' "$LOCAL_ENV_FILE" 2>/dev/null | tail -n 1 | sed 's/^export ONEBOT_API_BASE=//; s/^'\''//; s/'\''$//' || true)"
  [ -n "$onebot_base" ] || onebot_base="$ONEBOT_API_BASE_DEFAULT"
  if probe_onebot "$onebot_base" >/dev/null 2>&1; then
    printf '可连接（%s）\n' "$onebot_base"
  else
    printf '不可连接（%s）\n' "$onebot_base"
  fi
  printf 'Hub: '
  if command -v curl >/dev/null 2>&1 && curl -fsS --max-time 2 "${HUB_URL%/}/api/state" >/dev/null 2>&1; then
    printf '可连接（%s）\n' "$HUB_URL"
  else
    printf '不可连接（%s）\n' "$HUB_URL"
  fi
}

codex_menu() {
  local should_pause="${1:-1}"
  printf '\nCodex 登录与检测\n'
  if ! command -v codex >/dev/null 2>&1; then
    log "没有找到 Codex CLI，或它不在 PATH 里。"
    log "请先运行根目录的 一键部署.command 尝试安装，或手动安装 Codex CLI。"
    if [ "$should_pause" = "1" ]; then pause; fi
    return
  fi
  codex --version || true
  printf '\n现在打开 Codex 登录吗？[Y/n] '
  read -r answer || true
  if [[ "${answer:-Y}" != [nN]* ]]; then
    codex login
  fi
  printf '\n现在做一次 Codex 鉴权测试吗？[Y/n] '
  read -r test_answer || true
  if [[ "${test_answer:-Y}" != [nN]* ]]; then
    codex exec --ephemeral --skip-git-repo-check -C "$PROJECT_DIR" "Only output OK"
  fi
  if [ "$should_pause" = "1" ]; then pause; fi
}

claude_menu() {
  local should_pause="${1:-1}"
  printf '\nClaude Code 登录与检测\n'
  if ! command -v claude >/dev/null 2>&1; then
    log "没有找到 Claude Code CLI，或它不在 PATH 里。"
    log "安装方法：curl -fsSL https://claude.ai/install.sh | bash"
    if [ "$should_pause" = "1" ]; then pause; fi
    return
  fi
  claude --version || true
  if claude auth status >/dev/null 2>&1; then
    log "Claude Code 已登录。"
  elif ask_yes_no "Claude Code 还没登录，现在登录吗？" "Y"; then
    claude auth login || true
  fi
  if ask_yes_no "现在做一次 Claude Code 鉴权测试吗？" "Y"; then
    (cd "$PROJECT_DIR" && claude -p --tools "" --setting-sources "" --strict-mcp-config --no-session-persistence "Only output OK")
  fi
  if [ "$should_pause" = "1" ]; then pause; fi
}

current_engine() {
  local engine
  engine="$(env_file_value "$LOCAL_ENV_FILE" CODEX_REMOTE_CONTACT_AGENT_ENGINE)"
  case "$engine" in
    claude) printf 'claude' ;;
    *) printf 'codex' ;;
  esac
}

engine_label() {
  case "$1" in
    claude) printf 'Claude Code' ;;
    *) printf 'Codex' ;;
  esac
}

set_engine() {
  local engine="${1:-}"
  case "$engine" in
    codex|claude) ;;
    *) die "引擎只能是 codex 或 claude。" ;;
  esac
  if ! command -v "$engine" >/dev/null 2>&1; then
    log "警告：PATH 里找不到 $engine 命令，Hub 启动后回复会失败。"
  fi
  set_env_value "CODEX_REMOTE_CONTACT_AGENT_ENGINE" "$engine"
  log "AI 引擎已设为 $(engine_label "$engine")。已运行的 Hub 需要重启才会切换。"
}

# 交互启动时询问本次用哪个引擎，直接回车沿用上次的选择；
# 非交互启动（launchd、脚本调用）不询问，沿用 config/local.env 里保存的值。
choose_engine() {
  local saved choice
  saved="$(current_engine)"
  [ -t 0 ] || return 0
  printf '\n选择这次使用的 AI 引擎（当前：%s）\n' "$(engine_label "$saved")"
  printf '  1) Codex\n  2) Claude Code\n'
  printf '请选择 [回车沿用 %s]：' "$(engine_label "$saved")"
  read -r choice || true
  case "${choice:-}" in
    1|codex) set_engine codex ;;
    2|claude) set_engine claude ;;
    "") log "沿用 $(engine_label "$saved")。" ;;
    *) log "未知选项，沿用 $(engine_label "$saved")。" ;;
  esac
}

engine_menu() {
  printf '\n当前 AI 引擎：%s\n' "$(engine_label "$(current_engine)")"
  printf '  1) Codex\n  2) Claude Code\n  0) 返回\n'
  printf '请选择：'
  local choice
  read -r choice || true
  case "${choice:-}" in
    1) set_engine codex ;;
    2) set_engine claude ;;
    *) ;;
  esac
  pause
}

qq_menu() {
  local should_pause="${1:-1}"
  ensure_settings
  printf '\nQQ / OneBot 配置\n'
  printf 'OneBot API 地址 [%s]: ' "$ONEBOT_API_BASE_DEFAULT"
  read -r onebot_base || true
  onebot_base="${onebot_base:-$ONEBOT_API_BASE_DEFAULT}"
  set_env_value "ONEBOT_API_BASE" "$onebot_base"
  local login_status
  if login_status="$(probe_onebot "$onebot_base" --details 2>/dev/null)"; then
    log "OneBot 可以连接："
    printf '%s\n' "$login_status"
  else
    log "暂时连不上 OneBot。请先启动 NapCat/LLBot 并登录 QQ，然后再运行 ncc。"
  fi
  printf '\n主人 QQ 号，多个用空格或逗号分隔：'
  read -r owners || true
  if [ -n "${owners:-}" ]; then
    local owners_json
    owners_json="$(csv_to_json_array_js "$owners")"
    json_update "data.qq = data.qq || {}; data.qq.ownerUserIds = ${owners_json};"
  fi
  printf 'QQ群白名单，多个用空格或逗号分隔：'
  read -r groups || true
  if [ -n "${groups:-}" ]; then
    local groups_json
    groups_json="$(csv_to_json_array_js "$groups")"
    json_update "data.qq = data.qq || {}; data.qq.allowedGroups = ${groups_json};"
  fi
  log "QQ 设置已保存。"
  if [ "$should_pause" = "1" ]; then pause; fi
}

owner_menu() {
  ensure_settings
  printf '\n设置主人 QQ 号，多个用空格或逗号分隔：'
  read -r owners || true
  [ -n "${owners:-}" ] || return
  local owners_json
  owners_json="$(csv_to_json_array_js "$owners")"
  json_update "data.qq = data.qq || {}; data.qq.ownerUserIds = ${owners_json};"
  log "主人 QQ 号已保存。"
  pause
}

groups_menu() {
  ensure_settings
  printf '\n设置 QQ 群白名单，多个用空格或逗号分隔：'
  read -r groups || true
  [ -n "${groups:-}" ] || return
  local groups_json
  groups_json="$(csv_to_json_array_js "$groups")"
  json_update "data.qq = data.qq || {}; data.qq.allowedGroups = ${groups_json};"
  log "QQ群白名单已保存。"
  pause
}

normalize_session_mode() {
  case "${1:-}" in
    auto|automatic|自动) printf 'auto\n' ;;
    persistent|long|长期) printf 'persistent\n' ;;
    temporary|temp|ephemeral|临时|一次性) printf 'temporary\n' ;;
    inherit|default|继承|默认) printf 'inherit\n' ;;
    *) return 1 ;;
  esac
}

show_session_modes() {
  ensure_settings
  if command -v curl >/dev/null 2>&1 && curl -fsS --max-time 2 "${HUB_URL%/}/api/state" >/tmp/codex-qq-session-state.json 2>/dev/null; then
    node - /tmp/codex-qq-session-state.json <<'NODE'
const fs = require("fs");
const state = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const session = state.qq?.codexSession || {};
console.log(`默认模式：${session.defaultMode || "auto"}`);
console.log(`长期线程：${session.activeThreads || 0}`);
const scopes = Object.entries(session.scopes || {});
console.log(scopes.length ? "范围覆盖：" : "范围覆盖：<无>");
for (const [scopeId, mode] of scopes) console.log(`  ${scopeId}: ${mode}`);
NODE
    rm -f /tmp/codex-qq-session-state.json
    return
  fi
  node - "$SETTINGS_FILE" <<'NODE'
const fs = require("fs");
const settings = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const session = settings.qq?.codexSession || {};
console.log(`默认模式：${session.defaultMode || "auto"}`);
const scopes = Object.entries(session.scopes || {});
console.log(scopes.length ? "范围覆盖：" : "范围覆盖：<无>");
for (const [scopeId, mode] of scopes) console.log(`  ${scopeId}: ${mode}`);
NODE
}

set_session_mode() {
  ensure_settings
  local mode scope_id payload
  mode="$(normalize_session_mode "${1:-}")" || die "会话模式只能是 auto、persistent、temporary 或 inherit。"
  scope_id="${2:-}"
  if [ "$mode" = "inherit" ] && [ -z "$scope_id" ]; then
    die "inherit 必须指定群号或 private:QQ号。"
  fi
  if [ -n "$scope_id" ] && [[ ! "$scope_id" =~ ^[1-9][0-9]{4,12}$ && ! "$scope_id" =~ ^private:[1-9][0-9]{4,12}$ ]]; then
    die "范围必须是 QQ 群号或 private:QQ号。"
  fi
  payload="$(MODE="$mode" SCOPE_ID="$scope_id" node - <<'NODE'
const mode = process.env.MODE;
const scopeId = process.env.SCOPE_ID;
process.stdout.write(JSON.stringify(scopeId ? { mode, scopeId } : { mode }));
NODE
)"
  if command -v curl >/dev/null 2>&1 && curl -fsS --max-time 2 "${HUB_URL%/}/api/state" >/dev/null 2>&1; then
    curl -fsS --max-time 8 -X POST "${HUB_URL%/}/api/qq/session-mode" \
      -H 'content-type: application/json' \
      -d "$payload" >/dev/null
  else
    MODE="$mode" SCOPE_ID="$scope_id" node - "$SETTINGS_FILE" <<'NODE'
const fs = require("fs");
const file = process.argv[2];
const data = JSON.parse(fs.readFileSync(file, "utf8"));
const mode = process.env.MODE;
const scopeId = process.env.SCOPE_ID;
data.qq ||= {};
data.qq.codexSession ||= { defaultMode: "auto", scopes: {} };
data.qq.codexSession.scopes ||= {};
if (!scopeId) data.qq.codexSession.defaultMode = mode;
else if (mode === "inherit") delete data.qq.codexSession.scopes[scopeId];
else data.qq.codexSession.scopes[scopeId] = mode;
data.updatedAt = new Date().toISOString();
fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
NODE
  fi
  log "会话模式已保存：${scope_id:-默认} -> $mode"
  show_session_modes
}

session_menu() {
  show_session_modes
  printf '\n模式 auto/persistent/temporary（直接回车只查看）：'
  read -r mode || true
  [ -n "${mode:-}" ] || {
    pause
    return
  }
  printf '群号或 private:QQ号（留空修改默认模式）：'
  read -r scope_id || true
  set_session_mode "$mode" "${scope_id:-}"
  pause
}

show_ai_tasks() {
  command -v curl >/dev/null 2>&1 || die "缺少 curl，无法连接 Hub AI 任务中心。"
  need_node
  curl -fsS --max-time 5 "${HUB_URL%/}/api/qq/ai-tasks" | node -e '
    let raw = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => raw += chunk);
    process.stdin.on("end", () => {
      const data = JSON.parse(raw);
      console.log("AI 手动任务中心");
      console.log("================");
      console.log(`当前模型：${data.model || "unknown"} / ${data.reasoningEffort || "default"}`);
      console.log(`运行中：${data.running?.length ? data.running.join("、") : "无"}`);
      console.log("");
      for (const [index, task] of (data.tasks || []).entries()) {
        console.log(`${index + 1}) ${task.icon || "•"} ${task.label}  [${task.id}]`);
        console.log(`   ${task.description}`);
        console.log(`   范围：${task.scope}`);
      }
      console.log("");
      for (const job of (data.jobs || []).slice(-10)) {
        console.log(`任务 ${job.jobId}：${job.taskId} / ${job.state}${job.reason ? ` / ${job.reason}` : ""}`);
      }
      console.log("运行：ncc ai-run <任务> [群号|private:QQ号] [--force] [--full] [--background]");
      console.log("强制执行只跳过到期、冷却和常规样本门槛，不绕过权限、白名单、并发锁或数据安全。");
    });
  '
}

run_ai_task() {
  command -v curl >/dev/null 2>&1 || die "缺少 curl，无法连接 Hub AI 任务中心。"
  need_node
  local task_id="${1:-}" scope_id="${2:-}" force="false" full_history="false" background="false" arg payload
  [ -n "$task_id" ] || die "请指定任务。先运行 ncc ai-tasks 查看列表。"
  shift $(( $# > 0 ? 1 : 0 ))
  if [ -n "$scope_id" ] && [[ "$scope_id" != --* ]]; then
    shift $(( $# > 0 ? 1 : 0 ))
  else
    scope_id=""
  fi
  for arg in "$@"; do
    case "$arg" in
      "") ;;
      --force|-f|强制) force="true" ;;
      --full|--all|完整|全部) full_history="true" ;;
      --background|后台) background="true" ;;
      *) die "未知 AI 任务参数：$arg" ;;
    esac
  done
  payload="$(TASK_ID="$task_id" SCOPE_ID="$scope_id" FORCE="$force" FULL_HISTORY="$full_history" AI_TASK_BACKGROUND="$background" node - <<'NODE'
const body = {
  taskId: process.env.TASK_ID,
  force: process.env.FORCE === "true",
  fullHistory: process.env.FULL_HISTORY === "true",
  background: process.env.AI_TASK_BACKGROUND === "true"
};
if (process.env.SCOPE_ID) body.scopeId = process.env.SCOPE_ID;
process.stdout.write(JSON.stringify(body));
NODE
)"
  curl -sS --max-time 1200 -X POST "${HUB_URL%/}/api/qq/ai-tasks" \
    -H 'content-type: application/json' \
    -d "$payload" | node -e '
      let raw = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => raw += chunk);
      process.stdin.on("end", () => {
        const data = JSON.parse(raw);
        const state = data.accepted ? "已提交后台，尚未完成" : data.ok ? "完成" : data.busy ? "运行中" : "未执行";
        console.log(`${data.taskId || "AI task"}：${state}`);
        if (data.scopeId) console.log(`范围：${data.scopeId}`);
        if (data.jobId) console.log(`任务编号：${data.jobId}`);
        if (data.durationMs != null) console.log(`耗时：${data.durationMs}ms`);
        if (data.summary) console.log(`\n${data.summary}`);
        if (data.reason || data.error) console.log(`原因：${data.reason || data.error}`);
        for (const item of data.results || []) {
          console.log(`- ${item.taskId}: ${item.ok ? "完成" : item.busy ? "运行中" : "跳过"}${item.reason ? `（${item.reason}）` : ""}`);
        }
        if (!data.ok && !data.results?.some((item) => item.ok)) process.exitCode = 1;
      });
    '
}

ai_task_menu() {
  show_ai_tasks
  printf '\n任务编号或 ID（直接回车返回）：'
  read -r task_id || true
  [ -n "${task_id:-}" ] || return
  case "$task_id" in
    1) task_id="chat-summary" ;;
    2) task_id="scope-summary" ;;
    3) task_id="style-review" ;;
    4) task_id="global-persona" ;;
    5) task_id="knowledge-review" ;;
    6) task_id="avatar-features" ;;
    7) task_id="all" ;;
  esac
  local scope_id="" force_arg=""
  if [[ "$task_id" == "avatar-features" ]]; then
    printf '范围（群号或 private:QQ号，直接回车=全部人物）：'
    read -r scope_id || true
  elif [[ "$task_id" != "global-persona" && "$task_id" != "knowledge-review" ]]; then
    printf '范围（群号或 private:QQ号）：'
    read -r scope_id || true
  fi
  if ask_yes_no "是否强制执行（跳过到期/冷却/常规样本门槛）？" "N"; then
    force_arg="--force"
  fi
  run_ai_task "$task_id" "$scope_id" "$force_arg"
  pause
}

# Avatar memory: status, manual refresh, and manual description through the
# avatar-features AI task. A bare number is a group id, like ai-run scopes;
# individual people are named with --qq.
avatar_command() {
  command -v curl >/dev/null 2>&1 || die "缺少 curl，无法连接 Hub。"
  need_node
  local action="${1:-status}" scope_id="" user_ids="" force="false" all="false" background="false" arg payload
  shift $(( $# > 0 ? 1 : 0 ))
  while [ "$#" -gt 0 ]; do
    arg="$1"
    case "$arg" in
      --qq) [ "$#" -ge 2 ] || die "--qq 需要 QQ 号。"; shift; user_ids="${user_ids:+$user_ids,}$1" ;;
      --qq=*) user_ids="${user_ids:+$user_ids,}${arg#--qq=}" ;;
      --force|-f|强制) force="true" ;;
      --all|--full|全部) all="true" ;;
      --background|后台) background="true" ;;
      --*) die "未知头像参数：$arg" ;;
      *) [ -z "$scope_id" ] || die "只能指定一个范围（群号或 private:QQ号）；个人请用 --qq。"; scope_id="$arg" ;;
    esac
    shift
  done
  case "$action" in
    status|状态)
      curl -fsS --max-time 5 "${HUB_URL%/}/api/qq/avatars" | node -e '
        let raw = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk) => raw += chunk);
        process.stdin.on("end", () => {
          const data = JSON.parse(raw);
          console.log("QQ 头像记忆");
          console.log("===========");
          console.log(`人物：${data.people}，已获取头像：${data.fetched}`);
          console.log(`已描述：${data.described}，已换头像待更新：${data.stale}，待描述：${data.pending}，已暂停：${data.parked}`);
          console.log(`下载失败中：${data.failing}${Object.keys(data.errors || {}).length ? `（${Object.entries(data.errors).map(([code, count]) => `${code}×${count}`).join("、")}）` : ""}`);
          console.log(`刷新队列：${data.refreshPending}，描述任务：${data.describing ? "运行中" : "空闲"}，安全下载模式：${data.safeFetchMode}`);
          console.log(`最近描述：${data.lastDescribedAt || "无"}`);
          console.log("刷新：ncc avatars refresh [群号|private:QQ号] [--qq QQ号,...] [--force]");
          console.log("描述：ncc avatars describe [群号|private:QQ号] [--qq QQ号,...] [--all] [--force] [--background]");
        });
      '
      ;;
    refresh|刷新)
      payload="$(SCOPE_ID="$scope_id" USER_IDS="$user_ids" FORCE="$force" node -e '
        const body = { action: "refresh", force: process.env.FORCE === "true" };
        if (process.env.SCOPE_ID) body.scopeId = process.env.SCOPE_ID;
        if (process.env.USER_IDS) body.userIds = process.env.USER_IDS;
        process.stdout.write(JSON.stringify(body));
      ')"
      curl -sS --max-time 30 -X POST "${HUB_URL%/}/api/qq/avatars" -H 'content-type: application/json' -d "$payload" | node -e '
        let raw = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk) => raw += chunk);
        process.stdin.on("end", () => {
          const data = JSON.parse(raw);
          if (!data.ok) { console.log(`未执行：${data.error || "未知原因"}`); process.exitCode = 1; return; }
          console.log(`已选中 ${data.selected} 人，加入下载队列 ${data.queued} 人，未到复查时间跳过 ${data.skipped} 人${data.unknown ? `，未知 QQ ${data.unknown} 个` : ""}。`);
          console.log(`队列中待下载：${data.pending}。下载在后台进行，可用 ncc avatars 查看进度。`);
        });
      '
      ;;
    describe|描述)
      payload="$(SCOPE_ID="$scope_id" USER_IDS="$user_ids" FORCE="$force" ALL="$all" BACKGROUND="$background" node -e '
        const body = {
          taskId: "avatar-features",
          force: process.env.FORCE === "true",
          fullHistory: process.env.ALL === "true",
          background: process.env.BACKGROUND === "true"
        };
        if (process.env.SCOPE_ID) body.scopeId = process.env.SCOPE_ID;
        if (process.env.USER_IDS) body.userIds = process.env.USER_IDS;
        process.stdout.write(JSON.stringify(body));
      ')"
      curl -sS --max-time 3600 -X POST "${HUB_URL%/}/api/qq/ai-tasks" -H 'content-type: application/json' -d "$payload" | node -e '
        let raw = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk) => raw += chunk);
        process.stdin.on("end", () => {
          const data = JSON.parse(raw);
          if (data.accepted) { console.log(`头像描述已提交后台，任务编号：${data.jobId}`); return; }
          if (!data.ok) { console.log(`未执行：${data.reason || data.error || "没有满足条件的头像"}`); process.exitCode = 1; return; }
          console.log(`完成：${data.batchCount} 批，查看 ${data.attemptedCount} 个头像，记录 ${data.describedCount} 个特征${data.fetchedCount ? `，先下载 ${data.fetchedCount} 个头像` : ""}。`);
          if (data.remainingCount) console.log(`还有 ${data.remainingCount} 个待处理，可再次运行或加 --all。`);
          if (data.reason) console.log(`提示：${data.reason}`);
        });
      '
      ;;
    *) die "用法：ncc avatars [status|refresh|describe] [群号|private:QQ号] [--qq QQ号,...] [--force] [--all] [--background]" ;;
  esac
}

avatar_menu() {
  avatar_command status || true
  printf '\n1) 刷新头像  2) 描述头像特征  直接回车返回：'
  local choice scope_id="" user_ids="" args=()
  read -r choice || true
  case "${choice:-}" in
    1|2) ;;
    *) return ;;
  esac
  printf '范围（群号或 private:QQ号，直接回车=全部人物）：'
  read -r scope_id || true
  printf '指定 QQ 号（多个用逗号分隔，直接回车跳过）：'
  read -r user_ids || true
  [ -n "${scope_id:-}" ] && args+=("$scope_id")
  [ -n "${user_ids:-}" ] && args+=(--qq "$user_ids")
  if [ "$choice" = "1" ]; then
    ask_yes_no "是否忽略 3 天复查间隔，全部重新下载？" "N" && args+=(--force)
    avatar_command refresh ${args[@]+"${args[@]}"} || true
  else
    ask_yes_no "是否连续处理多批（最多 20 批）？" "N" && args+=(--all)
    ask_yes_no "是否强制（重试已暂停头像；指定 QQ 时重新描述）？" "N" && args+=(--force)
    avatar_command describe ${args[@]+"${args[@]}"} || true
  fi
  pause
}

branding_menu() {
  local should_pause="${1:-1}"
  ensure_settings
  printf '\n助手显示名 [assistant]: '
  read -r assistant_name || true
  assistant_name="${assistant_name:-assistant}"
  printf '主人称呼 [owner]: '
  read -r owner_label || true
  owner_label="${owner_label:-owner}"
  printf '触发 @ 别名，多个用空格或逗号分隔 [@assistant]: '
  read -r mentions || true
  mentions="${mentions:-@assistant}"
  local mentions_json
  mentions_json="$(csv_to_json_array_js "$mentions")"
  ASSISTANT_NAME="$assistant_name" OWNER_LABEL="$owner_label" MENTIONS_JSON="$mentions_json" node - "$SETTINGS_FILE" <<'NODE'
const fs = require("fs");
const file = process.argv[2];
const data = JSON.parse(fs.readFileSync(file, "utf8"));
data.branding = data.branding || {};
data.branding.assistantName = process.env.ASSISTANT_NAME || "assistant";
data.branding.ownerLabel = process.env.OWNER_LABEL || "owner";
data.branding.assistantMentions = JSON.parse(process.env.MENTIONS_JSON || '["@assistant"]');
data.updatedAt = new Date().toISOString();
fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
NODE
  log "助手名称设置已保存。"
  if [ "$should_pause" = "1" ]; then pause; fi
}

start_hub() {
  ensure_settings
  choose_engine
  search_config
  # Media component releases the running Hub could not install (busy, low
  # memory, outside the update window) are applied before it starts.
  bash "$PROJECT_DIR/scripts/media/install-media-tools.sh" apply-pending || true
  "$PROJECT_DIR/modules/install-launchd-plist.command"
  if [[ "$(uname -s)" == "Darwin" ]] && command -v launchctl >/dev/null 2>&1; then
    "$PROJECT_DIR/modules/start-all.command"
  else
    log "当前系统没有 launchctl，将用 npm start 前台启动。"
    log "按 Ctrl+C 停止。"
    cd "$PROJECT_DIR"
    set -a
    [ -f "$LOCAL_ENV_FILE" ] && source "$LOCAL_ENV_FILE"
    set +a
    npm start
  fi
}

open_hub_api() {
  local url="$HUB_URL/api/state"
  if command -v open >/dev/null 2>&1; then
    open "$url"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url"
  else
    log "Hub API 状态地址：$url"
  fi
}

print_logs() {
  if [ ! -f "$LOG_FILE" ]; then
    log "暂无日志文件：$LOG_FILE"
    return 0
  fi
  node "$PROJECT_DIR/scripts/ncc-log-viewer.mjs" "$LOG_FILE" "$@"
}

first_run_wizard() {
  clear 2>/dev/null || true
  cat <<'WELCOME'
Codex QQ Bot 首次部署（ncc）

这是当前安装第一次运行 ncc。接下来会：
1) 识别系统、发行版、架构、真实/虚拟 root、WSL/容器/Termux，并选择专用安装方案
2) 从未完成阶段继续补齐 Node.js 20+、Codex CLI、npm 依赖和项目验证
3) 仅在受支持的原生 Linux 自动安装 NapCat；Termux/PRoot/WSL/容器复用外部 OneBot
4) 填写 OneBot、主人 QQ、群白名单、助手名称和联网配置

已有的 data/settings.json、config/local.env 和全局 ncc 不会被整份覆盖。
WELCOME
  if ! ask_yes_no "现在开始首次部署吗？" "Y"; then
    log "已取消。下次运行 ncc 会继续询问。"
    return 1
  fi

  mark_setup_state "0"
  if [ "${NCC_ENVIRONMENT_PREPARED:-0}" = "1" ] || environment_is_prepared; then
    log "npm 安装阶段已完成环境、项目依赖和 verify，直接继续配置向导。"
  else
    [ -f "$DEPLOY_SCRIPT" ] || die "找不到首次部署脚本：$DEPLOY_SCRIPT"
    bash "$DEPLOY_SCRIPT" --prepare-only
  fi

  ensure_settings
  if command -v codex >/dev/null 2>&1 && ask_yes_no "现在进行 Codex 登录和鉴权测试吗？" "Y"; then
    codex_menu "0"
  fi
  if command -v claude >/dev/null 2>&1 && ask_yes_no "要改用 Claude Code 驱动 Bot 吗？" "N"; then
    set_engine claude
    claude_menu "0"
  fi

  qq_menu "0"
  branding_menu "0"
  search_config
  mark_setup_state "1"

  cat <<EOF

首次部署已完成。

配置文件：$SETTINGS_FILE
本地环境：$LOCAL_ENV_FILE
以后运行 ncc 会直接进入日常功能菜单。
EOF
  if ask_yes_no "现在启动 Hub 吗？" "Y"; then
    start_hub
  fi
}

run_default_menu() {
  if setup_is_complete; then
    setup_wizard
  else
    first_run_wizard
  fi
}

setup_wizard() {
  ensure_settings
  while true; do
    clear 2>/dev/null || true
    cat <<'MENU'
Codex QQ Bot 控制中心（ncc）

1) Codex 登录 / 鉴权测试
2) QQ / OneBot 配置
3) 设置主人 QQ 号
4) 设置 QQ 群白名单
5) QQ 会话模式（自动/长期/临时）
6) 设置助手名称和 @ 别名
7) 初始化/刷新联网搜索配置
8) 启动 Hub
9) 状态检查
10) 打开 Hub API 状态
11) 查看日志
12) AI 手动任务中心
13) 切换 AI 引擎（Codex / Claude Code）
14) Claude Code 登录 / 鉴权测试
15) 头像识别（刷新 / 描述头像特征）
0) 退出
MENU
    printf '\n请选择：'
    read -r choice || true
    case "${choice:-}" in
      1) codex_menu ;;
      2) qq_menu ;;
      3) owner_menu ;;
      4) groups_menu ;;
      5) session_menu ;;
      6) branding_menu ;;
      7) search_config; pause ;;
      8) start_hub; pause ;;
      9) show_status; pause ;;
      10) open_hub_api; pause ;;
      11) print_logs; pause ;;
      12) ai_task_menu ;;
      13) engine_menu ;;
      14) claude_menu ;;
      15) avatar_menu ;;
      0|q|quit|exit) break ;;
      *) log "未知选项。"; pause ;;
    esac
  done
}

case "${1:-menu}" in
  setup|menu) run_default_menu ;;
  first-run|deploy) first_run_wizard ;;
  status|doctor) show_status ;;
  codex-login|codex) codex_menu ;;
  claude-login|claude) claude_menu ;;
  engine)
    if [ -n "${2:-}" ]; then
      set_engine "$2"
    else
      printf '%s\n' "$(current_engine)"
    fi
    ;;
  qq) qq_menu ;;
  owner) owner_menu ;;
  groups) groups_menu ;;
  session) show_session_modes ;;
  session-mode) set_session_mode "${2:-}" "${3:-}" ;;
  ai-tasks|ai-task) show_ai_tasks ;;
  ai-run) shift; run_ai_task "$@" ;;
  avatars|avatar) shift; avatar_command "$@" ;;
  media) shift; bash "$PROJECT_DIR/scripts/media/install-media-tools.sh" "${1:-status}" ;;
  branding) branding_menu ;;
  search-config) search_config ;;
  start) start_hub ;;
  resources) need_node; node "$PROJECT_DIR/scripts/resource-profile.mjs" "${@:2}" ;;
  open) open_hub_api ;;
  logs) shift; print_logs "$@" ;;
  help|-h|--help)
    cat <<EOF
用法：ncc [menu|first-run|status|codex-login|claude-login|engine [codex|claude]|qq|owner|groups|session|session-mode MODE [SCOPE]|ai-tasks|ai-run TASK [SCOPE] [--force] [--full] [--background]|avatars [status|refresh|describe]|media [status|install|check|update|update-all|uninstall]|branding|search-config|start|open|logs]
首次直接运行 ncc：自动检测环境、安装依赖、验证并填写配置；完成后再运行为常规功能菜单。
资源检测：ncc resources [--json] 预览本机 CPU、内存和启动预算；每次启动自动重新检测。
头像识别：ncc avatars [status] | refresh [群号|private:QQ号] [--qq QQ号,...] [--force] | describe [群号|private:QQ号] [--qq QQ号,...] [--all] [--force] [--background]
媒体组件：ncc media [status|install|check|update|update-all|uninstall] 安装看视频（dsh-video-storyboard）、听语音（SenseVoice）、音乐解析（Meting）、节奏/调性分析（essentia.js）和 yt-dlp；check 查新版本，update 安装兼容新版本（自检失败自动回滚），update-all 含大版本；可用内存不足时会拒绝安装。
安装中断后重新运行同一个 ncc，会验证并复用已完成的源码、环境、npm 依赖阶段。
日志：ncc logs [--tail N] [-f] [--level LEVELS|--errors] [--category NAMES] [--trace ID] [--group ID] [--sender ID] [--search TEXT] [--since 30m|ISO] [--until ISO] [--slow [MS]] [--summary] [--json] [--all] [--verbose|--compact] [--plain|--color]
项目目录：$PROJECT_DIR
EOF
    ;;
  *)
    cat <<EOF
用法：ncc [menu|first-run|status|codex-login|claude-login|engine [codex|claude]|qq|owner|groups|session|session-mode MODE [SCOPE]|ai-tasks|ai-run TASK [SCOPE] [--force] [--full] [--background]|avatars [status|refresh|describe]|media [status|install|check|update|update-all|uninstall]|branding|search-config|start|open|logs]
日志：ncc logs [--tail N] [-f] [--level LEVELS|--errors] [--category NAMES] [--trace ID] [--group ID] [--sender ID] [--search TEXT] [--since 30m|ISO] [--until ISO] [--slow [MS]] [--summary] [--json] [--all] [--verbose|--compact] [--plain|--color]
项目目录：$PROJECT_DIR
EOF
    ;;
esac
