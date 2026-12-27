import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { serializeFileOperation, writeJsonAtomically } from "./file-store.js";

// expired: QQ itself no longer knows the request (handled elsewhere, timed
// out, or a flag from another protocol side), so it leaves the pending list.
const requestStatuses = new Set(["pending", "approved", "rejected", "expired"]);
const REQUEST_VERBS = "同意|通过|接受|拒绝|驳回|approve|accept|agree|reject|deny|decline|refuse";
const APPROVE_VERB = /^(同意|通过|接受|approve|accept|agree)$/i;
const REQUEST_SELECTOR = "#?[a-f0-9]{10}|最新|latest";

// "/申请 …" decisions: the verb first (同意 #id 备注) or the request first
// (#id 拒绝 理由); English verbs are accepted because models use them.
export function parseQqRequestDecision(body) {
  const text = String(body || "").trim();
  const verbFirst = text.match(new RegExp(`^(${REQUEST_VERBS})(?:\\s+(\\S+))?(?:\\s+([\\s\\S]+))?$`, "i"));
  if (verbFirst) return { approve: APPROVE_VERB.test(verbFirst[1]), selector: verbFirst[2] || "最新", note: verbFirst[3] || "" };
  const selectorFirst = text.match(new RegExp(`^(${REQUEST_SELECTOR})\\s+(${REQUEST_VERBS})(?:\\s+([\\s\\S]+))?$`, "i"));
  if (selectorFirst) return { approve: APPROVE_VERB.test(selectorFirst[2]), selector: selectorFirst[1], note: selectorFirst[3] || "" };
  return null;
}

// A definite (not ambiguous, not timed out) answer that QQ has no such
// request any more. Anything else keeps the request pending.
export function isQqRequestGoneFailure(result) {
  if (!result || result.ok || result.ambiguous || result.timedOut) return false;
  const text = String(result.error || result.body?.message || result.body?.wording || "").trim();
  return text === "request_not_found"
    || /flag\s*(不存在|无效|not\s*(found|exists?))|(请求|申请)(不存在|已失效|已过期)/i.test(text);
}

export function normalizeOneBotRequest(payload, { now = () => new Date() } = {}) {
  if (!payload || payload.post_type !== "request") return null;
  const requestType = payload.request_type === "friend" || payload.request_type === "group"
    ? payload.request_type
    : "";
  const flag = boundedString(payload.flag, 512);
  if (!requestType || !flag) return null;
  const subType = requestType === "group"
    ? (payload.sub_type === "invite" ? "invite" : "add")
    : (payload.sub_type === "doubt" ? "doubt" : payload.sub_type === "add_back" ? "add_back" : "add");
  const key = `${requestType}:${subType}:${flag}`;
  const receivedAt = now().toISOString();
  const comment = String(payload.comment || "").trim().slice(0, 500);
  const verification = extractVerificationDetails(comment);
  return {
    id: createHash("sha256").update(key).digest("hex").slice(0, 10),
    key,
    requestType,
    subType,
    flag,
    userId: normalizeQqId(payload.user_id),
    groupId: normalizeQqId(payload.group_id),
    selfId: normalizeQqId(payload.self_id),
    comment,
    verificationQuestion: boundedString(payload.verification_question || verification.question, 300).trim(),
    verificationAnswer: boundedString(payload.verification_answer || verification.answer, 300).trim(),
    requesterNickname: boundedString(payload.requester_nickname || payload.nickname || payload.nick, 100).trim(),
    groupName: boundedString(payload.group_name, 100).trim(),
    source: boundedString(payload.source, 120).trim(),
    eventTime: Number.isFinite(Number(payload.time)) ? Number(payload.time) : null,
    receivedAt,
    updatedAt: receivedAt,
    handledAt: null,
    handledBy: "",
    status: "pending",
    autoHandled: false,
    lastError: ""
  };
}

export function createQqRequestStore({ filePath, maxEntries = 200 }) {
  if (!filePath) throw new TypeError("filePath is required");
  let entries = [];

  async function load() {
    try {
      const body = JSON.parse(await readFile(filePath, "utf8"));
      entries = normalizeStoredEntries(body?.entries).slice(0, maxEntries);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      entries = [];
    }
    return list({ status: "all", limit: maxEntries });
  }

  async function save() {
    return serializeFileOperation(filePath, () => writeJsonAtomically(filePath, {
      version: 2,
      updatedAt: new Date().toISOString(),
      entries
    }));
  }

  async function record(payload) {
    const normalized = normalizeOneBotRequest(payload);
    if (!normalized) return { entry: null, isNew: false };
    const index = entries.findIndex((entry) => entry.key === normalized.key);
    const previous = entries[index];
    // LLBot uses the peer UID as the flag for *every* request by that peer.
    // Give a later application its own id, keeping the old decision intact.
    const later = previous && normalized.requestType === "friend" && previous.status !== "pending"
      && normalized.eventTime > 0 && normalized.eventTime > (previous.eventTime || 0)
      && normalized.eventTime > Math.floor(Date.parse(previous.handledAt || previous.updatedAt) / 1000)
      && (!previous.userId || previous.userId === normalized.userId);
    if (later) {
      normalized.id = createHash("sha256").update(normalized.key + ":" + normalized.eventTime).digest("hex").slice(0, 10);
    } else if (previous) {
      if (normalized.requestType === "friend" && (previous.status !== "pending" ||
          (normalized.eventTime && normalized.eventTime < previous.eventTime))) {
        return { entry: { ...previous }, isNew: false };
      }
      entries[index] = {
        ...entries[index],
        userId: normalized.userId || entries[index].userId,
        groupId: normalized.groupId || entries[index].groupId,
        comment: normalized.comment || entries[index].comment,
        verificationQuestion: normalized.verificationQuestion || entries[index].verificationQuestion,
        verificationAnswer: normalized.verificationAnswer || entries[index].verificationAnswer,
        requesterNickname: normalized.requesterNickname || entries[index].requesterNickname,
        groupName: normalized.groupName || entries[index].groupName,
        source: normalized.source || entries[index].source,
        updatedAt: normalized.updatedAt
      };
      const entry = entries[index];
      if (normalized.requestType !== "friend") entries.unshift(entries.splice(index, 1)[0]);
      await save();
      return { entry: { ...entry }, isNew: false };
    }
    entries.unshift(normalized);
    entries = entries.slice(0, maxEntries);
    await save();
    return { entry: { ...normalized }, isNew: true };
  }

  function list({ status = "pending", limit = 20 } = {}) {
    const normalizedStatus = status === "all" ? "all" : status;
    const filtered = normalizedStatus === "all"
      ? entries
      : entries.filter((entry) => entry.status === normalizedStatus);
    return filtered.slice(0, Math.max(1, Math.min(maxEntries, Number(limit) || 20))).map((entry) => ({ ...entry }));
  }

  function find(selector = "latest", { pendingOnly = false } = {}) {
    const candidates = pendingOnly ? entries.filter((entry) => entry.status === "pending") : entries;
    const rawSelector = boundedString(selector || "latest", 512).trim().replace(/^#/, "");
    const value = rawSelector.toLowerCase();
    if (!value || /^(latest|newest|最新)$/.test(value)) return candidates[0] ? { ...candidates[0] } : null;
    const found = candidates.find((entry) => entry.id.toLowerCase() === value || entry.flag === rawSelector);
    return found ? { ...found } : null;
  }

  async function update(id, patch) {
    const index = entries.findIndex((entry) => entry.id === String(id));
    if (index < 0) return null;
    const nextStatus = patch?.status;
    entries[index] = normalizeStoredEntry({
      ...entries[index],
      status: requestStatuses.has(nextStatus) ? nextStatus : entries[index].status,
      handledAt: patch?.handledAt ?? entries[index].handledAt,
      handledBy: patch?.handledBy ?? entries[index].handledBy,
      autoHandled: patch?.autoHandled ?? entries[index].autoHandled,
      lastError: patch?.lastError ?? entries[index].lastError,
      updatedAt: new Date().toISOString()
    });
    entries.unshift(entries.splice(index, 1)[0]);
    await save();
    return { ...entries[0] };
  }

  return { load, record, list, find, update };
}

export function formatQqRequestEntry(entry, { brief = false } = {}) {
  if (!entry) return "未知申请";
  const kind = entry.requestType === "friend"
    ? entry.subType === "doubt" ? "可疑好友申请" : entry.subType === "add_back" ? "免验证加回" : "好友申请"
    : entry.subType === "invite" ? "群邀请" : "入群申请";
  const target = entry.requestType === "friend"
    ? `${entry.requesterNickname ? `${entry.requesterNickname} ` : ""}QQ ${entry.userId || "未知"}`
    : `${entry.requesterNickname ? `${entry.requesterNickname} ` : ""}${entry.userId ? `QQ ${entry.userId}` : "未知用户"}${entry.groupId ? ` / ${entry.groupName ? `${entry.groupName} ` : ""}群 ${entry.groupId}` : ""}`;
  const status = { pending: "待处理", approved: "已同意", rejected: "已拒绝", expired: "已失效" }[entry.status] || entry.status;
  if (brief) return `#${entry.id} ${kind}｜${status}`;
  const commentLabel = entry.requestType === "friend"
    ? entry.subType === "doubt" ? "可疑原因" : "验证信息"
    : entry.subType === "invite" ? "附言" : "回答/申请说明";
  const details = [
    entry.verificationQuestion ? `问题：${entry.verificationQuestion}` : "",
    entry.verificationAnswer && !entry.comment.includes(entry.verificationAnswer) ? `回答：${entry.verificationAnswer}` : "",
    entry.comment ? `${commentLabel}：${entry.comment}` : "",
    entry.source ? `来源：${entry.source}` : "",
    entry.lastError ? `上次失败：${entry.lastError}` : ""
  ].filter(Boolean);
  return `#${entry.id} ${kind}｜${target}｜${status}${details.length ? `｜${details.join("｜")}` : ""}`;
}

function normalizeStoredEntries(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((entry) => entry && typeof entry === "object" && entry.id && entry.flag)
    .map(normalizeStoredEntry)
    .filter(Boolean);
}

function normalizeStoredEntry(entry) {
  const requestType = entry?.requestType === "friend" || entry?.requestType === "group" ? entry.requestType : "";
  const subType = requestType === "group"
    ? entry?.subType === "invite" ? "invite" : "add"
    : entry?.subType === "doubt" ? "doubt" : entry?.subType === "add_back" ? "add_back" : "add";
  const flag = boundedString(entry?.flag, 512);
  if (!requestType || !flag) return null;
  return {
    id: boundedString(entry.id, 64) || createHash("sha256").update(`${requestType}:${subType}:${flag}`).digest("hex").slice(0, 10),
    key: boundedString(entry.key, 560) || `${requestType}:${subType}:${flag}`,
    requestType,
    subType,
    flag,
    userId: normalizeQqId(entry.userId),
    groupId: normalizeQqId(entry.groupId),
    selfId: normalizeQqId(entry.selfId),
    comment: boundedString(entry.comment, 500).trim(),
    verificationQuestion: boundedString(entry.verificationQuestion, 300).trim(),
    verificationAnswer: boundedString(entry.verificationAnswer, 300).trim(),
    requesterNickname: boundedString(entry.requesterNickname, 100).trim(),
    groupName: boundedString(entry.groupName, 100).trim(),
    source: boundedString(entry.source, 120).trim(),
    eventTime: Number.isFinite(Number(entry.eventTime)) ? Number(entry.eventTime) : null,
    receivedAt: boundedString(entry.receivedAt, 40) || new Date().toISOString(),
    updatedAt: boundedString(entry.updatedAt, 40) || new Date().toISOString(),
    handledAt: boundedString(entry.handledAt, 40) || null,
    handledBy: boundedString(entry.handledBy, 120),
    status: requestStatuses.has(entry.status) ? entry.status : "pending",
    autoHandled: Boolean(entry.autoHandled),
    lastError: boundedString(entry.lastError, 500)
  };
}

function extractVerificationDetails(comment) {
  const text = String(comment || "").trim();
  const question = text.match(/(?:问题|题目)\s*[:：]\s*([^\n|｜]+)/i)?.[1]?.trim() || "";
  const answer = text.match(/(?:答案|回答)\s*[:：]\s*([^\n|｜]+)/i)?.[1]?.trim() || "";
  return { question, answer };
}

function normalizeQqId(value) {
  const id = String(value ?? "").trim();
  return /^\d{4,20}$/.test(id) ? id : "";
}

function boundedString(value, maxLength) {
  return String(value ?? "").slice(0, maxLength);
}
