import { findCodexModel } from "./codex-model-catalog.js";
import { getQqCommand } from "./qq-command-catalog.js";
import { formatQqCard, formatQqCommandUsage, formatQqUsageSection, formatQqWarning } from "./qq-command-reply.js";
import { describeAgentEngine } from "./infrastructure/agent/agent-engines.js";
import { selectAgentTierSettings } from "./infrastructure/agent/agent-background-settings.js";
import { CLAUDE_MODEL_ALIASES, isValidClaudeModel } from "./infrastructure/claude/claude-settings.js";

export function resolveQqModelAlias(value) {
  const raw = String(value || "").trim().replace(/^\/+/, "");
  const normalized = raw.toLowerCase().replace(/\s+/g, "");
  const aliases = {
    "5": "gpt-5",
    "5.5": "gpt-5.5",
    "5.4": "gpt-5.4",
    "5.4mini": "gpt-5.4-mini",
    "5.4-mini": "gpt-5.4-mini",
    "mini": "gpt-5.4-mini",
    "5.3": "gpt-5.3-codex",
    "5.3codex": "gpt-5.3-codex",
    "5.3-codex": "gpt-5.3-codex",
    "codex": "gpt-5.3-codex"
  };
  return aliases[normalized] || raw;
}

export function parseQqRouteCommand(normalized) {
  const match = /^(?:路由|route)(?:\s+(\S+)(?:\s+([\s\S]+))?)?$/i.exec(normalized);
  return match ? { selector: match[1] || "", text: match[2]?.trim() || "" } : null;
}

// A manual choice belongs to the reply lease. Never use fields supplied by
// the transport as model overrides, or turn a quote into a sender command.
export async function buildQqRouteAction({ request, event, allowed, engine, settings, catalog }) {
  if (!allowed) return { reply: formatQqWarning("这个指令现在不对普通群友开放。") };
  const { selector, text } = request;
  const command = getQqCommand("route");
  const main = describeAgentEngine(engine, settings);
  // The switch controls automatic classification only.
  const casual = describeAgentEngine(engine, selectAgentTierSettings({
    ...settings, ai: { ...settings.ai, routing: { ...settings.ai.routing, enabled: true } }
  }, "casual"));
  const useMain = /^(主|主模型|main)$/i.test(selector);
  const useCasual = /^(闲聊|闲聊模型|casual)$/i.test(selector);
  if (selector && !text && !event.images?.length && !event.files?.length) {
    const quote = event.replyContext;
    if (!quote?.text?.trim() && !quote?.images?.length && !quote?.files?.length) {
      return { reply: formatQqCommandUsage(command, {
        notice: event.replyMessageId ? "没读到引用内容，请重新引用或直接写出消息。" : "请在模型后写消息，或引用要回复的消息。"
      }) };
    }
  }

  let models;
  if (main.modelCatalog && !useMain && !useCasual) {
    try {
      models = await catalog.list();
    } catch {
      return { reply: formatQqWarning("暂时读不到模型列表，请稍后重试，或使用 /路由 主 和 /路由 闲聊。") };
    }
  }
  if (!selector) {
    return { reply: formatQqCard({
      icon: command.icon, title: "单次路由",
      fields: [["主", main.model], ["闲聊", casual.model]],
      sections: [
        { title: main.modelCatalog ? "可用模型" : "可用别名，也可填写完整模型名",
          rows: models ? models.map((item, i) => `${i + 1}. ${item.model}`) : CLAUDE_MODEL_ALIASES,
          empty: "没有返回可选模型" },
        formatQqUsageSection(command)
      ]
    }) };
  }

  let { model, reasoningEffort } = useCasual ? casual : main;
  if (!useCasual && !useMain) {
    if (main.modelCatalog) {
      const selected = findCodexModel(models, selector) || findCodexModel(models, resolveQqModelAlias(selector));
      if (!selected) return { reply: formatQqWarning("找不到这个模型，请发送 /路由 查看可用模型。") };
      model = selected.model;
      if (!selected.supportedReasoningEfforts.includes(reasoningEffort)) reasoningEffort = selected.defaultReasoningEffort;
    } else {
      if (/^\d+$/.test(selector) || !isValidClaudeModel(selector)) {
        return { reply: formatQqWarning("请填写模型别名或完整模型名，发送 /路由 查看用法。") };
      }
      model = selector;
    }
  }
  const message = { text };
  if (event.contentContext) {
    message.contentContext = { ...event.contentContext, plainText: text, displayText: text };
  }
  return { manualRoute: { model, reasoningEffort }, message };
}
