import { getAgentEngine } from "./infrastructure/agent/agent-engines.js";
import { selectAgentTierSettings } from "./infrastructure/agent/agent-background-settings.js";
import { analyzeQqConversationIntent } from "./qq-message-content.js";

// Compare what the running engine will use, including inherited fields. A
// different effort on the same model can still be an intentional choice.
export function isQqReplyRoutingActive(engine, settings) {
  if (!settings.ai?.routing?.enabled) return false;
  const agent = getAgentEngine(engine);
  const casual = selectAgentTierSettings(settings, "casual");
  return agent.selectModel(settings) !== agent.selectModel(casual)
    || agent.selectReasoningEffort(settings) !== agent.selectReasoningEffort(casual);
}

// Check both before asking the existing group judge for a tier and again at
// dispatch, when the turn may have gained images or additional messages.
export function canRouteQqReply({
  event, text, intent = analyzeQqConversationIntent(event),
  workloadMessageCount = Number(event.queuedMessageCount) || 1, imagePaths = []
}) {
  return workloadMessageCount === 1 && !imagePaths.length && !event.queuedAggregate
    && !event.qqSubagentReport && !event.qqPrivateProactive && !event.qqColdProactive
    && !event.contentContext?.media?.videos?.length && !event.contentContext?.media?.audios?.length
    && !event.hasAudioSegment && !event.contentContext?.cards?.length && !event.contentContext?.forwardIds?.length
    && !intent.hasImages && !intent.hasFiles && !intent.hasForward && !intent.links?.length
    && Boolean(text) && text.length <= 4000 && (!intent.hasReply || Boolean(event.replyContext?.text));
}

// Direct messages have no interest gate. Match a complete social utterance,
// never a greeting embedded in a request or a reply about an earlier task.
const socialMessage = /^(?:你好|您好|嗨+|哈[喽啰罗]+|[早晚]安|早|[早晚]上好|在[吗嘛]|再见|拜拜|谢谢你?|多谢|辛苦了|不客气|哈{2,}|嘿{2,}|笑死我了|好耶|hi|hello|hey|thanks|bye)[呀啊啦哦呢~～！!？?。. ]*$/iu;

export function routeQqReply(options) {
  const { enabled, manualRoute, event, text } = options;
  if (manualRoute) return { manualRoute, outcome: "manual" };
  if (!enabled) return { casual: false, outcome: "disabled" };
  const intent = options.intent ?? analyzeQqConversationIntent(event);
  if (!canRouteQqReply({ ...options, intent })) return { casual: false, outcome: "main_only" };

  const decision = event.proactiveDecision;
  if (decision) {
    const tier = decision.modelJudge?.tier;
    if (!decision.ok || decision.activityAdvancedDuringJudge || !["casual", "main"].includes(tier)) {
      return { casual: false, outcome: "main_only" };
    }
    return { casual: tier === "casual", outcome: "combined" };
  }
  const casual = !intent.hasReply && !intent.asksAction && !intent.asksRecent && !intent.asksOpinion
    && socialMessage.test(text.trim());
  return { casual, outcome: "local" };
}
