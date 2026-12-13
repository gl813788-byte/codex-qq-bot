// Settings shared by two independent tiers, ai.routing for casual replies
// and ai.background for the Hub's own background model tasks: persona and scope
// summaries, style and knowledge reviews, routine planning, avatar
// descriptions and the Bot's own life activities. Each empty field follows
// the main settings. CODEX_REMOTE_CONTACT_BACKGROUND_* applies only to
// background tasks.

// Efforts both engines accept; "" follows the reply effort.
export const AGENT_BACKGROUND_REASONING_EFFORTS = Object.freeze(["low", "medium", "high", "xhigh"]);
export const AGENT_BACKGROUND_DEFAULT_REASONING_EFFORT = "medium";

const CODEX_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
const CLAUDE_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@[\]-]{0,119}$/;

function isValidModel(value, pattern) {
  return value === "" || (typeof value === "string" && pattern.test(value));
}

function isValidEffort(value) {
  return value === "" || AGENT_BACKGROUND_REASONING_EFFORTS.includes(value);
}

function readString(value, { lowerCase = false } = {}) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return lowerCase ? text.toLowerCase() : text;
}

// Saved or defaulted settings, always complete; invalid fields keep the default.
export function normalizeAgentBackgroundSettings(value, defaults = {}) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const fallback = {
    codexModel: readString(defaults.codexModel) ?? "",
    claudeModel: readString(defaults.claudeModel) ?? "",
    reasoningEffort: readString(defaults.reasoningEffort, { lowerCase: true }) ?? AGENT_BACKGROUND_DEFAULT_REASONING_EFFORT
  };
  const pick = (field, valid, options) => {
    const saved = readString(source[field], options);
    if (saved !== null && valid(saved)) return saved;
    return valid(fallback[field]) ? fallback[field] : "";
  };
  return {
    codexModel: pick("codexModel", (model) => isValidModel(model, CODEX_MODEL_PATTERN)),
    claudeModel: pick("claudeModel", (model) => isValidModel(model, CLAUDE_MODEL_PATTERN)),
    reasoningEffort: pick("reasoningEffort", isValidEffort, { lowerCase: true })
  };
}

// A dashboard patch: only the fields present change; invalid values throw.
// A Codex model is checked against the account's catalog when one is known.
export function applyAgentBackgroundSettingsPatch(input, current = {}, options = {}) {
  return applyTierPatch("background", input, current, options);
}

// The two tiers share a model/effort format, never the saved values.
export function normalizeAgentRoutingSettings(value, defaults = {}) {
  return {
    enabled: typeof value?.enabled === "boolean" ? value.enabled : defaults.enabled === true,
    ...normalizeAgentBackgroundSettings(value, defaults)
  };
}

export function applyAgentRoutingSettingsPatch(input, current = {}, options = {}) {
  const next = applyTierPatch("routing", input, current, options);
  if (Object.hasOwn(input, "enabled") && typeof input.enabled !== "boolean") {
    throw new TypeError("routing.enabled must be a boolean");
  }
  const model = options.codexModels?.find((item) => item.model === next.codexModel || item.id === next.codexModel);
  if (model?.supportedReasoningEfforts?.length && next.reasoningEffort
    && !model.supportedReasoningEfforts.includes(next.reasoningEffort)) {
    throw new RangeError(`routing.reasoningEffort must be one of: ${model.supportedReasoningEfforts.join(", ")}`);
  }
  return { enabled: input.enabled ?? (current.enabled === true), ...next };
}

function applyTierPatch(name, input, current, { codexModels = [] }) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError(`${name} settings must be an object`);
  const next = normalizeAgentBackgroundSettings(current);
  if (Object.hasOwn(input, "codexModel")) {
    const model = readString(input.codexModel);
    if (!isValidModel(model, CODEX_MODEL_PATTERN)) throw new RangeError(`${name}.codexModel must be empty or a valid model id`);
    const catalog = Array.isArray(codexModels) ? codexModels : [];
    if (model && catalog.length && !catalog.some((item) => item?.model === model || item?.id === model)) {
      throw new RangeError(`${name}.codexModel is not in this account's model list`);
    }
    next.codexModel = model;
  }
  if (Object.hasOwn(input, "claudeModel")) {
    const model = readString(input.claudeModel);
    if (!isValidModel(model, CLAUDE_MODEL_PATTERN)) throw new RangeError(`${name}.claudeModel must be empty, an alias such as sonnet, or a full model id`);
    next.claudeModel = model;
  }
  if (Object.hasOwn(input, "reasoningEffort")) {
    const effort = readString(input.reasoningEffort, { lowerCase: true });
    if (!isValidEffort(effort)) {
      throw new RangeError(`${name}.reasoningEffort must be empty or one of: ${AGENT_BACKGROUND_REASONING_EFFORTS.join(", ")}`);
    }
    next.reasoningEffort = effort;
  }
  return next;
}

// The engine settings ({ ai, claudeModel, claudeReasoningEffort }) a turn of
// the given tier runs with. Reply turns ("main") are returned unchanged.
export function selectAgentTierSettings(engineSettings = {}, tier = "main") {
  const routing = engineSettings.ai?.routing;
  if (tier !== "background" && !(tier === "casual" && routing?.enabled === true)) return engineSettings;
  const selected = normalizeAgentBackgroundSettings(tier === "casual" ? routing : engineSettings.background);
  const ai = engineSettings.ai || {};
  return {
    ...engineSettings,
    ai: {
      ...ai,
      model: selected.codexModel || ai.model,
      reasoningEffort: selected.reasoningEffort || ai.reasoningEffort
    },
    claudeModel: selected.claudeModel || engineSettings.claudeModel,
    claudeReasoningEffort: selected.reasoningEffort || engineSettings.claudeReasoningEffort
  };
}
