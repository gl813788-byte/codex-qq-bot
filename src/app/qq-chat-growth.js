import { applyQqPersonaSelfEdit, describeQqPersonaSelfEditState, isQqRelationshipTurn } from "../qq-bot-personality.js";
import { chatNote, formatQqOpinions, recordQqOpinion } from "../qq-opinions.js";
import { applyQqModelLanguageHabitChange, QQ_LANGUAGE_HABIT_KINDS } from "../qq-bot-language-habits.js";

export function formatQqGrowthContext(personality, { event, scopeId, text, habitsEnabled }) {
  if (!isQqRelationshipTurn(event)) return "";
  const editable = describeQqPersonaSelfEditState(personality);
  if (!editable) return "本轮关闭自主调整，growth 填 []。";
  const open = (group) => editable.unlockedGroups.includes(group);
  return [
    formatQqOpinions(personality.opinions, scopeId, text),
    "【本轮自主调整】结束时检查自己这轮有没有明确偏好，以及近几轮哪里想调整。growth 最多一条 opinion 和一条其他变化。每项都给简短 reason。只写变化，不重复上报已用工具改过的内容。",
    open("opinions") ? "opinion：key 沿用短话题名，value 是你表达过的主张，reason 是具体依据。改变旧看法要有新理由。" : null,
    habitsEnabled && open("habits") ? "adopt/drop：key 选 slang/symbol/kaomoji/phrase，value 是这里自然用过的短说法，喜欢就收、用腻就去掉，限本会话。" : null,
    editable.remainingToday && editable.traits ? "traits：key 选性格项，delta 在 ±5 内。连续几次没理由地附和、或变得爱抬杠，都值得调整主见 assertiveness。" + JSON.stringify(editable.traits) : null,
    editable.remainingToday && editable.speech ? "speech：根据真实互动微调说话习惯，delta 在 ±5 内。" + JSON.stringify(editable.speech) : null,
    editable.remainingToday && editable.social ? "social：根据多次互动调整待人方式，key 选项目，value 选对应代号。initiative 会影响主动接话频率；常有人接话可 active，反复冷场可 passive，想恢复基准用空串。" + JSON.stringify(editable.socialOptions) : null
  ].filter(Boolean).join("\n");
}

// Run once, after the final successful delivery. A structured suggestion
// cannot specify actor, scope, identity, external data or an owner override.
export function applyQqChatGrowth({ personality, habits, event, scopeId, delivered, habitsEnabled, at = new Date().toISOString() }) {
  const out = { personality, habits, effects: [] };
  const { profile } = personality;
  const input = event?.qqAgentInnerState?.growth;
  if (!delivered || !scopeId || !profile.enabled || !profile.selfEdit.enabled || !isQqRelationshipTurn(event)
    || !Array.isArray(input) || event.qqAgentInnerState.silent) return out;
  const open = (group) => !profile.selfEdit.locked.includes(group);
  let seenOpinion = false, seenChange = false;
  for (const step of input.slice(0, 2)) {
    const field = step?.field;
    const key = chatNote(step?.key, 32);
    const reason = chatNote(step?.reason, 60);
    if (!reason || !key) continue;
    if (field === "opinion") {
      if (seenOpinion || !open("opinions")) continue;
      seenOpinion = true;
      const opinions = recordQqOpinion(out.personality.opinions, step, scopeId, at);
      if (opinions) {
        out.personality = { ...out.personality, opinions };
        out.effects.push(field);
      }
      continue;
    }
    if (seenChange || event.qqSelfEdited) continue;
    seenChange = true;
    if (field === "adopt" || field === "drop") {
      if (!habitsEnabled || !open("habits") || !QQ_LANGUAGE_HABIT_KINDS.includes(key)) continue;
      const term = chatNote(step.value, 16);
      if (!term || term !== step.value) continue;
      if (field === "adopt" && !delivered.includes(term)) continue;
      if (field === "drop" && !habits.items.some((item) => item.term === term && item.scope === scopeId)) continue;
      const change = applyQqModelLanguageHabitChange(habits, { action: field, kind: key, term, scopeId, reason, usage: reason, at });
      if (change.ok) {
        out.habits = change.habits;
        out.effects.push(field);
      }
      continue;
    }
    if (!["traits", "speech", "social"].includes(field)) continue;
    const delta = Number.isInteger(step.delta) ? Math.max(-5, Math.min(5, step.delta)) : 0;
    if (field !== "social" && !delta) continue;
    if (field === "social" && typeof step.value !== "string") continue;
    const change = applyQqPersonaSelfEdit(out.personality, {
      field, key, delta, value: field === "social" ? step.value : "", source: "chat", at,
      // Free-text explanations from a private turn must stay in that scope.
      reason: "根据近期对话中的互动反馈微调"
    });
    if (change.applied) {
      out.personality = change.state;
      out.effects.push(field);
    }
  }
  return out;
}
