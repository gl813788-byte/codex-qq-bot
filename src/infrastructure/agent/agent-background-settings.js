// The model tier for the Hub's own background model tasks: persona and scope
// summaries, style and knowledge reviews, routine planning, avatar
// descriptions and the Bot's own life activities. Nobody waits on them and
// nobody reads their raw output, so they may run on a lighter model or a
// lower reasoning effort than QQ replies. Each empty field follows the reply
// settings of the active engine. Saved in data/settings.json (ai.background);
// CODEX_REMOTE_CONTACT_BACKGROUND_* only supply the defaults.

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
export function applyAgentBackgroundSettingsPatch(input, current = {}, { codexModels = [] } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("background settings must be an object");
  const next = normalizeAgentBackgroundSettings(current);
  if (Object.hasOwn(input, "codexModel")) {
    const model = String(input.codexModel ?? "").trim();
    if (!isValidModel(model, CODEX_MODEL_PATTERN)) throw new RangeError("background.codexModel must be empty or a valid model id");
    const catalog = Array.isArray(codexModels) ? codexModels : [];
    if (model && catalog.length && !catalog.some((item) => item?.model === model || item?.id === model)) {
      throw new RangeError("background.codexModel is not in this account's model list");
    }
    next.codexModel = model;
  }
  if (Object.hasOwn(input, "claudeModel")) {
    const model = String(input.claudeModel ?? "").trim();
    if (!isValidModel(model, CLAUDE_MODEL_PATTERN)) throw new RangeError("background.claudeModel must be empty, an alias such as sonnet, or a full model id");
    next.claudeModel = model;
  }
  if (Object.hasOwn(input, "reasoningEffort")) {
    const effort = String(input.reasoningEffort ?? "").trim().toLowerCase();
    if (!isValidEffort(effort)) {
      throw new RangeError(`background.reasoningEffort must be empty or one of: ${AGENT_BACKGROUND_REASONING_EFFORTS.join(", ")}`);
    }
    next.reasoningEffort = effort;
  }
  return next;
}

// The engine settings ({ ai, claudeModel, claudeReasoningEffort }) a turn of
// the given tier runs with. Reply turns ("main") are returned unchanged.
export function selectAgentTierSettings(engineSettings = {}, tier = "main") {
  if (tier !== "background") return engineSettings;
  const background = normalizeAgentBackgroundSettings(engineSettings.background);
  const ai = engineSettings.ai || {};
  return {
    ...engineSettings,
    ai: {
      ...ai,
      model: background.codexModel || ai.model,
      reasoningEffort: background.reasoningEffort || ai.reasoningEffort
    },
    claudeModel: background.claudeModel || engineSettings.claudeModel,
    claudeReasoningEffort: background.reasoningEffort || engineSettings.claudeReasoningEffort
  };
}
