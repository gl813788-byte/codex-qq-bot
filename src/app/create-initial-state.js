import { createEmptyQqConversationMemory } from "../qq-conversation-memory.js";
import { createEmptyQqKnowledgeBase } from "../qq-knowledge-base.js";
import { createEmptyQqPeriodicRuntime } from "../qq-periodic-runtime.js";
import { createEmptyQqSelfPersona } from "../qq-self-persona.js";
import { createEmptyQqBotLifeState } from "../qq-bot-life-state.js";
import { createEmptyQqHumanActionStats } from "../qq-human-action-stats.js";
import { createEmptyQqPersonality } from "../qq-bot-personality.js";
import {
  createEmptyQqCodexSessionStore,
  normalizeQqCodexSessionSettings
} from "../qq-codex-session.js";
import { resolveInterestModelRuntimeConfig } from "../interest-model-provider.js";
import { normalizeAgentBackgroundSettings, normalizeAgentRoutingSettings } from "../infrastructure/agent/agent-background-settings.js";
import { normalizeClaudeSettings } from "../infrastructure/claude/claude-settings.js";

export function createInitialState({
  config,
  codexWorkspaceDir,
  qqProactiveInterestPreset,
  startedAt = new Date().toISOString()
}) {
  const interestModel = resolveInterestModelRuntimeConfig(config.qqProactiveJudgeProvider, config);
  return {
    network: {
      allowLanAccess: false,
      publicTunnelEnabled: false
    },
    ai: {
      provider: "codex-cli",
      model: config.codexModel || "default",
      reasoningEffort: config.codexReasoningEffort,
      reasoningSummary: config.codexReasoningSummary || "auto",
      personality: config.codexPersonality || "none",
      serviceTier: config.codexServiceTier || "",
      workspace: codexWorkspaceDir,
      // Claude Code's own model; the environment only supplies the defaults.
      claude: normalizeClaudeSettings(null, {
        model: config.claudeModel,
        reasoningEffort: config.claudeReasoningEffort || ""
      }),
      routing: normalizeAgentRoutingSettings(null),
      // Hub-internal background tasks; empty fields follow the reply settings.
      background: normalizeAgentBackgroundSettings(null, {
        codexModel: config.backgroundCodexModel || "",
        claudeModel: config.backgroundClaudeModel || "",
        reasoningEffort: config.backgroundReasoningEffort ?? "medium"
      })
    },
    channels: {
      qq: false
    },
    qq: {
      groupMode: "mention-only",
      allowedGroups: [],
      ownerUserIds: [],
      adminUserIds: [],
      bannedUserIds: [],
      bannedUntilByUserId: createRecord(),
      enhancer: {
        enabled: config.qqEnhancerEnabled
      },
      webLookup: {
        enabled: config.qqWebLookupEnabled
      },
      proactive: {
        enabled: config.qqEnhancerEnabled && config.qqProactiveReplyEnabled,
        judgeEveryMessages: config.qqProactiveJudgeEveryMessages,
        judgeEveryMinutes: config.qqProactiveJudgeEveryMinutes,
        messageCountByGroupId: createRecord(),
        lastJudgeAtByGroupId: createRecord(),
        judgeInFlightByGroupId: createRecord(),
        cycleVersionByGroupId: createRecord(),
        pendingImageRequests: createRecord(),
        judge: {
          enabled: config.qqProactiveJudgeEnabled,
          provider: interestModel.provider,
          model: config.qqProactiveJudgeModel,
          baseUrl: interestModel.baseUrl,
          timeoutMs: config.qqProactiveJudgeTimeoutMs,
          reasoningEffort: config.qqProactiveJudgeReasoningEffort || "low",
          agentTimeoutMs: config.qqProactiveJudgeAgentTimeoutMs || 90_000,
          minInterest: config.qqProactiveJudgeMinInterest,
          maxRecentMessages: 8,
          apiKeyConfigured: interestModel.apiKeyConfigured,
          preset: qqProactiveInterestPreset
        }
      },
      commandPermissions: {
        publicCommands: createRecord(),
        userCommands: createRecord()
      },
      codexSession: {
        settings: normalizeQqCodexSessionSettings(),
        store: createEmptyQqCodexSessionStore()
      },
      activeGeneration: null,
      activeGenerations: createRecord(),
      pendingReplies: createRecord(),
      events: [],
      memory: {
        enabled: true,
        perGroupLimit: config.qqMemoryLimit,
        groupRecentLimit: config.qqGroupMemoryLimit,
        entries: createRecord(),
        deliveryFailures: createRecord(),
        recentMessages: createRecord(),
        shortTermNotes: createRecord()
      },
      publicMemory: {
        enabled: true,
        maxEntries: 120,
        entries: []
      },
      knowledgeBase: createEmptyQqKnowledgeBase(),
      personas: {
        groups: createRecord()
      },
      selfPersona: createEmptyQqSelfPersona(),
      botLife: createEmptyQqBotLifeState(),
      humanActionStats: createEmptyQqHumanActionStats(),
      personality: createEmptyQqPersonality(),
      periodicRuntime: createEmptyQqPeriodicRuntime(),
      conversationMemory: createEmptyQqConversationMemory()
    },
    unifiedMemory: {
      autoWriteOnSkillRecall: false,
      manualHandoffCommand: true
    },
    unifiedMemoryPendingClear: null,
    maintenance: {
      startedAt,
      oneBot: {
        ok: false,
        starting: false,
        lastCheckedAt: null,
        lastError: null,
        selfId: null,
        nickname: null
      },
      agent: {
        lastRunAt: null,
        lastDurationMs: null,
        lastOk: null,
        lastError: null
      },
      codex: {
        path: config.codexCliPath,
        quota: null
      },
      webLookup: {
        enabled: config.qqWebLookupEnabled,
        effectiveProvider: null,
        providerPreset: config.qqWebSearchPreset,
        configuredProviders: [],
        lastQuery: null,
        lastRunAt: null,
        lastDurationMs: null,
        lastOk: null,
        lastError: null,
        lastProviderErrors: [],
        lastAttempts: []
      }
    }
  };
}

function createRecord() {
  return Object.create(null);
}
