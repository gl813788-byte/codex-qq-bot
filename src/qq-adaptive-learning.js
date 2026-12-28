import {
  analyzeQqBotChatStyle,
  analyzeQqHumanChatStyle,
  getQqHumanVisibleText,
  isQqImageStyleMessage,
  isQqStickerStyleMessage
} from "./qq-human-behavior.js";
import {
  addQqLanguageFeatures,
  analyzeQqLanguageStyle,
  buildQqLanguageStyleProfile,
  extractQqLanguageFeatures,
  formatQqLanguageStyleProfile,
  normalizeQqLanguageCountRecord
} from "./qq-language-style.js";

const profileVersion = 7;
const bootstrapVersion = 1;
const interruptionBootstrapVersion = 1;
const interruptionWindowSeconds = 120;
const hourCount = 24;
const weekdayCount = 7;
const activeDayLimit = 45;
const recentGapLimit = 64;
const maxCounter = 1_000_000_000;
const styleReviewIntervalMs = 24 * 60 * 60 * 1000;
const coldProactiveCheckCooldownMs = 3 * 60 * 60 * 1000;
const privateProactiveBaseCheckCooldownMs = 30 * 60 * 1000;
const emojiPattern = /\p{Extended_Pictographic}/u;
const formatterCache = new Map();

export function recordQqAdaptiveHumanMessage(group, member, event = {}, {
  at,
  timeZone = "Asia/Shanghai"
} = {}) {
  if (!group || !member || !event?.senderId) return false;
  const observedAt = resolveObservedAt(event, at);
  const clock = getClockParts(observedAt, timeZone);
  const features = getHumanMessageFeatures(event);
  const groupLearning = ensureQqAdaptiveLearning(group);
  const memberLearning = ensureQqAdaptiveLearning(member);
  const interruption = getInterruptionFeatures(
    groupLearning,
    observedAt,
    String(event.senderId)
  );

  if (groupLearning.coldProactiveAwaitingHuman) {
    const coldAt = Date.parse(groupLearning.lastColdProactiveAt || "");
    if (!Number.isFinite(coldAt) || observedAt.getTime() > coldAt) {
      groupLearning.coldProactiveAwaitingHuman = false;
    }
  }
  clearUnansweredBotStreak(groupLearning, observedAt);
  clearUnansweredBotStreak(memberLearning, observedAt);
  notePostBotFollowUp(groupLearning, memberLearning, event.senderId, observedAt);
  applyHumanSample(groupLearning, features, clock, observedAt, String(event.senderId), true, interruption);
  applyHumanSample(memberLearning, features, clock, observedAt, String(event.senderId), false);
  return true;
}

export function recordQqAdaptiveHumanPoke(group, member, event = {}, {
  at
} = {}) {
  if (!group || !member || !event?.senderId) return false;
  const observedAt = resolveObservedAt(event, at);
  const senderId = normalizeId(event.senderId);
  const targetId = normalizeId(event?.poke?.targetId);
  const selfId = normalizeId(event.selfId);
  if (!senderId || senderId === selfId) return false;
  const groupLearning = ensureQqAdaptiveLearning(group);
  const memberLearning = ensureQqAdaptiveLearning(member);
  const toBot = Boolean(targetId && selfId && targetId === selfId);

  for (const learning of [groupLearning, memberLearning]) {
    increment(learning, "humanPokeCount");
    if (toBot) increment(learning, "humanPokeToBotCount");
    else if (targetId) increment(learning, "humanPokeToOtherCount");
    learning.firstPokeAt ||= observedAt.toISOString();
    learning.lastPokeAt = observedAt.toISOString();
  }
  return true;
}

export function backfillQqAdaptiveInterruptionLearning(group, entries = []) {
  if (!group) return false;
  const learning = ensureQqAdaptiveLearning(group);
  if (learning.interruptionBootstrapVersion >= interruptionBootstrapVersion) return false;
  const humans = (Array.isArray(entries) ? entries : [])
    .filter((entry) => !entry?.isAssistant && entry?.senderId !== "assistant" && normalizeId(entry?.senderId))
    .map((entry) => ({
      at: resolveObservedAt({}, entry?.at),
      senderId: normalizeId(entry?.senderId)
    }));
  let opportunityCount = 0;
  let interruptionCount = 0;
  let previous = null;
  for (const current of humans) {
    if (previous) {
      const gapSeconds = Math.round((current.at.getTime() - previous.at.getTime()) / 1000);
      if (gapSeconds >= 0 && gapSeconds <= interruptionWindowSeconds) {
        opportunityCount += 1;
        if (current.senderId !== previous.senderId) interruptionCount += 1;
      }
    }
    previous = current;
  }
  learning.interruptionOpportunityCount = boundedNumber(opportunityCount);
  learning.interruptionCount = boundedNumber(interruptionCount);
  learning.interruptionTrackingStartedAt = humans[0]?.at?.toISOString?.() || null;
  learning.interruptionBootstrapVersion = interruptionBootstrapVersion;
  return true;
}

export function recordQqAdaptiveBotReply(group, member, event = {}, reply = "", {
  at,
  bubbleCount,
  stickerCount = 0
} = {}) {
  if (!group || !String(reply || "").trim()) return false;
  const observedAt = resolveObservedAt({}, at);
  const groupLearning = ensureQqAdaptiveLearning(group);
  const memberLearning = member ? ensureQqAdaptiveLearning(member) : null;
  const visible = stripBotMarkers(reply);
  const chars = characterLength(visible.replace(/\|\|\|/g, ""));
  const sticker = Number(stickerCount || 0) > 0 || isQqStickerStyleMessage({ text: reply });
  const bubbles = Math.max(1, Number(bubbleCount || 0) || String(reply).split(/\n\s*\|\|\|\s*\n/).filter((item) => item.trim()).length);

  for (const learning of [groupLearning, memberLearning].filter(Boolean)) {
    increment(learning, "botReplyCount");
    if (sticker) increment(learning, "botStickerReplyCount");
    if (bubbles > 1) increment(learning, "botMultiBubbleReplyCount");
    learning.botReplyCharSum = boundedNumber(learning.botReplyCharSum + chars);
    learning.botTrackingStartedAt ||= observedAt.toISOString();
    learning.lastBotReplyAt = observedAt.toISOString();
    learning.unansweredBotStreak = boundedNumber(
      learning.unansweredBotStreak + Math.max(1, Math.min(6, bubbles))
    );
  }
  groupLearning.lastBotTargetId = normalizeId(event.senderId);
  groupLearning.awaitingBotFollowUp = true;
  return true;
}

export function maybeReviewQqAdaptiveLanguageStyle(group, entries = [], {
  now = Date.now(),
  force = false,
  reviewEveryMs = styleReviewIntervalMs
} = {}) {
  if (!group) return false;
  const learning = ensureQqAdaptiveLearning(group);
  const currentAt = resolveObservedAt({}, now);
  if (!learning.styleReviewWindowStartedAt) {
    learning.styleReviewWindowStartedAt = currentAt.toISOString();
    if (!force) return false;
  }
  const reviewedAt = Date.parse(learning.lastStyleReviewAt || learning.styleReviewWindowStartedAt || "");
  const newHumanSamples = Math.max(0, learning.sampleCount - learning.lastStyleReviewSampleCount);
  const newBotSamples = Math.max(0, learning.botReplyCount - learning.lastStyleReviewBotReplyCount);
  const newCombinedSamples = newHumanSamples + newBotSamples;
  const timeDue = newCombinedSamples > 0
    && Number.isFinite(reviewedAt)
    && currentAt.getTime() - reviewedAt >= Math.max(60_000, Number(reviewEveryMs || styleReviewIntervalMs));
  if (!force && !timeDue) return false;

  const human = analyzeQqHumanChatStyle(entries, { windowSize: 240 });
  const botStartedAt = Date.parse(learning.botTrackingStartedAt || "");
  const reviewEntries = (Array.isArray(entries) ? entries : []).filter((entry) => {
    if (!(entry?.isAssistant || entry?.senderId === "assistant")) return true;
    const entryAt = Date.parse(entry?.at || "");
    return Number.isFinite(botStartedAt) && Number.isFinite(entryAt) && entryAt >= botStartedAt;
  });
  const bot = analyzeQqBotChatStyle(reviewEntries, { windowSize: 240 });
  if (human.textSampleSize < 12 || bot.textSampleSize < 4) return false;

  const guidance = deriveStyleGuidance(human, bot);
  const differences = deriveStyleDifferences(human, bot);
  const statisticalLanguageProfile = analyzeQqLanguageStyle(entries, { windowSize: 240 });
  const languageCandidates = formatQqLanguageStyleProfile(statisticalLanguageProfile, { label: "本群" });
  const languageProfile = normalizeStyleLanguageProfile(learning.styleLanguageProfile);
  learning.styleGuidance = compactGuidance(guidance);
  learning.styleLanguageProfile = languageProfile;
  learning.styleReviewSummary = differences.slice(0, 3).join("；").slice(0, 420);
  learning.styleReviewDetail = [
    `样本：真人 ${human.textSampleSize} 条，Bot ${bot.textSampleSize} 条。`,
    "差异：",
    ...differences.map((item) => `- ${item}`),
    "语言统计候选（这里只记录出现频率，含义留给模型审定）：",
    languageCandidates || "- 当前没有达到样本门槛的标点或短语候选。",
    formatStyleLanguageReviewItems(languageProfile).length ? "模型上一轮审定的群级语言规律：" : null,
    ...formatStyleLanguageReviewItems(languageProfile).map((item) => `- ${item}`),
    "本轮覆盖后的优化规则：",
    ...learning.styleGuidance.map((item) => `- ${item}`)
  ].join("\n").slice(0, 2_400);
  learning.styleHumanSampleSize = human.textSampleSize;
  learning.styleBotSampleSize = bot.textSampleSize;
  learning.lastStyleReviewSampleCount = learning.sampleCount;
  learning.lastStyleReviewBotReplyCount = learning.botReplyCount;
  learning.lastStyleReviewAt = currentAt.toISOString();
  learning.styleReviewWindowStartedAt = currentAt.toISOString();
  return true;
}

export function applyQqAdaptiveModelStyleReview(group, review, {
  now = Date.now(),
  humanSamples = 0,
  botSamples = 0
} = {}) {
  if (!group || !review || typeof review !== "object") return false;
  const learning = ensureQqAdaptiveLearning(group);
  const summary = String(review.summary || "").replace(/\s+/g, " ").trim().slice(0, 420);
  const detail = String(review.detail || "").trim().slice(0, 2_400);
  const guidance = compactGuidance(review.guidance);
  const languageProfile = normalizeStyleLanguageProfile(review.languageProfile);
  if (!summary && !detail && guidance.length === 0 && !hasStyleLanguageProfile(languageProfile)) return false;
  learning.styleReviewSummary = summary || detail.replace(/\s+/g, " ").slice(0, 420);
  learning.styleReviewDetail = detail || summary;
  learning.styleGuidance = guidance;
  learning.styleLanguageProfile = languageProfile;
  learning.styleHumanSampleSize = Math.max(0, Number(humanSamples) || 0);
  learning.styleBotSampleSize = Math.max(0, Number(botSamples) || 0);
  learning.lastStyleReviewSampleCount = learning.sampleCount;
  learning.lastStyleReviewBotReplyCount = learning.botReplyCount;
  const currentAt = resolveObservedAt({}, now).toISOString();
  learning.lastStyleReviewAt = currentAt;
  learning.styleReviewWindowStartedAt = currentAt;
  return true;
}

export function getQqAdaptiveStyleReviewPlan(group, {
  now = Date.now(),
  reviewEveryMs = styleReviewIntervalMs
} = {}) {
  if (!group) return { due: false, initialized: false, reason: "missing-group" };
  const learning = ensureQqAdaptiveLearning(group);
  const currentAt = resolveObservedAt({}, now);
  if (!learning.styleReviewWindowStartedAt) {
    learning.styleReviewWindowStartedAt = currentAt.toISOString();
    return { due: false, initialized: true, reason: "clock-initialized" };
  }
  const reviewedAt = Date.parse(learning.lastStyleReviewAt || learning.styleReviewWindowStartedAt || "");
  const newHumanSamples = Math.max(0, learning.sampleCount - learning.lastStyleReviewSampleCount);
  const newBotSamples = Math.max(0, learning.botReplyCount - learning.lastStyleReviewBotReplyCount);
  const timeDue = newHumanSamples + newBotSamples > 0
    && Number.isFinite(reviewedAt)
    && currentAt.getTime() - reviewedAt >= Math.max(60_000, Number(reviewEveryMs || styleReviewIntervalMs));
  return {
    due: timeDue,
    initialized: false,
    reason: timeDue ? "wall-clock-due" : "not-due",
    newHumanSamples,
    newBotSamples,
    reviewedAt: Number.isFinite(reviewedAt) ? new Date(reviewedAt).toISOString() : null
  };
}

export function ensureQqAdaptiveLearning(container) {
  if (!container || typeof container !== "object") return createQqAdaptiveLearning();
  container.adaptive = normalizeQqAdaptiveLearning(container.adaptive);
  return container.adaptive;
}

export function getQqAdaptiveColdProactivePlan(signals = {}, {
  now = Date.now(),
  lastActivityAt,
  allowedStartHour = 9,
  allowedEndHour = 23
} = {}) {
  const group = signals?.group || {};
  const currentAt = resolveObservedAt({}, now);
  const currentHour = Number(signals.currentHour);
  const lastHumanAt = Date.parse(group.lastMessageAt || "");
  const lastBotAt = Date.parse(group.lastBotReplyAt || "");
  const latestActivityAt = Date.parse(lastActivityAt || "");
  const lastCheckAt = Date.parse(group.lastColdProactiveCheckAt || "");
  const lastJudgedHumanAt = Date.parse(group.lastColdProactiveJudgedHumanAt || group.lastColdProactiveCheckAt || "");
  const idleHoursByActivity = { high: 4, typical: 6, low: 10, unknown: 8 };
  const unansweredBotStreak = Math.max(
    boundedNumber(group.unansweredBotStreak),
    group.coldProactiveAwaitingHuman ? 1 : 0
  );
  const unansweredBackoff = Math.min(5, 1 + unansweredBotStreak * 0.75);
  const idleHoursRequired = round((idleHoursByActivity[group.activityLevel] || idleHoursByActivity.unknown) * unansweredBackoff);
  const idleMsRequired = idleHoursRequired * 60 * 60 * 1000;
  const socialHours = normalizeSocialHours(group.socialHours, { allowedStartHour, allowedEndHour });
  const checkCooldownMs = Math.min(
    72 * 60 * 60 * 1000,
    coldProactiveCheckCooldownMs * (2 ** Math.min(5, unansweredBotStreak))
  );
  const resolvedLastActivityAt = Number.isFinite(latestActivityAt)
    ? Math.max(lastHumanAt, latestActivityAt)
    : Math.max(lastHumanAt, Number.isFinite(lastBotAt) ? lastBotAt : lastHumanAt);
  const idleMs = Number.isFinite(resolvedLastActivityAt)
    ? Math.max(0, currentAt.getTime() - resolvedLastActivityAt)
    : null;
  const base = {
    idleHoursRequired,
    idleHours: idleMs == null ? null : round(idleMs / 3_600_000),
    lastHumanAt: Number.isFinite(lastHumanAt) ? new Date(lastHumanAt).toISOString() : null,
    lastActivityAt: Number.isFinite(resolvedLastActivityAt) ? new Date(resolvedLastActivityAt).toISOString() : null,
    thresholdReachedAt: Number.isFinite(resolvedLastActivityAt)
      ? new Date(resolvedLastActivityAt + idleMsRequired).toISOString()
      : null,
    lastCheckAt: Number.isFinite(lastCheckAt) ? new Date(lastCheckAt).toISOString() : null,
    lastProactiveAt: group.lastColdProactiveAt || null,
    awaitingHuman: Boolean(group.coldProactiveAwaitingHuman),
    unansweredBotStreak,
    interestMultiplier: round(Math.max(0.08, 1 / (1 + unansweredBotStreak * 0.85))),
    nextCheckAfterMs: checkCooldownMs,
    socialHours
  };

  if (Number(group.sampleSize || 0) < 20) {
    return { ...base, eligible: false, reason: "learning_sample_low", nextCheckAt: null };
  }
  if (!Number.isFinite(currentHour) || !socialHours.openHours.includes(currentHour)) {
    return { ...base, eligible: false, reason: "outside_social_hours", nextCheckAt: base.thresholdReachedAt };
  }
  if (!Number.isFinite(lastHumanAt)) {
    return { ...base, eligible: false, reason: "no_human_context", nextCheckAt: null };
  }
  if (Number.isFinite(lastCheckAt) && currentAt.getTime() - lastCheckAt < checkCooldownMs) {
    return {
      ...base,
      eligible: false,
      reason: "cold_check_cooldown",
      nextCheckAt: new Date(lastCheckAt + checkCooldownMs).toISOString()
    };
  }
  if (Number.isFinite(lastJudgedHumanAt) && lastHumanAt <= lastJudgedHumanAt) {
    return { ...base, eligible: false, reason: "no_new_human_messages", nextCheckAt: null };
  }
  if (idleMs == null || idleMs < idleMsRequired) {
    return { ...base, eligible: false, reason: "group_not_cold", nextCheckAt: base.thresholdReachedAt };
  }
  const botQuietMsRequired = Math.max(2 * 60 * 60 * 1000, Math.round(idleMsRequired * 0.5));
  if (Number.isFinite(lastBotAt) && currentAt.getTime() - lastBotAt < botQuietMsRequired) {
    return {
      ...base,
      eligible: false,
      reason: "bot_spoke_recently",
      nextCheckAt: new Date(lastBotAt + botQuietMsRequired).toISOString()
    };
  }
  return {
    ...base,
    eligible: true,
    reason: "cold_group_time_due",
    nextCheckAt: currentAt.toISOString()
  };
}

export function getQqAdaptivePrivateProactivePlan(signals = {}, {
  now = Date.now(),
  lastActivityAt
} = {}) {
  const contact = signals?.group || {};
  const currentAt = resolveObservedAt({}, now);
  const currentHour = Number(signals.currentHour);
  const lastHumanAt = Date.parse(contact.lastMessageAt || "");
  const lastBotAt = Date.parse(contact.lastBotReplyAt || "");
  const latestAt = Date.parse(lastActivityAt || "");
  const lastCheckAt = Date.parse(contact.lastPrivateProactiveCheckAt || "");
  const lastJudgedHumanAt = Date.parse(contact.lastPrivateProactiveJudgedHumanAt || contact.lastPrivateProactiveCheckAt || "");
  const lastProactiveAt = Date.parse(contact.lastPrivateProactiveAt || "");
  const resolvedLastActivityAt = Number.isFinite(latestAt)
    ? latestAt
    : Math.max(lastHumanAt, Number.isFinite(lastBotAt) ? lastBotAt : lastHumanAt);
  const idleMs = Number.isFinite(resolvedLastActivityAt)
    ? Math.max(0, currentAt.getTime() - resolvedLastActivityAt)
    : null;
  const gapSeconds = Number(contact.medianGapSeconds || 0);
  const dailyMessages = Number(contact.messagesPerActiveDay || 0);
  const frequency = gapSeconds > 0 && gapSeconds <= 20 * 60 || dailyMessages >= 20
    ? "high"
    : gapSeconds > 0 && gapSeconds <= 4 * 60 * 60 || dailyMessages >= 5 ? "typical" : "low";
  const shortDelayMinutes = { high: 3, typical: 8, low: 20 }[frequency];
  const shortWindowHours = { high: 1.5, typical: 3, low: 6 }[frequency];
  const longWindowHours = { high: 12, typical: 36, low: 72 }[frequency];
  const unansweredBotStreak = boundedNumber(contact.unansweredBotStreak);
  const backoff = 2 ** Math.min(6, unansweredBotStreak);
  const socialHours = normalizeSocialHours(contact.socialHours, { allowedStartHour: 9, allowedEndHour: 23 });
  const idleMinutes = idleMs == null ? null : idleMs / 60_000;
  const idleHours = idleMs == null ? null : idleMs / 3_600_000;
  const effectiveShortDelayMinutes = shortDelayMinutes * Math.min(16, backoff);
  let phase = "middle";
  let probability = 0.008;
  let checkCooldownMs = 6 * 60 * 60 * 1000;
  if (idleMinutes != null && idleMinutes <= shortWindowHours * 60) {
    phase = "short";
    const progress = clamp((idleMinutes - effectiveShortDelayMinutes) / Math.max(1, shortWindowHours * 60 - effectiveShortDelayMinutes), 0, 1);
    probability = 0.34 - progress * 0.24;
    checkCooldownMs = privateProactiveBaseCheckCooldownMs * (frequency === "high" ? 0.5 : frequency === "typical" ? 1 : 2);
  } else if (idleHours != null && idleHours >= longWindowHours * Math.min(8, Math.max(1, backoff / 2))) {
    phase = "long";
    const progress = clamp((idleHours - longWindowHours) / Math.max(1, longWindowHours * 3), 0, 1);
    probability = 0.08 + progress * 0.24;
    checkCooldownMs = (frequency === "high" ? 4 : frequency === "typical" ? 8 : 12) * 60 * 60 * 1000;
  }
  const unansweredMultiplier = phase === "long"
    ? Math.max(0.2, 1 / (1 + unansweredBotStreak * 0.9))
    : Math.max(0.03, 1 / (1 + unansweredBotStreak * 1.4));
  probability = round(clamp(probability * unansweredMultiplier * clamp(Number(contact.confidence || 0) + 0.35, 0.35, 1), 0.001, 0.45));
  checkCooldownMs = Math.min(7 * 24 * 60 * 60 * 1000, checkCooldownMs * Math.min(16, backoff));
  const base = {
    phase,
    frequency,
    probability,
    idleHours: idleHours == null ? null : round(idleHours),
    lastActivityAt: Number.isFinite(resolvedLastActivityAt) ? new Date(resolvedLastActivityAt).toISOString() : null,
    lastHumanAt: Number.isFinite(lastHumanAt) ? new Date(lastHumanAt).toISOString() : null,
    lastBotAt: Number.isFinite(lastBotAt) ? new Date(lastBotAt).toISOString() : null,
    lastCheckAt: Number.isFinite(lastCheckAt) ? new Date(lastCheckAt).toISOString() : null,
    lastProactiveAt: Number.isFinite(lastProactiveAt) ? new Date(lastProactiveAt).toISOString() : null,
    shortDelayMinutes: round(effectiveShortDelayMinutes),
    shortWindowHours,
    longWindowHours: round(longWindowHours * Math.min(8, Math.max(1, backoff / 2))),
    unansweredBotStreak,
    interestMultiplier: round(unansweredMultiplier),
    socialHours,
    nextCheckAfterMs: Math.round(checkCooldownMs)
  };
  if (Number(contact.sampleSize || 0) < 4) return { ...base, eligible: false, reason: "learning_sample_low", nextCheckAt: null };
  if (!Number.isFinite(lastHumanAt)) return { ...base, eligible: false, reason: "no_human_context", nextCheckAt: null };
  if (!Number.isFinite(currentHour) || !socialHours.openHours.includes(currentHour)) {
    return { ...base, eligible: false, reason: "outside_social_hours", nextCheckAt: null };
  }
  if (idleMinutes == null || idleMinutes < effectiveShortDelayMinutes) {
    return {
      ...base,
      eligible: false,
      reason: "private_too_soon",
      nextCheckAt: Number.isFinite(resolvedLastActivityAt)
        ? new Date(resolvedLastActivityAt + effectiveShortDelayMinutes * 60_000).toISOString()
        : null
    };
  }
  if (Number.isFinite(lastCheckAt) && currentAt.getTime() - lastCheckAt < checkCooldownMs) {
    return { ...base, eligible: false, reason: "private_check_cooldown", nextCheckAt: new Date(lastCheckAt + checkCooldownMs).toISOString() };
  }
  if (Number.isFinite(lastJudgedHumanAt) && lastHumanAt <= lastJudgedHumanAt) {
    return { ...base, eligible: false, reason: "no_new_human_messages", nextCheckAt: null };
  }
  return { ...base, eligible: true, reason: `private_${phase}_candidate`, nextCheckAt: currentAt.toISOString() };
}

export function markQqAdaptivePrivateProactiveCheck(container, {
  at = Date.now(),
  sent = false,
  lastHumanAt
} = {}) {
  if (!container) return false;
  const learning = ensureQqAdaptiveLearning(container);
  const observedAt = resolveObservedAt({}, at).toISOString();
  learning.lastPrivateProactiveCheckAt = observedAt;
  // Use the pre-judge snapshot so human activity during the request stays pending.
  learning.lastPrivateProactiveJudgedHumanAt = validIsoDate(lastHumanAt || learning.lastMessageAt);
  if (sent) learning.lastPrivateProactiveAt = observedAt;
  return true;
}

export function deriveQqLearnedSocialHours(hourCounts = [], sampleSize = 0, {
  fallbackStartHour = 9,
  fallbackEndHour = 23
} = {}) {
  const fallback = buildSocialHoursRange(fallbackStartHour, fallbackEndHour, "fallback");
  const counts = normalizeCounterArray(hourCounts, hourCount);
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (Number(sampleSize || total) < 20 || total <= 0) return fallback;

  const peakHour = counts.indexOf(Math.max(...counts));
  let best = null;
  for (let length = 6; length <= 18; length += 1) {
    let bestForLength = null;
    for (let start = 0; start < hourCount; start += 1) {
      const openHours = Array.from({ length }, (_, offset) => (start + offset) % hourCount);
      const covered = openHours.reduce((sum, hour) => sum + counts[hour], 0);
      const peakOffset = openHours.indexOf(peakHour);
      const centerPenalty = peakOffset < 0 ? 100 : Math.abs(peakOffset - (length - 1) / 2);
      const candidate = { start, length, openHours, covered, centerPenalty };
      if (!bestForLength
        || candidate.covered > bestForLength.covered
        || candidate.covered === bestForLength.covered && candidate.centerPenalty < bestForLength.centerPenalty) {
        bestForLength = candidate;
      }
    }
    if (bestForLength?.covered / total >= 0.85) {
      best = bestForLength;
      break;
    }
  }
  best ||= { start: fallback.startHour, length: fallback.openHours.length, openHours: fallback.openHours };
  const endHour = (best.start + best.length) % hourCount;
  return {
    source: "learned",
    startHour: best.start,
    endHour,
    wrapsMidnight: endHour <= best.start,
    openHours: best.openHours,
    label: formatSocialHoursLabel(best.start, endHour)
  };
}

export function markQqAdaptiveColdProactiveCheck(group, {
  at = Date.now(),
  sent = false,
  lastHumanAt
} = {}) {
  if (!group) return false;
  const learning = ensureQqAdaptiveLearning(group);
  const observedAt = resolveObservedAt({}, at).toISOString();
  learning.lastColdProactiveCheckAt = observedAt;
  learning.lastColdProactiveJudgedHumanAt = validIsoDate(lastHumanAt || learning.lastMessageAt);
  if (sent) {
    learning.lastColdProactiveAt = observedAt;
    learning.coldProactiveAwaitingHuman = true;
  }
  return true;
}

export function buildQqAdaptiveLearningSignals(group, member, {
  now = Date.now(),
  timeZone = "Asia/Shanghai"
} = {}) {
  const current = getClockParts(resolveObservedAt({}, now), timeZone);
  const groupLearning = normalizeQqAdaptiveLearning(group?.adaptive);
  const memberLearning = normalizeQqAdaptiveLearning(member?.adaptive);
  return {
    version: profileVersion,
    timeZone: current.timeZone,
    currentHour: current.hour,
    group: summarizeLearning(groupLearning, current.hour, { confidenceAt: 80 }),
    member: summarizeLearning(memberLearning, current.hour, { confidenceAt: 36 })
  };
}

export function personalizeQqHumanStyle(style = {}, signals = {}) {
  const output = { ...style, adaptiveLearning: signals };
  const member = signals?.member || {};
  const group = signals?.group || {};
  const privateChat = Boolean(style.privateChat);
  const weight = clamp(Number(member.confidence || 0) * 0.65, 0, 0.65);

  if (Number(member.textSampleSize || 0) >= 6 && weight > 0) {
    const average = Number(member.averageTextChars || 0);
    const casualTarget = clamp(Math.round(average * 1.8), privateChat ? 16 : 9, privateChat ? 64 : 36);
    const reactionTarget = clamp(Math.round(average * 1.25), 7, privateChat ? 32 : 20);
    const answerTarget = clamp(Math.round(Math.max(average * 5, casualTarget * 3)), privateChat ? 54 : 32, privateChat ? 190 : 108);
    output.casualMax = blendNumber(style.casualMax, casualTarget, weight);
    output.reactionMax = blendNumber(style.reactionMax, reactionTarget, weight * 0.8);
    output.answerMax = blendNumber(style.answerMax, answerTarget, weight * 0.45);
  }
  if (Number(member.sampleSize || 0) >= 8 && weight > 0) {
    output.stickerMessageRatio = blendRatio(style.stickerMessageRatio, member.stickerMessageRatio, weight);
    output.emojiMessageRatio = blendRatio(style.emojiMessageRatio, member.emojiMessageRatio, weight * 0.8);
    output.multiMessageRunRatio = blendRatio(style.multiMessageRunRatio, member.burstContinuationRatio, weight * 0.75);
  }
  if (Number(member.gapSampleSize || 0) >= 3) {
    output.sameSpeakerGapMedianSeconds = blendNumber(
      style.sameSpeakerGapMedianSeconds,
      member.medianGapSeconds,
      weight * 0.7
    );
  }
  if (group.activityLevel === "high" && Number(group.sampleSize || 0) >= 30) {
    output.casualMax = Math.max(8, Math.round(Number(output.casualMax || 24) * 0.9));
    output.reactionMax = Math.max(7, Math.round(Number(output.reactionMax || 16) * 0.9));
    output.multiMessageRunRatio = clamp(Number(output.multiMessageRunRatio || 0) * 0.92, 0, 1);
  }
  output.adaptivePersonalization = {
    applied: weight >= 0.08,
    memberWeight: round(weight),
    activityLevel: group.activityLevel || "unknown"
  };
  return output;
}

export function getQqAdaptiveProactiveIntervals(signals = {}, settings = {}) {
  const base = baselineIntervals(signals, settings);
  const factor = settings.initiative === "active" ? 0.8 : settings.initiative === "passive" ? 1.25 : 1;
  if (factor === 1) return base;
  // Zero minutes disables the timer. A personality change cannot enable it.
  return {
    ...base,
    judgeEveryMessages: clamp(Math.round(base.judgeEveryMessages * factor), 1, 1000),
    judgeEveryMinutes: base.judgeEveryMinutes ? clamp(Math.round(base.judgeEveryMinutes * factor), 1, 1440) : 0,
    reason: base.reason + "_" + settings.initiative
  };
}

function baselineIntervals(signals, { judgeEveryMessages = 20, judgeEveryMinutes = 5 }) {
  const group = signals?.group || {};
  const baseMessages = clamp(Math.round(Number(judgeEveryMessages || 20)), 1, 1000);
  const baseMinutes = clamp(Math.round(Number(judgeEveryMinutes || 0)), 0, 1440);
  if (Number(group.sampleSize || 0) < 20) {
    return { judgeEveryMessages: baseMessages, judgeEveryMinutes: baseMinutes, reason: "learning_sample_low" };
  }

  let messageFactor = group.activityLevel === "high" ? 1.18 : group.activityLevel === "low" ? 0.88 : 1;
  let minuteFactor = group.activityLevel === "high" ? 0.82 : group.activityLevel === "low" ? 1.2 : 1;
  const directRatio = Number(group.directBotInteractionRatio || 0);
  const followUpRatio = Number(group.botReplyFollowUpRatio || 0);
  if (directRatio >= 0.12) {
    messageFactor -= 0.08;
    minuteFactor -= 0.08;
  } else if (directRatio < 0.03) {
    messageFactor += 0.08;
    minuteFactor += 0.08;
  }
  if (Number(group.botReplyCount || 0) >= 8) {
    if (followUpRatio >= 0.35) messageFactor -= 0.05;
    if (followUpRatio < 0.12) messageFactor += 0.08;
  }
  return {
    judgeEveryMessages: clamp(Math.round(baseMessages * clamp(messageFactor, 0.75, 1.45)), Math.max(1, Math.round(baseMessages * 0.7)), Math.max(2, Math.round(baseMessages * 1.5))),
    judgeEveryMinutes: baseMinutes === 0
      ? 0
      : clamp(Math.round(baseMinutes * clamp(minuteFactor, 0.7, 1.5)), Math.max(1, Math.round(baseMinutes * 0.6)), Math.max(2, Math.round(baseMinutes * 1.6))),
    reason: `activity_${group.activityLevel || "unknown"}`
  };
}

export function formatQqAdaptiveLearningContext(signals = {}, { reply = false } = {}) {
  const group = signals?.group || {};
  const member = signals?.member || {};
  if (Number(group.sampleSize || 0) === 0 && Number(group.humanPokeCount || 0) === 0) return "";
  // Counts already drive the plan. During a conversation only the
  // reviewed differences help, not a second set of typing instructions.
  if (reply) {
    const suggestions = (group.styleGuidance || []).slice(0, 3);
    if (!suggestions.length && group.styleReviewSummary) suggestions.push(group.styleReviewSummary);
    return suggestions.length
      ? ["以往闲聊复盘（只在类似场景参考，别照抄）", ...suggestions.map((item) => `- ${item}`)].join("\n")
      : "";
  }
  const groupHours = formatActiveHours(group.activeHours);
  const memberHours = formatActiveHours(member.activeHours);
  const memberLine = Number(member.sampleSize || 0) >= 4 || Number(member.humanPokeCount || 0) > 0
    ? `当前群友已学习 ${member.sampleSize} 条消息：平均纯文字 ${member.averageTextChars || 0} 字，表情 ${percentage(member.stickerMessageRatio)}，emoji ${percentage(member.emojiMessageRatio)}，两分钟内连续发言 ${percentage(member.burstContinuationRatio)}，拍一拍 ${member.humanPokeCount || 0} 次（占已观察互动 ${percentage(member.humanPokeActivityRatio)}），常见时段 ${memberHours || "尚不稳定"}。`
    : "当前群友的个人样本还少，只采用群级节奏，不做强个性化。";
  const guidance = Array.isArray(group.styleGuidance) ? group.styleGuidance.slice(0, 5) : [];
  const languageReview = formatStyleLanguageReview(group.styleLanguageProfile);
  const groupLanguage = formatQqLanguageStyleProfile(group.languageStyle, { label: "本群" });
  const memberLanguage = Number(member.sampleSize || 0) >= 12
    ? formatQqLanguageStyleProfile(member.languageStyle, { label: "当前群友" })
    : "";
  return [
    "自动适应信号（只含行为统计，不含个人原话）：",
    `- 本群已学习 ${group.sampleSize} 条，活跃日均约 ${group.messagesPerActiveDay || 0} 条，常见时段 ${groupHours || "尚不稳定"}；当前时段活跃度为 ${activityLabel(group.activityLevel)}。`,
    Number(group.interruptionSampleSize || 0) > 0
      ? `- 两分钟内的真人活跃衔接共 ${group.interruptionSampleSize} 次，换人插话率 ${percentage(group.interruptionRate)}；这是时机参考，不代表 Bot 必须插话。`
      : null,
    Number(group.humanPokeCount || 0) > 0
      ? `- 已观察真人拍一拍 ${group.humanPokeCount} 次，占消息与拍一拍合计互动的 ${percentage(group.humanPokeActivityRatio)}；其中拍 Bot ${percentage(group.humanPokeToBotRatio)}、拍其他人 ${percentage(group.humanPokeToOtherRatio)}。可把它作为是否自然使用真实 /拍一拍 工具的弱节奏信号，但不能机械照抄或刷屏。`
      : null,
    `- ${memberLine}`,
    groupLanguage ? `- ${groupLanguage.replace(/\n/g, "\n  ")}` : null,
    memberLanguage ? `- ${memberLanguage.replace(/\n/g, "\n  ")}` : null,
    group.styleReviewSummary ? `- 最近一次真人/Bot 差异复盘：${group.styleReviewSummary}。` : null,
    languageReview ? `- 专项语言风格复盘：${languageReview}` : null,
    ...guidance.map((item) => `- 已压缩的改进规则：${item}`),
    "- 共享句式只用于理解本群的节奏；标点规则首先用于读懂语气和遵守使用边界，不是写作清单。不要因为某个符号、尾缀或短语高频就主动塞进回复，也不要连续复用同一口癖。个人级画像只用于理解当前群友，不得逐字克隆。",
    "- 这些始终是弱信号：当前消息、事实、安全与任务完整性优先。"
  ].filter(Boolean).join("\n");
}

export function summarizeQqAdaptiveGroupLearning(group, members = {}, options = {}) {
  const signals = buildQqAdaptiveLearningSignals(group, null, options);
  const learnedMembers = Object.values(members || {}).filter((member) => (
    Number(member?.adaptive?.sampleCount || 0) > 0
    || Number(member?.adaptive?.humanPokeCount || 0) > 0
  )).length;
  return {
    ...signals.group,
    learnedMembers,
    timeZone: signals.timeZone,
    currentHour: signals.currentHour
  };
}

function createQqAdaptiveLearning() {
  return {
    version: profileVersion,
    bootstrapVersion: 0,
    sampleCount: 0,
    textSampleCount: 0,
    textCharSum: 0,
    shortTextCount: 0,
    longTextCount: 0,
    stickerCount: 0,
    imageCount: 0,
    emojiCount: 0,
    replyCount: 0,
    mentionCount: 0,
    questionCount: 0,
    directBotInteractionCount: 0,
    burstContinuationCount: 0,
    humanPokeCount: 0,
    humanPokeToBotCount: 0,
    humanPokeToOtherCount: 0,
    interruptionOpportunityCount: 0,
    interruptionCount: 0,
    interruptionBootstrapVersion: 0,
    interruptionTrackingStartedAt: null,
    botReplyCount: 0,
    botStickerReplyCount: 0,
    botMultiBubbleReplyCount: 0,
    botReplyCharSum: 0,
    botReplyFollowUpCount: 0,
    punctuationOccurrences: Object.create(null),
    punctuationMessages: Object.create(null),
    phraseOccurrences: Object.create(null),
    phraseMessages: Object.create(null),
    hourCounts: Array(hourCount).fill(0),
    weekdayCounts: Array(weekdayCount).fill(0),
    activeDays: [],
    recentGapSeconds: [],
    firstSeenAt: null,
    lastMessageAt: null,
    firstPokeAt: null,
    lastPokeAt: null,
    lastSenderId: "",
    lastBotReplyAt: null,
    botTrackingStartedAt: null,
    lastBotTargetId: "",
    awaitingBotFollowUp: false,
    lastStyleReviewAt: null,
    styleReviewWindowStartedAt: null,
    lastStyleReviewSampleCount: 0,
    lastStyleReviewBotReplyCount: 0,
    styleReviewSummary: "",
    styleReviewDetail: "",
    styleGuidance: [],
    styleLanguageProfile: normalizeStyleLanguageProfile(),
    styleHumanSampleSize: 0,
    styleBotSampleSize: 0,
    lastColdProactiveCheckAt: null,
    lastColdProactiveJudgedHumanAt: null,
    lastColdProactiveAt: null,
    coldProactiveAwaitingHuman: false,
    unansweredBotStreak: 0,
    lastPrivateProactiveCheckAt: null,
    lastPrivateProactiveJudgedHumanAt: null,
    lastPrivateProactiveAt: null
  };
}

function normalizeQqAdaptiveLearning(value) {
  const base = createQqAdaptiveLearning();
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  for (const key of [
    "sampleCount", "textSampleCount", "textCharSum", "shortTextCount", "longTextCount",
    "stickerCount", "imageCount", "emojiCount", "replyCount", "mentionCount", "questionCount",
    "directBotInteractionCount", "burstContinuationCount", "botReplyCount", "botStickerReplyCount",
    "humanPokeCount", "humanPokeToBotCount", "humanPokeToOtherCount",
    "interruptionOpportunityCount", "interruptionCount",
    "botMultiBubbleReplyCount", "botReplyCharSum", "botReplyFollowUpCount",
    "lastStyleReviewSampleCount", "lastStyleReviewBotReplyCount", "styleHumanSampleSize", "styleBotSampleSize",
    "unansweredBotStreak"
  ]) base[key] = boundedNumber(source[key]);
  base.interruptionCount = Math.min(base.interruptionCount, base.interruptionOpportunityCount);
  base.version = profileVersion;
  base.bootstrapVersion = clamp(Math.floor(Number(source.bootstrapVersion || 0)), 0, bootstrapVersion);
  base.interruptionBootstrapVersion = clamp(
    Math.floor(Number(source.interruptionBootstrapVersion || 0)),
    0,
    interruptionBootstrapVersion
  );
  base.hourCounts = normalizeCounterArray(source.hourCounts, hourCount);
  base.weekdayCounts = normalizeCounterArray(source.weekdayCounts, weekdayCount);
  base.activeDays = [...new Set((Array.isArray(source.activeDays) ? source.activeDays : [])
    .map(String)
    .filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day)))]
    .slice(-activeDayLimit);
  base.recentGapSeconds = (Array.isArray(source.recentGapSeconds) ? source.recentGapSeconds : [])
    .map(Number)
    .filter((seconds) => Number.isFinite(seconds) && seconds >= 0 && seconds <= 86400)
    .slice(-recentGapLimit);
  base.punctuationOccurrences = normalizeQqLanguageCountRecord(source.punctuationOccurrences, { type: "punctuation" });
  base.punctuationMessages = normalizeQqLanguageCountRecord(source.punctuationMessages, { type: "punctuation" });
  base.phraseOccurrences = normalizeQqLanguageCountRecord(source.phraseOccurrences, { type: "phrase" });
  base.phraseMessages = normalizeQqLanguageCountRecord(source.phraseMessages, { type: "phrase" });
  for (const key of ["firstSeenAt", "lastMessageAt", "firstPokeAt", "lastPokeAt", "interruptionTrackingStartedAt", "lastBotReplyAt", "botTrackingStartedAt", "lastStyleReviewAt", "styleReviewWindowStartedAt", "lastColdProactiveCheckAt", "lastColdProactiveJudgedHumanAt", "lastColdProactiveAt", "lastPrivateProactiveCheckAt", "lastPrivateProactiveJudgedHumanAt", "lastPrivateProactiveAt"]) {
    base[key] = validIsoDate(source[key]);
  }
  base.lastSenderId = normalizeId(source.lastSenderId);
  base.lastBotTargetId = normalizeId(source.lastBotTargetId);
  base.awaitingBotFollowUp = Boolean(source.awaitingBotFollowUp);
  base.coldProactiveAwaitingHuman = Boolean(source.coldProactiveAwaitingHuman);
  base.styleReviewSummary = String(source.styleReviewSummary || "").replace(/\s+/g, " ").trim().slice(0, 420);
  base.styleReviewDetail = String(source.styleReviewDetail || "").trim().slice(0, 2_400);
  base.styleGuidance = compactGuidance(source.styleGuidance);
  base.styleLanguageProfile = normalizeStyleLanguageProfile(source.styleLanguageProfile);
  return base;
}

function applyHumanSample(learning, features, clock, observedAt, senderId, groupLevel, interruption = null) {
  increment(learning, "sampleCount");
  if (features.textLength > 0) {
    increment(learning, "textSampleCount");
    learning.textCharSum = boundedNumber(learning.textCharSum + features.textLength);
    if (features.textLength <= 12) increment(learning, "shortTextCount");
    if (features.textLength >= 60) increment(learning, "longTextCount");
  }
  if (features.sticker) increment(learning, "stickerCount");
  if (features.image) increment(learning, "imageCount");
  if (features.emoji) increment(learning, "emojiCount");
  if (features.reply) increment(learning, "replyCount");
  if (features.mention) increment(learning, "mentionCount");
  if (features.question) increment(learning, "questionCount");
  if (features.directBotInteraction) increment(learning, "directBotInteractionCount");
  addQqLanguageFeatures(learning, features.language);
  if (groupLevel) {
    learning.interruptionBootstrapVersion = interruptionBootstrapVersion;
    learning.interruptionTrackingStartedAt ||= observedAt.toISOString();
    if (interruption?.opportunity) increment(learning, "interruptionOpportunityCount");
    if (interruption?.interruption) increment(learning, "interruptionCount");
  }

  const previousAt = Date.parse(learning.lastMessageAt || "");
  const gapSeconds = Number.isFinite(previousAt) ? Math.max(0, Math.round((observedAt.getTime() - previousAt) / 1000)) : null;
  if (gapSeconds != null && gapSeconds <= 86400) {
    learning.recentGapSeconds = [...learning.recentGapSeconds, gapSeconds].slice(-recentGapLimit);
    const sameSpeaker = !groupLevel || learning.lastSenderId === senderId;
    if (sameSpeaker && gapSeconds <= 120) increment(learning, "burstContinuationCount");
  }
  learning.firstSeenAt ||= observedAt.toISOString();
  learning.lastMessageAt = observedAt.toISOString();
  learning.lastSenderId = senderId;
  touchTimeBucket(learning, clock);
}

function getInterruptionFeatures(learning, observedAt, senderId) {
  const previousAt = Date.parse(learning.lastMessageAt || "");
  const gapSeconds = Number.isFinite(previousAt)
    ? Math.round((observedAt.getTime() - previousAt) / 1000)
    : null;
  const opportunity = gapSeconds != null
    && gapSeconds >= 0
    && gapSeconds <= interruptionWindowSeconds
    && Boolean(learning.lastSenderId);
  return {
    opportunity,
    interruption: opportunity && learning.lastSenderId !== senderId
  };
}

function notePostBotFollowUp(groupLearning, memberLearning, senderId, observedAt) {
  if (!groupLearning.awaitingBotFollowUp || !groupLearning.lastBotReplyAt) return;
  const gapSeconds = (observedAt.getTime() - Date.parse(groupLearning.lastBotReplyAt)) / 1000;
  if (!Number.isFinite(gapSeconds) || gapSeconds < 0 || gapSeconds > 10 * 60) {
    groupLearning.awaitingBotFollowUp = false;
    return;
  }
  increment(groupLearning, "botReplyFollowUpCount");
  if (groupLearning.lastBotTargetId === String(senderId)) increment(memberLearning, "botReplyFollowUpCount");
  groupLearning.awaitingBotFollowUp = false;
}

function clearUnansweredBotStreak(learning, observedAt) {
  const lastBotAt = Date.parse(learning.lastBotReplyAt || "");
  if (!Number.isFinite(lastBotAt) || observedAt.getTime() >= lastBotAt) {
    learning.unansweredBotStreak = 0;
  }
}

function touchTimeBucket(learning, clock) {
  learning.hourCounts[clock.hour] = boundedNumber(learning.hourCounts[clock.hour] + 1);
  learning.weekdayCounts[clock.weekday] = boundedNumber(learning.weekdayCounts[clock.weekday] + 1);
  if (!learning.activeDays.includes(clock.dayKey)) {
    learning.activeDays = [...learning.activeDays, clock.dayKey].slice(-activeDayLimit);
  }
}

function getHumanMessageFeatures(event) {
  const entry = { text: event.text || "", images: event.images || [] };
  const visible = getQqHumanVisibleText(entry);
  return {
    textLength: characterLength(visible),
    sticker: isQqStickerStyleMessage(entry),
    image: isQqImageStyleMessage(entry),
    emoji: emojiPattern.test(String(event.text || "")),
    reply: Boolean(event.replyContext || event.replyMessageId),
    mention: Boolean(event.hasAtSegment || (Array.isArray(event.atTargets) && event.atTargets.length > 0)),
    question: /[?？]/.test(visible),
    directBotInteraction: Boolean(event.type === "group_at" || event.hasSelfAtSegment || event.isReplyToSelf || event.replyContext?.isSelf),
    language: extractQqLanguageFeatures(visible)
  };
}

function summarizeLearning(learning, currentHour, { confidenceAt }) {
  const samples = Number(learning.sampleCount || 0);
  const styleReviewAnchorAt = learning.lastStyleReviewAt || learning.styleReviewWindowStartedAt;
  const styleReviewAnchorMs = Date.parse(styleReviewAnchorAt || "");
  const activeHours = topIndexes(learning.hourCounts, 4);
  const nonZeroHours = learning.hourCounts.filter((count) => count > 0);
  const averageActiveHour = nonZeroHours.length > 0 ? samples / nonZeroHours.length : 0;
  const currentCount = Number(learning.hourCounts[currentHour] || 0);
  let activityLevel = "unknown";
  if (samples >= 20 && averageActiveHour > 0) {
    activityLevel = currentCount >= averageActiveHour * 1.35
      ? "high"
      : currentCount <= averageActiveHour * 0.55 ? "low" : "typical";
  }
  return {
    sampleSize: samples,
    confidence: round(clamp(samples / confidenceAt, 0, 1)),
    textSampleSize: learning.textSampleCount,
    averageTextChars: learning.textSampleCount > 0 ? round(learning.textCharSum / learning.textSampleCount) : 0,
    shortTextRatio: ratio(learning.shortTextCount, learning.textSampleCount),
    longTextRatio: ratio(learning.longTextCount, learning.textSampleCount),
    stickerMessageRatio: ratio(learning.stickerCount, samples),
    imageMessageRatio: ratio(learning.imageCount, samples),
    emojiMessageRatio: ratio(learning.emojiCount, samples),
    replyMessageRatio: ratio(learning.replyCount, samples),
    mentionMessageRatio: ratio(learning.mentionCount, samples),
    questionMessageRatio: ratio(learning.questionCount, samples),
    languageStyle: buildQqLanguageStyleProfile({
      sampleCount: learning.textSampleCount,
      punctuationOccurrences: learning.punctuationOccurrences,
      punctuationMessages: learning.punctuationMessages,
      phraseOccurrences: learning.phraseOccurrences,
      phraseMessages: learning.phraseMessages
    }),
    directBotInteractionRatio: ratio(learning.directBotInteractionCount, samples),
    burstContinuationRatio: ratio(learning.burstContinuationCount, samples),
    humanPokeCount: learning.humanPokeCount,
    humanPokeToBotCount: learning.humanPokeToBotCount,
    humanPokeToOtherCount: learning.humanPokeToOtherCount,
    humanPokeActivityRatio: ratio(learning.humanPokeCount, samples + learning.humanPokeCount),
    humanPokeToBotRatio: ratio(learning.humanPokeToBotCount, learning.humanPokeCount),
    humanPokeToOtherRatio: ratio(learning.humanPokeToOtherCount, learning.humanPokeCount),
    firstPokeAt: learning.firstPokeAt,
    lastPokeAt: learning.lastPokeAt,
    interruptionSampleSize: learning.interruptionOpportunityCount,
    interruptionCount: learning.interruptionCount,
    interruptionRate: ratio(learning.interruptionCount, learning.interruptionOpportunityCount),
    interruptionWindowSeconds,
    interruptionTrackingStartedAt: learning.interruptionTrackingStartedAt,
    gapSampleSize: learning.recentGapSeconds.length,
    medianGapSeconds: quantile(learning.recentGapSeconds, 0.5),
    activeHours,
    socialHours: deriveQqLearnedSocialHours(learning.hourCounts, samples),
    activeDays: learning.activeDays.length,
    messagesPerActiveDay: learning.activeDays.length > 0 ? round(samples / learning.activeDays.length) : 0,
    activityLevel,
    currentHourShare: ratio(currentCount, samples),
    firstSeenAt: learning.firstSeenAt,
    lastMessageAt: learning.lastMessageAt,
    botReplyCount: learning.botReplyCount,
    botStickerReplyRatio: ratio(learning.botStickerReplyCount, learning.botReplyCount),
    botMultiBubbleReplyRatio: ratio(learning.botMultiBubbleReplyCount, learning.botReplyCount),
    averageBotReplyChars: learning.botReplyCount > 0 ? round(learning.botReplyCharSum / learning.botReplyCount) : 0,
    botReplyFollowUpRatio: ratio(learning.botReplyFollowUpCount, learning.botReplyCount),
    botTrackingStartedAt: learning.botTrackingStartedAt,
    lastStyleReviewAt: learning.lastStyleReviewAt,
    styleReviewWindowStartedAt: learning.styleReviewWindowStartedAt,
    nextStyleReviewAt: Number.isFinite(styleReviewAnchorMs)
      ? new Date(styleReviewAnchorMs + styleReviewIntervalMs).toISOString()
      : null,
    styleReviewSummary: learning.styleReviewSummary,
    styleReviewDetail: learning.styleReviewDetail,
    styleGuidance: learning.styleGuidance.slice(0, 5),
    styleLanguageProfile: normalizeStyleLanguageProfile(learning.styleLanguageProfile),
    styleHumanSampleSize: learning.styleHumanSampleSize,
    styleBotSampleSize: learning.styleBotSampleSize,
    lastBotReplyAt: learning.lastBotReplyAt,
    lastColdProactiveCheckAt: learning.lastColdProactiveCheckAt,
    lastColdProactiveJudgedHumanAt: learning.lastColdProactiveJudgedHumanAt,
    lastColdProactiveAt: learning.lastColdProactiveAt,
    coldProactiveAwaitingHuman: learning.coldProactiveAwaitingHuman,
    unansweredBotStreak: learning.unansweredBotStreak,
    lastPrivateProactiveCheckAt: learning.lastPrivateProactiveCheckAt,
    lastPrivateProactiveJudgedHumanAt: learning.lastPrivateProactiveJudgedHumanAt,
    lastPrivateProactiveAt: learning.lastPrivateProactiveAt
  };
}

function deriveStyleGuidance(human, bot) {
  const guidance = [];
  if (bot.averageTextChars > Math.max(human.p90TextChars * 1.25, human.medianTextChars * 2.4)) {
    guidance.push(`闲聊先压到约 ${Math.max(8, human.p90TextChars)} 字，先说结论，只留一个必要补充`);
  }
  if (bot.terminalPeriodRatio > human.terminalPeriodRatio + 0.2) {
    guidance.push("18 字内短回复少用句号，保留自然口语停顿");
  }
  const targetSticker = clamp(human.stickerMessageRatio * 1.35 + 0.035, 0.1, 0.34);
  if (bot.stickerMessageRatio + 0.035 < targetSticker) {
    guidance.push(`合适的闲聊把表情包频率向约 ${percentage(targetSticker)} 靠近，但不硬配无关图`);
  } else if (bot.stickerMessageRatio > Math.max(0.4, targetSticker + 0.12)) {
    guidance.push("表情包已经偏多，优先保证语境匹配，避免连续刷图");
  }
  if (bot.genericOpeningRatio >= 0.18) guidance.push("删掉“好的、收到、明白”等模板式开头，直接接当前话题");
  if (bot.serviceEndingRatio >= 0.08) guidance.push("删掉“如果需要我可以继续”等客服式结尾");
  if (bot.questionRatio > human.questionRatio + 0.22) guidance.push("不要每次用反问续聊，能接住就直接接住");
  if (bot.emojiMessageRatio > human.emojiMessageRatio + 0.15) guidance.push("文字 emoji 比群友明显多，降低到偶尔使用");
  if (bot.multiBubbleRatio > Math.max(0.6, human.multiMessageRunRatio + 0.2)) guidance.push("减少机械拆气泡，只有自然的第二层意思才连发");
  if (guidance.length === 0) guidance.push("当前结构风格已接近群聊基线，保持短、具体、不客服化");
  return guidance;
}

function deriveStyleDifferences(human, bot) {
  const differences = [];
  if (bot.averageTextChars > Math.max(human.p90TextChars * 1.2, human.medianTextChars * 2)) {
    differences.push(`Bot 容易把接话写成完整解释（平均 ${bot.averageTextChars} 字），真人更常用省略式短句承接（中位 ${human.medianTextChars} 字，九成不超过 ${human.p90TextChars} 字）`);
  } else if (bot.averageTextChars < Math.max(4, human.medianTextChars * 0.55)) {
    differences.push(`Bot 回复比真人基线更碎更短（平均 ${bot.averageTextChars} 字），容易只给反应而没接住信息；真人中位约 ${human.medianTextChars} 字`);
  }
  if (bot.genericOpeningRatio >= 0.1) {
    differences.push(`Bot 有 ${percentage(bot.genericOpeningRatio)} 的文字回复以“好的/收到/明白”等确认词开头，真人群聊通常直接接内容，显得更少客服确认腔`);
  }
  if (bot.serviceEndingRatio >= 0.05) {
    differences.push(`Bot 有 ${percentage(bot.serviceEndingRatio)} 的回复带“需要我可以继续”等服务式收尾，真人更常在意思说完后自然停住`);
  }
  if (bot.terminalPeriodRatio > human.terminalPeriodRatio + 0.15) {
    differences.push(`Bot 短回复使用完整句号明显更多（真人/Bot ${percentage(human.terminalPeriodRatio)}/${percentage(bot.terminalPeriodRatio)}），真人语气更像半句、停顿或直接落下`);
  } else if (human.terminalPeriodRatio > bot.terminalPeriodRatio + 0.2) {
    differences.push(`Bot 省略句末标点比真人更频繁（真人/Bot 句号率 ${percentage(human.terminalPeriodRatio)}/${percentage(bot.terminalPeriodRatio)}），部分说明可能显得过碎`);
  }
  if (bot.questionRatio > human.questionRatio + 0.18) {
    differences.push(`Bot 问句率高于真人（真人/Bot ${percentage(human.questionRatio)}/${percentage(bot.questionRatio)}），容易每次靠反问续聊；真人更多是直接接住或表态`);
  }
  if (bot.emojiMessageRatio > human.emojiMessageRatio + 0.12) {
    differences.push(`Bot 的文字 emoji 比真人密集（真人/Bot ${percentage(human.emojiMessageRatio)}/${percentage(bot.emojiMessageRatio)}），情绪提示显得刻意`);
  } else if (human.emojiMessageRatio > bot.emojiMessageRatio + 0.18) {
    differences.push(`真人更常用 emoji 补语气（真人/Bot ${percentage(human.emojiMessageRatio)}/${percentage(bot.emojiMessageRatio)}），Bot 文字相对板正`);
  }
  if (bot.multiBubbleRatio > Math.max(0.55, human.multiMessageRunRatio + 0.18)) {
    differences.push(`Bot 多气泡率 ${percentage(bot.multiBubbleRatio)}，高于真人连续发言基线 ${percentage(human.multiMessageRunRatio)}，拆分更像机械分段而非自然追加`);
  }
  const stickerDelta = bot.stickerMessageRatio - human.stickerMessageRatio;
  if (stickerDelta > 0.16) {
    differences.push(`Bot 表情包使用比真人高 ${percentage(stickerDelta)}，容易抢过文字语义或形成刷图感`);
  } else if (stickerDelta < -0.16) {
    differences.push(`Bot 表情包使用比真人低 ${percentage(Math.abs(stickerDelta))}，在轻松接话中相对偏文字化`);
  }
  if (!differences.length) {
    differences.push("Bot 与真人在长度、句末语气、问句、emoji、表情包和气泡节奏上没有显著偏差；当前重点是继续直接承接前文，避免模板开头与客服式结尾");
  }
  return differences.slice(0, 8);
}

function compactGuidance(value) {
  const items = Array.isArray(value) ? value : [];
  const seen = new Set();
  return items
    .map((item) => String(item || "").replace(/^[-•\s]+/, "").replace(/\s+/g, " ").trim().slice(0, 96))
    .filter((item) => {
      const key = item.toLowerCase().replace(/[，。！？!?\s]/g, "");
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 5);
}

function normalizeStyleLanguageProfile(value = {}) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    phrasePatterns: compactLanguageItems(source.phrasePatterns, 8),
    sentencePatterns: compactLanguageItems(source.sentencePatterns, 8),
    punctuationUsageRules: normalizeStylePunctuationUsageRules(
      source.punctuationUsageRules || source.punctuationMeanings,
      10
    )
  };
}

function normalizeStylePunctuationUsageRules(value, limit) {
  return (Array.isArray(value) ? value : [])
    .map((item) => {
      if (typeof item === "string") {
        return { symbol: "", knowledgeTitle: "", confidence: 0, evidence: "", usageBoundary: item.replace(/\s+/g, " ").trim().slice(0, 220) };
      }
      return {
        symbol: String(item?.symbol || "").replace(/\s+/g, " ").trim().slice(0, 24),
        knowledgeTitle: String(item?.knowledgeTitle || item?.symbol || "").replace(/\s+/g, " ").trim().slice(0, 80),
        confidence: Math.max(0, Math.min(1, Number(item?.confidence) || 0)),
        evidence: String(item?.evidence || "").replace(/\s+/g, " ").trim().slice(0, 240),
        usageBoundary: String(item?.usageBoundary || "").replace(/\s+/g, " ").trim().slice(0, 240)
      };
    })
    .filter((item) => item.symbol && item.knowledgeTitle && item.confidence > 0)
    .slice(0, limit);
}

function compactLanguageItems(value, limit) {
  const seen = new Set();
  return (Array.isArray(value) ? value : [])
    .map((item) => String(item || "").replace(/^[-•\s]+/, "").replace(/\s+/g, " ").trim().slice(0, 180))
    .filter((item) => {
      const key = item.toLowerCase().replace(/[，。！？!?\s]/g, "");
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}

function hasStyleLanguageProfile(value) {
  return Object.values(value || {}).some((items) => Array.isArray(items) && items.length > 0);
}

function formatStyleLanguageReviewItems(value) {
  const profile = normalizeStyleLanguageProfile(value);
  return [
    ...profile.phrasePatterns.map((item) => `短语：${item}`),
    ...profile.sentencePatterns.map((item) => `句式：${item}`),
    ...profile.punctuationUsageRules.map((item) => (
      `标点 ${item.symbol}：含义引用黑话“${item.knowledgeTitle}”（置信度 ${Math.round(item.confidence * 100)}%；使用边界：${item.usageBoundary || "仍以当前上下文为准"}）`
    ))
  ].slice(0, 8);
}

function formatStyleLanguageReview(value) {
  return formatStyleLanguageReviewItems(value).join("；").slice(0, 900);
}

function normalizeSocialHours(value, { allowedStartHour, allowedEndHour }) {
  const openHours = (Array.isArray(value?.openHours) ? value.openHours : [])
    .map(Number)
    .filter((hour) => Number.isInteger(hour) && hour >= 0 && hour < 24);
  if (openHours.length > 0) {
    const startHour = Number.isInteger(Number(value.startHour)) ? Number(value.startHour) : openHours[0];
    const endHour = Number.isInteger(Number(value.endHour)) ? Number(value.endHour) : (openHours.at(-1) + 1) % 24;
    return {
      source: value.source === "learned" ? "learned" : "fallback",
      startHour,
      endHour,
      wrapsMidnight: Boolean(value.wrapsMidnight ?? endHour <= startHour),
      openHours: [...new Set(openHours)],
      label: String(value.label || formatSocialHoursLabel(startHour, endHour))
    };
  }
  return buildSocialHoursRange(allowedStartHour, allowedEndHour, "fallback");
}

function buildSocialHoursRange(startValue, endValue, source) {
  const startHour = clamp(Math.floor(Number(startValue)), 0, 23);
  const endHour = clamp(Math.floor(Number(endValue)), 0, 24) % 24;
  const openHours = [];
  let hour = startHour;
  do {
    openHours.push(hour);
    hour = (hour + 1) % 24;
  } while (hour !== endHour && openHours.length < 24);
  return {
    source,
    startHour,
    endHour,
    wrapsMidnight: endHour <= startHour,
    openHours,
    label: formatSocialHoursLabel(startHour, endHour)
  };
}

function formatSocialHoursLabel(startHour, endHour) {
  return `${String(startHour).padStart(2, "0")}:00–${String(endHour).padStart(2, "0")}:00`;
}

function getClockParts(date, requestedTimeZone) {
  const timeZone = normalizeTimeZone(requestedTimeZone);
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      hourCycle: "h23"
    });
    formatterCache.set(timeZone, formatter);
  }
  const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    timeZone,
    hour: clamp(Number(parts.hour) % 24, 0, 23),
    weekday: weekdays[parts.weekday] ?? 0,
    dayKey: `${parts.year}-${parts.month}-${parts.day}`
  };
}

function normalizeTimeZone(value) {
  const candidate = String(value || "Asia/Shanghai").trim() || "Asia/Shanghai";
  try {
    new Intl.DateTimeFormat("en", { timeZone: candidate }).format();
    return candidate;
  } catch {
    return "Asia/Shanghai";
  }
}

function resolveObservedAt(event = {}, value) {
  const raw = value ?? event.at ?? event.raw?.time;
  let ms;
  if (raw instanceof Date) ms = raw.getTime();
  else if (typeof raw === "number" || /^\d+(?:\.\d+)?$/.test(String(raw || ""))) {
    const number = Number(raw);
    ms = number < 10_000_000_000 ? number * 1000 : number;
  } else ms = Date.parse(String(raw || ""));
  return new Date(Number.isFinite(ms) ? ms : Date.now());
}

function normalizeCounterArray(value, length) {
  return Array.from({ length }, (_, index) => boundedNumber(Array.isArray(value) ? value[index] : 0));
}

function topIndexes(counts, limit) {
  return counts
    .map((count, index) => ({ index, count: Number(count || 0) }))
    .filter((item) => item.count > 0)
    .sort((left, right) => right.count - left.count || left.index - right.index)
    .slice(0, limit)
    .map((item) => item.index);
}

function quantile(values, q) {
  const sorted = (Array.isArray(values) ? values : []).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  return round(sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1))]);
}

function increment(target, key) {
  target[key] = boundedNumber(Number(target[key] || 0) + 1);
}

function boundedNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? clamp(Math.round(number), 0, maxCounter) : 0;
}

function blendNumber(baseValue, targetValue, weight) {
  const base = Number(baseValue || 0);
  const target = Number(targetValue || 0);
  if (!Number.isFinite(base) || base <= 0) return Math.round(target);
  return Math.round(base * (1 - weight) + target * weight);
}

function blendRatio(baseValue, targetValue, weight) {
  return round(clamp(Number(baseValue || 0) * (1 - weight) + Number(targetValue || 0) * weight, 0, 1));
}

function ratio(numerator, denominator) {
  const total = Number(denominator || 0);
  return total > 0 ? round(Number(numerator || 0) / total) : 0;
}

function round(value) {
  return Math.round(Number(value || 0) * 1000) / 1000;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, Number(value)));
}

function characterLength(value) {
  return [...String(value || "")].length;
}

function validIsoDate(value) {
  const time = Date.parse(String(value || ""));
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function normalizeId(value) {
  const id = String(value || "").trim();
  return /^\d{4,20}$/.test(id) ? id : "";
}

function stripBotMarkers(reply) {
  return String(reply || "")
    .replace(/\[\[qq_(?:memory|image|file|sticker|command):[^\n]*?\]\]/g, "")
    .replace(/\[\[qq_done\]\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatActiveHours(hours) {
  return (Array.isArray(hours) ? hours : []).map((hour) => `${hour}点`).join("、");
}

function percentage(value) {
  return `${Math.round(Number(value || 0) * 100)}%`;
}

function activityLabel(value) {
  return { high: "偏活跃", typical: "正常", low: "偏安静", unknown: "样本不足" }[value] || "样本不足";
}
