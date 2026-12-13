import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_BACKGROUND_DEFAULT_REASONING_EFFORT,
  applyAgentBackgroundSettingsPatch,
  normalizeAgentBackgroundSettings,
  normalizeAgentRoutingSettings,
  selectAgentTierSettings
} from "../src/infrastructure/agent/agent-background-settings.js";

test("background settings default to the reply models at medium effort", () => {
  assert.deepEqual(normalizeAgentBackgroundSettings(null), { codexModel: "", claudeModel: "", reasoningEffort: AGENT_BACKGROUND_DEFAULT_REASONING_EFFORT });
  assert.deepEqual(normalizeAgentBackgroundSettings({ claudeModel: " sonnet ", reasoningEffort: "LOW" }), { codexModel: "", claudeModel: "sonnet", reasoningEffort: "low" });
  // "" is a saved choice (follow the reply effort), not a missing value.
  assert.equal(normalizeAgentBackgroundSettings({ reasoningEffort: "" }).reasoningEffort, "");
  // Invalid saved fields keep the defaults instead of breaking a turn.
  assert.deepEqual(
    normalizeAgentBackgroundSettings({ codexModel: "bad model", claudeModel: "-x", reasoningEffort: "turbo" }, { codexModel: "gpt-mini", reasoningEffort: "low" }),
    { codexModel: "gpt-mini", claudeModel: "", reasoningEffort: "low" }
  );
});

test("a dashboard patch changes only the fields present and refuses invalid values", () => {
  const current = { codexModel: "", claudeModel: "", reasoningEffort: "medium" };
  assert.deepEqual(applyAgentBackgroundSettingsPatch({ claudeModel: "haiku" }, current), { codexModel: "", claudeModel: "haiku", reasoningEffort: "medium" });
  assert.deepEqual(applyAgentBackgroundSettingsPatch({ reasoningEffort: "" }, current).reasoningEffort, "");
  assert.throws(() => applyAgentBackgroundSettingsPatch({ reasoningEffort: "max" }, current), RangeError);
  assert.throws(() => applyAgentBackgroundSettingsPatch({ claudeModel: "two words" }, current), RangeError);
  assert.throws(() => applyAgentBackgroundSettingsPatch([], current), TypeError);
  const codexModels = [{ model: "gpt-mini" }, { model: "gpt-big" }];
  assert.equal(applyAgentBackgroundSettingsPatch({ codexModel: "gpt-mini" }, current, { codexModels }).codexModel, "gpt-mini");
  assert.equal(applyAgentBackgroundSettingsPatch({ codexModel: "" }, current, { codexModels }).codexModel, "");
  assert.throws(() => applyAgentBackgroundSettingsPatch({ codexModel: "gpt-unknown" }, current, { codexModels }), /model list/);
  // Without a catalog any well-formed id is kept.
  assert.equal(applyAgentBackgroundSettingsPatch({ codexModel: "gpt-unknown" }, current).codexModel, "gpt-unknown");
});

test("only background turns use the background tier, field by field", () => {
  const settings = {
    ai: { model: "gpt-big", reasoningEffort: "high", reasoningSummary: "auto" },
    claudeModel: "opus",
    claudeReasoningEffort: "high",
    background: { codexModel: "", claudeModel: "sonnet", reasoningEffort: "medium" }
  };
  assert.equal(selectAgentTierSettings(settings, "main"), settings);
  const background = selectAgentTierSettings(settings, "background");
  assert.deepEqual(background.ai, { model: "gpt-big", reasoningEffort: "medium", reasoningSummary: "auto" });
  assert.equal(background.claudeModel, "sonnet");
  assert.equal(background.claudeReasoningEffort, "medium");
  // Empty fields follow the reply settings.
  const following = selectAgentTierSettings({ ...settings, background: { codexModel: "", claudeModel: "", reasoningEffort: "" } }, "background");
  assert.deepEqual([following.ai.model, following.ai.reasoningEffort, following.claudeModel, following.claudeReasoningEffort], ["gpt-big", "high", "opus", "high"]);
  // Settings saved before the tier existed get the medium default.
  assert.equal(selectAgentTierSettings({ ...settings, background: undefined }, "background").claudeReasoningEffort, "medium");
});

test("routing defaults off, ignores malformed saved fields and follows main field by field", () => {
  const routing = normalizeAgentRoutingSettings({ enabled: "false", claudeModel: "-invalid", reasoningEffort: "bad" });
  assert.deepEqual(routing, { enabled: false, claudeModel: "", codexModel: "", reasoningEffort: "medium" });
  const settings = { ai: { model: "gpt-big", reasoningEffort: "high", routing }, claudeModel: "opus", claudeReasoningEffort: "high" };
  assert.equal(selectAgentTierSettings(settings, "casual"), settings);
  settings.ai.routing = normalizeAgentRoutingSettings({ enabled: true, claudeModel: " sonnet ", reasoningEffort: "" });
  const chat = selectAgentTierSettings(settings, "casual");
  assert.equal(chat.claudeModel, "sonnet");
  assert.equal(chat.claudeReasoningEffort, "high");
  assert.equal(chat.ai.model, "gpt-big");
  assert.equal(chat.ai.reasoningEffort, "high");
});
