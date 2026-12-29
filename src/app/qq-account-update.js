import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readQqBotDrawingFile } from "../qq-bot-drawings.js";
import { accountReviewOptions, normalizeAccountPolicy } from "../qq-account-policy.js";

export const avatarMaxBytes = 6 * 1024 * 1024;

export async function verifiedDrawingUri(entry, directory) {
  if (!entry || !/^[a-f0-9]{16}\.(png|jpg|webp)$/.test(entry.file)) return null;
  const { data, mimeType } = await readQqBotDrawingFile(entry, { directory, maxBytes: avatarMaxBytes });
  const hash = createHash("sha256").update(data).digest("hex");
  if (mimeType === "image/gif" || !entry.file.startsWith(hash.slice(0, 16)) || entry.id !== "d-" + hash.slice(0, 8)) return null;
  return pathToFileURL(join(directory, entry.file)).href;
}

// Only a scheduled review can submit a proposal from its local shortlist.
export async function applyQqAccountUpdate(proposal, deps) {
  const { offered, getPersonality, getDrawings, getLogin, directory, now = Date.now() } = deps;
  const { field, choice } = proposal || {};
  const selected = (item) => item.field === field && item.choice === choice;
  if (!offered.some(selected)) return "skipped";
  const userId = getPersonality().accountPolicy.userId;
  const allowed = () => getPersonality().accountPolicy.userId === userId
    && accountReviewOptions(getPersonality(), getDrawings(), getLogin(), now).some(selected);
  if (!allowed()) return "skipped";
  const drawing = () => getDrawings().find((row) => row.id === choice && row.source === "routine" && !row.scopeId);
  const avatar = field === "avatar" ? await verifiedDrawingUri(drawing(), directory) : null;
  if (field === "avatar" && !avatar) return "invalid-drawing";
  return submitAccountUpdate({
    field, choice, avatar, source: "review", allowed,
    stillAllowed: (policy) => policy.enabled && (field === "avatar" ? Boolean(drawing())
      : policy[field === "nickname" ? "nicknames" : "signatures"].includes(choice))
  }, deps);
}

// One Hub serves one login. Serialize writes across chat turns and reviews so
// two fields requested together cannot displace each other's reservation.
let pending = Promise.resolve();
export function submitAccountUpdate(update, deps) {
  const task = pending.then(() => commitUpdate(update, deps));
  pending = task.catch(() => undefined);
  return task;
}

async function commitUpdate({ field, choice, avatar, source, allowed, stillAllowed, onReserve }, {
  getPersonality, getLogin, savePolicy, callQqPlatform, now = Date.now()
}) {
  if (!allowed()) return "skipped";
  const userId = getPersonality().accountPolicy.userId;
  const live = await callQqPlatform("getLoginInfo", {}, { timeoutMs: 4000 });
  if (!live.ok || String(live.body?.data?.user_id) !== userId || !allowed() || getPersonality().accountPolicy.userId !== userId) return "skipped";
  if (field === "nickname" && live.body.data.nickname === choice) return "unchanged";
  const at = new Date(now).toISOString();
  const entry = { field, choice, at, status: "pending", source };
  const policy = getPersonality().accountPolicy;
  // The reservation must reach disk before contacting QQ, including when
  // the process dies or the write times out without an acknowledgement.
  await savePolicy(normalizeAccountPolicy({ ...policy, history: [...policy.history, entry] }));
  onReserve?.();
  const { accountPolicy: current, profile } = getPersonality();
  const reserved = (row) => row?.at === at && row.field === field && row.choice === choice && row.status === "pending";
  const login = getLogin();
  let status = "cancelled";
  if (current.userId === userId && login?.ok && String(login.selfId) === userId
      && profile.enabled && profile.selfEdit.enabled && !profile.selfEdit.locked.includes(field)
      && reserved(current.history.at(-1)) && stillAllowed(current)) {
    try {
      const result = field === "avatar"
        ? await callQqPlatform("setAccountAvatar", { file: avatar }, { timeoutMs: 20_000 })
        : await callQqPlatform("setAccountProfile", field === "nickname" ? { nickname: choice } : { personal_note: choice }, { timeoutMs: 20_000 });
      status = result.ok && result.body?.status === "ok" && result.body?.retcode === 0
        ? "accepted" : result.body?.status === "failed" || result.unsupported ? "rejected" : "unknown";
    } catch {
      status = "unknown";
    }
  }
  const latest = getPersonality().accountPolicy;
  await savePolicy({ ...latest, history: latest.history.map((item) => reserved(item) ? { ...item, status } : item) });
  return status;
}
