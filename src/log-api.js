import { readLogEntries, summarizeLogEntries } from "./logger.js";
import {
  formatLogError,
  formatLogHighlightValue,
  formatLogMessage,
  getLogDetailLabel,
  localizeLogDetails,
  selectLogHighlightKeys
} from "./log-presentation.js";
import { canonicalLogCategory, resolveLogEngine } from "./infrastructure/agent/agent-engines.js";

export async function buildLogsResponse(logFilePath, searchParams) {
  const limit = Number(searchParams.get("limit") || 100);
  const level = searchParams.get("level") || "";
  const category = searchParams.get("category") || "";
  const engine = searchParams.get("engine") || "";
  const traceId = searchParams.get("traceId") || searchParams.get("trace") || "";
  const query = searchParams.get("q") || searchParams.get("query") || "";
  const groupId = searchParams.get("groupId") || searchParams.get("group") || "";
  const senderId = searchParams.get("senderId") || searchParams.get("sender") || "";
  const scopeId = searchParams.get("scopeId") || searchParams.get("scope") || "";
  const operation = searchParams.get("operation") || searchParams.get("op") || "";
  const since = searchParams.get("since") || "";
  const until = searchParams.get("until") || "";
  const minDurationMs = Math.max(0, Number(searchParams.get("minDurationMs") || searchParams.get("slow") || 0) || 0);
  const verboseValue = String(searchParams.get("verbose") ?? "1").toLowerCase();
  const verbose = !["0", "false", "no", "off"].includes(verboseValue);
  const normalizedLimit = Math.max(1, Math.min(1000, Number(limit) || 100));
  const hasAdvancedFilter = Boolean(engine || traceId || query || groupId || senderId || scopeId || operation || since || until || minDurationMs);
  // Visibility is part of the match so hidden debug lines never use up the
  // window that the visible entries are taken from.
  const entries = await readLogEntries(logFilePath, {
    limit: 1000,
    level,
    category,
    engine,
    traceId,
    query,
    groupId,
    senderId,
    scopeId,
    operation,
    since,
    until,
    minDurationMs,
    match: (entry) => isVisibleByDefault(entry, { verbose, level, category, hasAdvancedFilter })
  });
  const visibleEntries = entries
    .slice(-normalizedLimit)
    .map((entry) => presentEntry(verbose ? entry : compactEntry(entry)));
  return {
    limit: normalizedLimit,
    level: level || null,
    category: category || null,
    filters: {
      engine: engine || null,
      traceId: traceId || null,
      query: query || null,
      groupId: groupId || null,
      senderId: senderId || null,
      scopeId: scopeId || null,
      operation: operation || null,
      since: since || null,
      until: until || null,
      minDurationMs: minDurationMs || null
    },
    verbose,
    matched: entries.length,
    summary: summarizeLogEntries(entries),
    entries: visibleEntries
  };
}

function isVisibleByDefault(entry, { verbose, level, category, hasAdvancedFilter = false }) {
  const entryLevel = String(entry.level || "info").toLowerCase();
  const hasExplicitFilter = Boolean(level || category || hasAdvancedFilter);
  if (!verbose && entryLevel === "debug" && !hasExplicitFilter) return false;
  if (!verbose && !hasExplicitFilter) {
    return ["success", "warn", "error"].includes(entryLevel)
      || ["Codex QQ Bot hub started", "QQ web lookup started"].includes(String(entry.message || ""));
  }
  return true;
}

function compactEntry(entry) {
  const details = {};
  const allowedKeys = new Set([
    "engine", "model", "reasoningEffort",
    "durationMs", "totalDurationMs", "rememberDurationMs", "decisionDurationMs", "generationDurationMs", "sendDurationMs", "memoryDurationMs", "timeoutMs",
    "deadlineRenewalCount", "workloadMessageCount",
    "resultCount", "status", "outcome", "code", "error", "reason", "decisionReason", "url", "diagnostic", "diagnosticOmittedLines",
    "groupId", "senderId", "messageId", "messageType", "proactive", "triggerMode", "taskType", "queuedCount", "bubbleCount", "replyChars", "sendStatus",
    "source", "action", "operation", "scopeType", "scopeId", "sourceScopeId", "targetScopeId", "targetType",
    "actorRole", "actorUserId", "toolNamespace", "toolName", "toolAction", "toolCallId", "toolRound", "errorCode",
    "entryId", "variantId", "title", "titles", "matchedTerms",
    "appliedCount", "rejectedCount", "removedCount", "entryCount", "scopeCount", "titleCount", "slangCount", "memeCount", "variantCount",
    "matchedTitleCount", "recordedHitCount", "contextExtendedCount", "hitCount", "totalHits", "recentHits", "retainedOccurrenceCount",
    "deleted", "modelDecision", "modelDurationMs", "modelTemperature", "modelOutput", "outputChars", "outputTruncated",
    "reviewPipeline", "reviewStage", "interestRecommendation", "interestComplexity", "interestEvidenceConcerns", "interestModelOutput",
    "mainModel", "mainModelDurationMs", "mainModelDecision", "mainModelOutput",
    "contentMode", "researchRounds", "researchToolCalls", "researchToolKinds", "researchQueries", "failedToolCalls",
    "proactiveKind", "interestGateRequired", "interestGateApproved", "interestGateProvider", "interestGateModel", "interestGateTask", "mainContentRequired",
    "topicStartShouldStart", "topicStartMode", "topicStartInterest", "topicStartReason", "topicStartJudgeProvider", "topicStartJudgeModel", "topicStartJudgeDurationMs",
    "privateStartShouldStart", "privateStartInterest", "privateStartReason", "privateStartJudgeProvider", "privateStartJudgeModel", "privateStartJudgeDurationMs", "spontaneityRoll"
  ]);
  for (const [key, value] of Object.entries(entry.details || {})) {
    if (!allowedKeys.has(key)) continue;
    details[key] = compactValue(value);
  }
  return {
    ts: entry.ts,
    level: entry.level,
    category: entry.category,
    message: entry.message,
    details,
    traceId: entry.traceId || null,
    spanId: entry.spanId || null
  };
}

function presentEntry(entry) {
  const error = entry.details?.error ?? entry.details?.modelError ?? entry.details?.diagnostic ?? null;
  // Legacy "codex" entries read as agent entries from the Codex engine.
  const category = canonicalLogCategory(entry.category) || "system";
  return {
    ...entry,
    category,
    engine: resolveLogEngine(entry),
    messageZh: formatLogMessage(entry.message, "zh"),
    errorZh: error == null ? null : formatLogError(error, "zh"),
    detailsZh: localizeLogDetails(entry.details || {}, "zh"),
    highlights: selectLogHighlightKeys(entry, { category })
      .filter((key) => !(key === "error" && error != null))
      .map((key) => ({
        key,
        label: getLogDetailLabel(key, "zh"),
        text: formatLogHighlightValue(entry.details[key], key, "zh"),
        textEn: formatLogHighlightValue(entry.details[key], key, "en")
      }))
  };
}

function compactValue(value, depth = 0) {
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return value.length > 240 ? `${value.slice(0, 239)}...` : value;
  if (depth >= 1) return "[details-omitted]";
  if (Array.isArray(value)) return value.slice(0, 5).map((item) => compactValue(item, depth + 1));
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).slice(0, 8).map(([key, item]) => [key, compactValue(item, depth + 1)])
    );
  }
  return String(value).slice(0, 240);
}
