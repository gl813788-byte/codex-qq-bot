import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { accountFields, validateAccountText } from "../qq-account-policy.js";
import { readValidatedQqImageFile } from "../qq-memory-image-store.js";
import { avatarMaxBytes, submitAccountUpdate, verifiedDrawingUri } from "./qq-account-update.js";

const fieldNames = { nickname: "昵称", signature: "个性签名", avatar: "头像" };
const attempts = new WeakMap();

export function canRequestQqAccountUpdate(event) {
  return Boolean(event?.isOwner === true && event.ownerSourceTrusted === true && event.senderId && event.selfId
    && event.senderId !== event.selfId && ["group_at", "group_message", "private_message"].includes(event.type)
    && !event.qqColdProactive && !event.qqPrivateProactive && !event.proactiveDecision?.proactive
    && !event.qqSubagentReport && !event.qqBackgroundTurn && !event.qqCrossSessionScopeId
    && !event.queuedEvents?.some((item) => item.senderId !== event.senderId)
    && !event.qqReplyTargetCandidates?.some((item) => item.senderId !== event.senderId));
}

function blocked(field, { event, getLogin, getPersonality, isActive, supports }) {
  if (!canRequestQqAccountUpdate(event) || !isActive()) return "仅限已验证主人在当前对话中直接要求修改 Bot 的 QQ 资料。";
  const { accountPolicy: policy, profile } = getPersonality();
  if (!policy.ownerEnabled) return "本机未开放主人修改 QQ 资料。请在仪表盘「人格 → 人设 → QQ 公开资料」单独开启。";
  const login = getLogin();
  if (!login?.ok || String(login.selfId) !== policy.userId || String(event.selfId) !== policy.userId) return "QQ 未登录或与本机授权的账号不符。";
  if (!profile.enabled || !profile.selfEdit.enabled || profile.selfEdit.locked.includes(field)) return "人格或自主调整已关闭，或这项 QQ 资料已锁定。";
  if (!supports(field === "avatar" ? "setAccountAvatar" : "setAccountProfile")) return "当前 QQ 协议端不支持修改这项资料。";
  return "";
}

// Only an indexed drawing visible here, or a validated image from this
// request. Never send user-controlled paths, URLs or mutable workspace files.
async function resolveAvatar(value, { event, scopeId, getDrawings, directory, importGenerated, currentImages }) {
  if (/^d-[0-9a-f]{8}$/.test(value)) {
    const visible = () => getDrawings().find((row) => row.id === value && (
      (row.source === "routine" && !row.scopeId) || (row.source === "chat" && scopeId && row.scopeId === scopeId)
    ));
    const entry = visible();
    const avatar = await verifiedDrawingUri(entry, directory);
    return avatar && { avatar, choice: value, available: () => visible()?.file === entry.file };
  }
  const workspace = event.qqTaskWorkspace;
  if (!workspace?.root) return null;
  let path;
  const taskRoot = join(await realpath(dirname(workspace.root)), basename(workspace.root));
  const root = join(taskRoot, value === "current" ? "input" : "output");
  if (await realpath(value === "current" ? workspace.inputDir : workspace.outputDir) !== root) return null;
  if (value === "current") {
    const images = await currentImages();
    if (images.length !== 1) return null;
    path = images[0];
  } else if (value === "generated") {
    [path] = await importGenerated();
  } else if (value === basename(value) && !/[\\/:\0]/.test(value) && /\.(png|jpe?g|webp)$/i.test(value)) {
    path = join(root, value);
  }
  if (!path) return null;
  const { data, mimeType } = await readValidatedQqImageFile(path, root, avatarMaxBytes);
  if (mimeType === "image/gif") return null;
  const choice = "d-" + createHash("sha256").update(data).digest("hex").slice(0, 8);
  return { avatar: "base64://" + data.toString("base64"), choice };
}

export async function executeQqAccountTool(args, deps) {
  const field = args?.action;
  const fail = (error) => ({ ok: false, error });
  if (!accountFields.includes(field)) return fail("只能修改自己的 QQ 昵称、个性签名或头像。");
  const reason = blocked(field, deps);
  if (reason) return fail(reason);
  const { event, getPersonality } = deps;
  const used = attempts.get(event) || new Set();
  attempts.set(event, used);
  if (used.has(field)) return fail("本轮已提交过这一项，请核对 QQ 实际状态，不要重复提交。");
  const value = typeof args.value === "string" ? args.value.trim() : "";
  let choice = validateAccountText(field, value);
  let image;
  if (field === "avatar") {
    image = await resolveAvatar(value, deps).catch(() => null);
    if (!image) return fail("请选择本会话可见的画作编号、唯一的当前或引用图片 current、本轮新画的图 generated 或输出目录中的图片文件名。限 6 MiB 以内的 PNG、JPEG、WebP。");
    choice = image.choice;
  } else if (!choice) {
    return fail("昵称限 1–12 字，个性签名限 1–48 字，不得含联系方式、链接、控制字符或消息标记。");
  }
  const uncertain = () => getPersonality().accountPolicy.history.some((row) => row.field === field && row.choice === choice
    && ["pending", "unknown"].includes(row.status) && (deps.now ?? Date.now()) - Date.parse(row.at) < 86_400_000);
  const stillAllowed = () => !blocked(field, deps) && (!image?.available || image.available());
  const allowed = () => !used.has(field) && !uncertain() && stillAllowed();
  const status = await submitAccountUpdate({
    field, choice, avatar: image?.avatar, source: "owner", allowed, stillAllowed, onReserve: () => used.add(field)
  }, deps).catch(() => used.has(field) ? "unknown" : "skipped");
  const label = "QQ " + fieldNames[field];
  if (status === "accepted") return { ok: true, reply: label + "修改请求已被协议端接受，实际显示以 QQ 为准。" };
  if (status === "unchanged") return { ok: true, reply: "当前 QQ 昵称已经是这个名字，未重复提交。" };
  if (status === "rejected") return fail("QQ 协议端拒绝了" + label + "修改，请勿重复提交。");
  if (status === "unknown" || uncertain()) return fail(label + "修改结果不确定，请检查 QQ 实际显示，不要重试。");
  return fail(blocked(field, deps) || label + "未提交，请检查登录、权限、重复请求或本机保存状态。");
}
