import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readQqBotDrawingFile } from "../qq-bot-drawings.js";
import { accountReviewOptions, normalizeAccountPolicy } from "../qq-account-policy.js";

function requestFor(field, choice, avatar) {
  if (field === "avatar") return ["setAccountAvatar", { file: avatar }];
  return ["setAccountProfile", field === "nickname" ? { nickname: choice } : { personal_note: choice }];
}

async function drawingUri(drawings, choice, directory) {
  const entry = drawings.find((row) => row.id === choice && row.source === "routine" && !row.scopeId);
  if (!entry || !/^[a-f0-9]{16}\.(png|jpg|webp)$/.test(entry.file)) return null;
  const { data } = await readQqBotDrawingFile(entry, { directory, maxBytes: 6 * 1024 * 1024 });
  const hash = createHash("sha256").update(data).digest("hex");
  if (!entry.file.startsWith(hash.slice(0, 16)) || choice !== "d-" + hash.slice(0, 8)) return null;
  return pathToFileURL(join(directory, entry.file)).href;
}

// Only the scheduled global review has this callback. The model never
// supplies a file, user id, arbitrary public text, rate or endpoint.
export async function applyQqAccountUpdate(proposal, {
  offered, getPersonality, getDrawings, getLogin, savePolicy, callQqPlatform, directory, now = Date.now()
}) {
  const { field, choice } = proposal || {};
  const selected = (item) => item.field === field && item.choice === choice;
  if (!offered.some(selected)) return "skipped";
  const allowed = () => accountReviewOptions(getPersonality(), getDrawings(), getLogin(), now).some(selected);
  if (!allowed()) return "skipped";
  const userId = getPersonality().accountPolicy.userId;
  const avatar = field === "avatar" ? await drawingUri(getDrawings(), choice, directory) : null;
  if (field === "avatar" && !avatar) return "invalid-drawing";
  const live = await callQqPlatform("getLoginInfo", {}, { timeoutMs: 4000 });
  if (!live.ok || String(live.body?.data?.user_id) !== userId || !allowed() || getPersonality().accountPolicy.userId !== userId) return "skipped";
  if (field === "nickname" && live.body.data.nickname === choice) return "unchanged";
  // Durably reserve the attempt before the network write, including
  // ambiguous timeouts. A concurrent review sees the same cooldown.
  const at = new Date(now).toISOString();
  const entry = { field, choice, at, status: "pending" };
  const policy = getPersonality().accountPolicy;
  await savePolicy(normalizeAccountPolicy({ ...policy, history: [...policy.history, entry] }));
  const { accountPolicy: current, profile } = getPersonality();
  const last = current.history.at(-1);
  let status = "cancelled";
  if (current.enabled && current.userId === userId && getLogin()?.ok && String(getLogin().selfId) === userId
      && profile.enabled && profile.selfEdit.enabled && !profile.selfEdit.locked.includes(field)
      && last?.at === at && last.status === "pending"
      && (field === "avatar" ? getDrawings().some((d) => d.id === choice && d.source === "routine" && !d.scopeId)
        : current[field === "nickname" ? "nicknames" : "signatures"].includes(choice))) {
    try {
      const [op, params] = requestFor(field, choice, avatar);
      const result = await callQqPlatform(op, params, { timeoutMs: 20_000 });
      status = result.ok && result.body?.status === "ok" && result.body?.retcode === 0
        ? "accepted" : result.body?.status === "failed" || result.unsupported ? "rejected" : "unknown";
    } catch {
      status = "unknown";
    }
  }
  const latest = getPersonality().accountPolicy;
  await savePolicy({ ...latest, history: latest.history.map((item) => item.at === at ? { ...item, status } : item) });
  return status;
}
