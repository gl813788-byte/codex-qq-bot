// Automatic reviews only select local choices. Direct owner requests have
// a separate local opt-in. Both permissions are bound to one login.
export const accountFields = ["nickname", "signature", "avatar"];
const day = 86_400_000;
const cooldown = { nickname: 7 * day, signature: day, avatar: 7 * day };
const statuses = new Set(["pending", "accepted", "rejected", "unknown", "cancelled"]);

function choices(values, limit) {
  const allowed = (item) => typeof item === "string" && item.trim() && [...item].length <= limit
    && !/[\p{Cc}\p{Cf}@<>]|https?:|www\.|\[\[|\[CQ:|\d{5,}/iu.test(item);
  return [...new Set((Array.isArray(values) ? values : []).filter(allowed).map((s) => s.trim()))].slice(0, 20);
}

export function defaultAccountChoices(name) {
  return {
    nicknames: choices(["", "在摸鱼", "在画画", "有点困", "今天也好奇"].map((suffix) => name + suffix), 12),
    signatures: ["最近在琢磨一点小东西", "想把今天喜欢的颜色留住", "耳机里那段前奏又循环了", "今天的草稿明天再看", "偶尔发呆，偶尔有主意", "慢慢来，还有好多想试的", "有好看的图记得喊我"]
  };
}

export function validateAccountText(field, value) {
  if (field !== "nickname" && field !== "signature") return "";
  return choices([value], field === "nickname" ? 12 : 48)[0] || "";
}

export function normalizeAccountPolicy(value) {
  const id = String(value?.userId ?? "");
  const userId = /^[1-9]\d{4,12}$/.test(id) ? id : "";
  const history = (Array.isArray(value?.history) ? value.history : []).slice(-16)
    .filter((entry) => accountFields.includes(entry?.field) && statuses.has(entry.status) && Number.isFinite(Date.parse(entry.at)))
    .map(({ at, field, status, choice, source }) => ({
      at, field, status, choice: String(choice || "").slice(0, 96), source: source === "owner" ? "owner" : "review"
    }));
  return {
    enabled: Boolean(userId && value?.enabled === true), ownerEnabled: Boolean(userId && value?.ownerEnabled === true), userId,
    nicknames: choices(value?.nicknames, 12), signatures: choices(value?.signatures, 48), history
  };
}

export function configureAccountPolicy(previous, input, login) {
  const old = normalizeAccountPolicy(previous);
  if (typeof input?.enabled !== "boolean" || (input.ownerEnabled !== undefined && typeof input.ownerEnabled !== "boolean")) {
    throw new Error("请检查 QQ 资料更新开关");
  }
  const ownerEnabled = input.ownerEnabled ?? old.ownerEnabled;
  if (!input.enabled && !ownerEnabled) return { ...old, enabled: false, ownerEnabled: false };
  const id = String(login?.selfId || "");
  if (!login?.ok || !/^[1-9]\d{4,12}$/.test(id) || !login.nickname) throw new Error("QQ 登录不可用");
  if ((old.enabled || old.ownerEnabled) && old.userId !== id) throw new Error("登录账号已变化，请先关闭旧账号的两项资料更新权限");
  const same = old.userId === id;
  const options = same ? old : defaultAccountChoices(login.nickname);
  const next = normalizeAccountPolicy({
    enabled: input.enabled, ownerEnabled, userId: id, history: same ? old.history : [],
    nicknames: input.nicknames ?? options.nicknames, signatures: input.signatures ?? options.signatures
  });
  for (const key of ["nicknames", "signatures"]) {
    if (input[key] !== undefined && (!Array.isArray(input[key]) || input[key].length !== next[key].length)) {
      throw new Error("请检查重复、过长或含联系方式的候选项");
    }
  }
  return next;
}

export function accountReviewOptions(personality, drawings, login, now = Date.now()) {
  const { profile } = personality;
  const policy = normalizeAccountPolicy(personality.accountPolicy);
  if (!profile.enabled || !profile.selfEdit.enabled || !policy.enabled || !login?.ok || String(login.selfId) !== policy.userId) return [];
  const recent = policy.history.at(-1);
  if (recent && now - Date.parse(recent.at) < day) return [];
  const options = [];
  for (const field of accountFields) {
    if (profile.selfEdit.locked.includes(field)) continue;
    const last = policy.history.findLast((row) => row.field === field);
    if (last && now - Date.parse(last.at) < cooldown[field]) continue;
    const previous = policy.history.findLast((row) => row.field === field && row.status === "accepted");
    if (field === "avatar") {
      for (const item of (drawings || []).filter((item) => item.source === "routine" && !item.scopeId).slice(-8)) {
        if (/^d-[0-9a-f]{8}$/.test(item.id) && item.id !== previous?.choice) {
          options.push({ field, choice: item.id, title: item.title });
        }
      }
    } else {
      for (const choice of field === "nickname" ? policy.nicknames : policy.signatures) {
        if (choice !== previous?.choice && (field !== "nickname" || choice !== login.nickname)) options.push({ field, choice });
      }
    }
  }
  return options;
}
