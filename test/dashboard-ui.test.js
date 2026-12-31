import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const resources = new URL("../modules/mac-client/Resources/", import.meta.url);
const html = readFileSync(new URL("client.html", resources), "utf8");
const javascript = readFileSync(new URL("client.js", resources), "utf8");
const personaScript = readFileSync(new URL("client-persona.js", resources), "utf8");
const allScripts = `${javascript}\n${personaScript}`;

function unique(values) {
  return [...new Set(values)];
}

function extractTranslations(source, prefix = "const translations = ", suffix = "\n\nconst app =") {
  const start = source.indexOf(prefix);
  const end = source.indexOf(suffix, start + prefix.length);
  assert.notEqual(start, -1, "client.js must declare translations");
  assert.notEqual(end, -1, "translations must be declared before app state");
  const expression = source.slice(start + prefix.length, end).replace(/;\s*$/, "");
  return vm.runInNewContext(`(${expression})`, Object.create(null), { timeout: 100 });
}

test("dashboard HTML has unique ids referenced by static client selectors", () => {
  const ids = [...html.matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)].map((match) => match[1]);
  const duplicateIds = unique(ids.filter((id, index) => ids.indexOf(id) !== index));
  assert.deepEqual(duplicateIds, [], `duplicate HTML ids: ${duplicateIds.join(", ")}`);
  const knownIds = new Set(ids);
  const referencedIds = unique([...allScripts.matchAll(/\$\(\s*["']#([^"']+)["']\s*\)/g)].map((match) => match[1]));
  const missingIds = referencedIds.filter((id) => !knownIds.has(id));
  assert.deepEqual(missingIds, [], `client.js references missing HTML ids: ${missingIds.join(", ")}`);
});

test("dashboard translations stay aligned and cover static i18n usage", () => {
  const base = extractTranslations(javascript);
  const persona = extractTranslations(personaScript, "const personaTranslations = ", "\n\nconst personaUi =");
  assert.deepEqual(Object.keys(persona.en).sort(), Object.keys(persona.zh).sort(), "persona translation keys must match");
  const shared = Object.keys(persona.zh).filter((key) => Object.hasOwn(base.zh, key));
  assert.deepEqual(shared, [], `persona translations must not override base keys: ${shared.join(", ")}`);
  const translations = { zh: { ...base.zh, ...persona.zh }, en: { ...base.en, ...persona.en } };
  const zhKeys = Object.keys(translations.zh || {}).sort();
  const enKeys = Object.keys(translations.en || {}).sort();
  assert.ok(zhKeys.length > 0, "Chinese translations must not be empty");
  assert.deepEqual(enKeys, zhKeys, "Chinese and English translation keys must match");
  const scriptKeys = [...allScripts.matchAll(/\bt\(\s*["']([^"']+)["']/g)].map((match) => match[1]);
  const markupKeys = [...html.matchAll(/\bdata-i18n(?:-[a-z-]+)?\s*=\s*["']([^"']+)["']/gi)].map((match) => match[1]);
  const availableKeys = new Set(zhKeys);
  const missingKeys = unique([...scriptKeys, ...markupKeys]).filter((key) => !availableKeys.has(key));
  assert.deepEqual(missingKeys, [], `missing translations for static keys: ${missingKeys.join(", ")}`);
});

test("dashboard keeps code and styles external so the strict CSP holds", () => {
  assert.doesNotMatch(html, /<style\b/i, "inline style blocks are not allowed");
  assert.doesNotMatch(html, /\sstyle\s*=/i, "inline style attributes are not allowed");
  // The CSP has no 'unsafe-inline' for styles, so generated markup must not rely on style attributes.
  assert.doesNotMatch(javascript, /\sstyle\s*=\s*["'`]/i, "generated markup must not use style attributes");
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length > 0, "dashboard must load its client script");
  for (const [, attributes, body] of scripts) {
    assert.match(attributes, /\bsrc\s*=\s*["'][^"']+["']/i, "scripts must use an external src");
    assert.equal(body.trim(), "", "inline script bodies are not allowed");
  }
});

function dashboardFunctions(names, context = {}) {
  const source = names.map((name) => {
    const start = javascript.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `missing dashboard function ${name}`);
    return javascript.slice(start, javascript.indexOf("\n}\n", start) + 2);
  }).join("\n");
  const { zh } = extractTranslations(javascript);
  return vm.runInNewContext(`${source}\n({${names.join(",")}})`, { t: (key) => zh[key], ...context }, { timeout: 100 });
}

test("channel search combines reply status with sender, group and readable message text", () => {
  const { filterChannelEvents } = dashboardFunctions(["filterChannelEvents", "displayQqText"]);
  const replied = { event: { senderName: "Ada", groupId: "123456", text: "[CQ:image,file=private.jpg]" }, reply: "已收到", decision: { ok: true } };
  const ignored = { event: { senderLabel: "小林", text: "Ada 在吗" } };
  const events = [replied, ignored];
  for (const term of [" ada ", "123456", "图片", "收到"]) {
    assert.deepEqual(filterChannelEvents(events, term, "replied"), [replied]);
  }
  assert.deepEqual(filterChannelEvents(events, "private.jpg", "all"), []);
  assert.deepEqual(filterChannelEvents(events, "小林", "ignored"), [ignored]);
  assert.deepEqual(filterChannelEvents(events, "Ada", "ignored"), [ignored]);
  assert.deepEqual(filterChannelEvents(events, "", "all"), events);
});

test("unified memory category counts and contents use the same search results", () => {
  const { unifiedCategories, filterMemoryEntries } = dashboardFunctions(["unifiedCategories", "filterMemoryEntries"], { app: { memoryQuery: "alpha" } });
  const entries = ["personProfile", "personSession", "dailyState", "note", "idea", "other"]
    .map((type) => ({ type, topic: "Alpha" }));
  const categories = unifiedCategories(filterMemoryEntries([...entries, { type: "idea", summary: "Beta" }]));
  const types = (key) => Array.from(categories.find((item) => item.key === key).items, (item) => item.type);
  assert.deepEqual(types("all"), entries.map((entry) => entry.type));
  assert.deepEqual(types("memoryPeople"), ["personProfile", "personSession"]);
  assert.deepEqual(types("notes"), ["dailyState", "note"]);
  assert.deepEqual(types("ideas"), ["idea"]);
  assert.deepEqual(types("todos"), []);
});

test("the overview includes Hub and stops reporting healthy services on disconnect", () => {
  const app = { connectionOk: null, maintenance: null };
  const nodes = { "#statusBanner": {}, "#statusTitle": {}, "#statusBody": {} };
  const { getServices, renderStatusBanner } = dashboardFunctions(["getServices", "getEngineState", "renderStatusBanner", "serviceName"], {
    app, getEngineInfo: () => ({ name: "Codex" }), $: (selector) => nodes[selector], t: (key) => key
  });
  const status = () => {
    renderStatusBanner();
    return nodes["#statusTitle"].textContent;
  };
  assert.equal(status(), "connecting");
  app.connectionOk = true;
  app.maintenance = { channels: { qq: true }, oneBot: { ok: true }, webLookup: { enabled: true } };
  assert.equal(status(), "systemReady");
  assert.deepEqual(Object.fromEntries(getServices().map(({ id, state }) => [id, state])), {
    hub: "ok", onebot: "ok", agent: "ok", qq: "ok", web: "ok"
  });
  app.maintenance.oneBot = { ok: false, starting: true };
  assert.equal(status(), "oneBotStarting");
  assert.deepEqual(Object.fromEntries(getServices().map(({ id, state }) => [id, state])), {
    hub: "ok", onebot: "pending", agent: "ok", qq: "pending", web: "ok"
  });
  app.maintenance.oneBot.starting = false;
  assert.equal(status(), "systemCritical");
  app.connectionOk = false;
  assert.equal(status(), "hubOffline");
  assert.equal(getServices().some(({ state }) => state === "ok"), false);
  app.connectionOk = true;
  app.maintenance = null;
  app.maintenanceError = "timeout";
  assert.equal(status(), "healthFailed");
});

test("dashboard shows raw QQ CQ codes as short readable tags", () => {
  const start = javascript.indexOf("function displayQqText");
  const end = javascript.indexOf("\nfunction ", start + 1);
  assert.notEqual(start, -1, "client.js must define displayQqText");
  const { zh } = extractTranslations(javascript);
  const displayQqText = vm.runInNewContext(`${javascript.slice(start, end)}; displayQqText`, { t: (key) => zh[key] ?? key }, { timeout: 100 });
  assert.equal(displayQqText("[CQ:image,file=a.jpg,sub_type=0,url=https://multimedia.nt.qq.com.cn/download?a=1&amp;b=2]"), zh.cqImage);
  assert.equal(displayQqText("[CQ:image,file=b.jpg,sub_type=1,summary=&#91;动画表情&#93;]"), zh.cqSticker);
  assert.equal(displayQqText("[CQ:reply,id=9][CQ:at,qq=12345,name=小明] 你好[CQ:face,id=14]"), `@小明 你好${zh.cqFace}`);
  assert.equal(displayQqText("[CQ:record,file=x.amr] 听听"), `${zh.cqVoice} 听听`);
  assert.equal(displayQqText("[CQ:unknown_kind,x=1]"), zh.cqOther);
  assert.equal(displayQqText("plain text [not a code]"), "plain text [not a code]");
});

test("inline settings edit on double-click or rapid taps, commit once, and respect text composition", () => {
  const listeners = {};
  const form = { dataset: {}, addEventListener: (type, run) => { listeners[type] = run; } };
  const field = {};
  const value = { matches: (selector) => selector === ".inline-value", closest: () => field, focus() {}, parentElement: field };
  const control = {
    tagName: "INPUT", value: "20", hidden: true, dataset: {}, validity: { valid: true }, parentElement: field,
    matches: () => false, focus() {}, select() {}, removeAttribute() {}, setAttribute() {}, reportValidity() {}
  };
  const writes = [];
  const { bindInlineSettings } = dashboardFunctions(["bindInlineSettings"], {
    inlineForms: new Map(), inlineStatus() {}, syncInlineValues() {},
    $: (selector) => selector === ".inline-value" ? value : control,
    commitSettings: () => writes.push(control.value)
  });
  bindInlineSettings(form, { ready: () => true });
  const send = (type, target, options) => listeners[type]({ type, target, preventDefault() {}, ...options });
  const key = (key, isComposing = false) => send("keydown", control, { key, isComposing });
  send("click", value, { detail: 1, timeStamp: 100 });
  send("click", value, { detail: 1, timeStamp: 900 });
  assert.equal(control.hidden, true);
  send("click", value, { detail: 1, timeStamp: 1100 });
  assert.equal(control.hidden, false);
  control.value = "30";
  key("Enter", true);
  assert.deepEqual(writes, []);
  key("Escape");
  send("focusout", control);
  assert.equal(control.value, "20");
  assert.deepEqual(writes, []);
  send("dblclick", value);
  control.value = "31";
  key("Enter");
  send("focusout", control);
  assert.deepEqual(writes, ["31"]);
  send("keydown", value, { key: "F2" });
  send("focusout", control);
  assert.deepEqual(writes, ["31"], "unchanged edits do not save");
  send("dblclick", value);
  control.validity.valid = false;
  control.value = "9999";
  key("Enter");
  assert.equal(control.hidden, false);
  control.validity.valid = true;
  control.value = "32";
  send("focusout", control);
  control.tagName = "TEXTAREA";
  send("dblclick", value);
  control.value = "a\nb";
  key("Enter");
  assert.equal(control.hidden, false);
  send("keydown", control, { key: "Enter", metaKey: true });
  assert.deepEqual(writes, ["31", "32", "a\nb"]);
});

test("autosave joins sync retries, serializes forms and defers an unfinished second edit", async () => {
  const { createSettingsQueue } = dashboardFunctions(["createSettingsQueue"], {
    inlineStatus: (form, state) => { form.state = state; }, syncInlineValues() {}
  });
  const enqueue = createSettingsQueue();
  const form = { dataset: {}, value: "first" };
  const other = { dataset: {} };
  const writes = [];
  let finish;
  const save = () => {
    writes.push(form.value);
    return new Promise((resolve) => { finish = resolve; });
  };
  const first = enqueue({ form, save }, true);
  assert.equal(enqueue({ form, save }), first);
  await Promise.resolve();
  assert.deepEqual(writes, ["first"]);
  const second = enqueue({ form, save }, true);
  assert.notEqual(second, first);
  assert.equal(enqueue({ form, save }, true), second);
  const third = enqueue({ form: other, save: () => { writes.push("other"); return false; } });
  form.value = "unfinished";
  form.dataset.editing = "1";
  finish(true);
  await Promise.all([first, second, third]);
  assert.deepEqual(writes, ["first", "other"]);
  assert.equal(other.state, "error");
  assert.equal(form.state, "dirty");
  assert.equal(form.dataset.queued, "1");
  delete form.dataset.editing;
  form.value = "complete";
  await enqueue({ form, save: () => { writes.push(form.value); return true; } });
  assert.deepEqual(writes, ["first", "other", "complete"]);
  assert.equal(form.state, "saved");
  assert.equal(form.dataset.queued, undefined);
});

test("save-and-sync saves dirty forms one at a time, keeps failures and still syncs", async () => {
  const start = javascript.indexOf("async function runSaveSync");
  const end = javascript.indexOf("\nfunction ", start + 1);
  assert.notEqual(start, -1, "client.js must define runSaveSync");
  const runSaveSync = vm.runInNewContext(`${javascript.slice(start, end)}; runSaveSync`, {}, { timeout: 100 });
  const order = [];
  let running = 0;
  const step = (label, outcome) => ({
    label,
    save: async () => {
      running += 1;
      assert.equal(running, 1, "saves must not overlap");
      order.push(label);
      await new Promise((resolve) => setImmediate(resolve));
      running -= 1;
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }
  });
  const result = await runSaveSync([step("bot", true), step("persona", false), step("ai", new Error("offline")), step("preset", true)], async () => {
    order.push("sync");
    return true;
  });
  assert.deepEqual(order, ["bot", "persona", "ai", "preset", "sync"]);
  assert.deepEqual({ ...result, failed: [...result.failed] }, { saved: 2, failed: ["persona", "ai"], synced: true });
  const empty = await runSaveSync([], async () => false);
  assert.deepEqual({ ...empty, failed: [...empty.failed] }, { saved: 0, failed: [], synced: false });
  const thrown = await runSaveSync([], async () => { throw new Error("offline"); });
  assert.equal(thrown.synced, false);
});

test("the top-bar refresh button saves unsaved settings before syncing", () => {
  assert.match(html, /id="refreshButton"[^>]*data-i18n-title="saveAndSync"/);
  assert.match(javascript, /\$\("#refreshButton"\)\.addEventListener\("click", \(\) => \{ void saveAndSync\(\); \}\)/);
  assert.match(personaScript, /pendingSaves: personaPendingSaves/);
  for (const name of ["savePersona", "saveInterestPreset", "saveAiSettings", "saveIdentity"]) {
    assert.match(personaScript, new RegExp(`async function ${name}\\(control, \\{ announce = true \\} = \\{\\}\\)`), `${name} must support quiet batch saves`);
  }
});

test("buttons with light text keep a solid background where color-mix is unsupported", () => {
  const css = readFileSync(new URL("client.css", resources), "utf8");
  const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
  const lightText = blocks.filter(({ selector, body }) => /\bcolor:\s*(var\(--on-accent\)|#fff\b)/.test(body) || /\.button\.(primary|danger)/.test(selector));
  assert.ok(lightText.some(({ selector }) => selector === ".button.primary"), "the primary button rule must be checked");
  for (const { selector, body } of lightText) {
    const backgrounds = [...body.matchAll(/(?:^|;|\s)background:\s*([^;]+)/g)].map((match) => match[1]);
    const firstMixed = backgrounds.findIndex((value) => value.includes("color-mix("));
    if (firstMixed === -1) continue;
    assert.ok(backgrounds.slice(0, firstMixed).some((value) => !value.includes("color-mix(")), `${selector} needs a plain background before its color-mix background`);
  }
});

test("interest triggers keep drafts through polling and only clear them after a successful save", async () => {
  const script = personaScript.slice(personaScript.indexOf("function renderWakeWords("), personaScript.indexOf("function renderInterestPreset("));
  const nodes = Object.fromEntries(["wakeNicknameLabel", "wakeActiveWords", "wakeFollowNickname", "wakeCustom", "wakeIgnored", "wakeWordsStatus", "wakeWordsForm"].map((id) => [id, { dataset: {}, disabled: false }]));
  nodes.wakeWordsForm.elements = [nodes.wakeCustom, nodes.wakeIgnored, nodes.wakeFollowNickname];
  const summary = { account: { nickname: "小星" }, persona: { interestKeywords: ["小星"] },
    wakeWords: { followNickname: true, custom: [], ignored: [] } };
  const app = { state: { qq: { selfPersona: summary } }, busyKeys: new Set() };
  const personaUi = { wakeWordsDirty: false };
  let posted;
  let fail = true;
  const context = {
    app, personaUi, $: (id) => nodes[id.slice(1)], t: (key, values) => values?.name || key,
    setHtml: (node, value) => { node.html = value; }, escapeHtml: String, updateSaveSyncButton() {},
    mutate: (action) => action(), renderState: () => context.renderWakeWords(),
    api: (path, options) => {
      posted = { path, body: JSON.parse(options.body) };
      if (fail) throw new Error("offline");
      summary.wakeWords = posted.body;
      return app.state;
    }
  };
  vm.runInNewContext(script, context, { timeout: 100 });
  context.renderWakeWords();
  assert.equal(nodes.wakeFollowNickname.checked, true);
  assert.equal(nodes.wakeNicknameLabel.textContent, "小星");
  nodes.wakeWordsForm.dataset.editing = "1";
  nodes.wakeCustom.value = "正在输入";
  context.renderWakeWords();
  assert.equal(nodes.wakeCustom.value, "正在输入");
  delete nodes.wakeWordsForm.dataset.editing;
  nodes.wakeFollowNickname.checked = false;
  nodes.wakeCustom.value = " 星星 \n小月";
  nodes.wakeIgnored.value = "音乐";
  personaUi.wakeWordsDirty = true;
  summary.account.nickname = "小太阳";
  context.renderWakeWords();
  assert.equal(nodes.wakeNicknameLabel.textContent, "小太阳");
  assert.equal(await context.saveWakeWords(), false);
  assert.equal(personaUi.wakeWordsDirty, true);
  assert.equal(nodes.wakeCustom.disabled, false);
  fail = false;
  assert.equal(await context.saveWakeWords(), true);
  assert.deepEqual(posted, { path: "/api/qq/interest-keywords", body: {
    followNickname: false, custom: ["星星", "小月"], ignored: ["音乐"]
  } });
  assert.equal(personaUi.wakeWordsDirty, false);
  assert.equal(nodes.wakeCustom.value, "星星\n小月");
});

test("the main-model card puts the active engine's group first and saves Claude settings", async () => {
  const pick = (name) => {
    const start = personaScript.indexOf(`function ${name}(`);
    const asyncStart = personaScript.lastIndexOf("async ", start) === start - 6 ? start - 6 : start;
    const end = personaScript.indexOf("\n}\n", start);
    assert.notEqual(start, -1, `client-persona.js must define ${name}`);
    return personaScript.slice(asyncStart, end + 2);
  };
  const focused = [];
  const element = (id) => ({ id, textContent: "", className: "", innerHTML: "", value: "", hidden: false, dataset: {}, focus() { focused.push(id); } });
  const nodes = Object.fromEntries([
    "aiSettingsHint", "aiClaudeBadge", "aiCodexBadge", "aiClaudeNote", "aiCodexNote", "aiClaudeModel", "aiClaudeModelCustom",
    "aiClaudeModelCustomField", "aiClaudeEffort", "aiModel", "aiEffort", "aiServiceTier", "aiSummary", "aiPersonality",
    "aiRoutingEnabled", "aiRoutingClaudeModel", "aiRoutingCustomField", "aiRoutingCustom", "aiRoutingCodexModel", "aiRoutingEffort",
    "aiBackgroundClaudeModel", "aiBackgroundCodexModel", "aiBackgroundEffort"
  ].map((id) => [id, element(id)]));
  const claudeGroup = element("aiClaudeGroup");
  const codexGroup = element("aiCodexGroup");
  const actions = element("actions");
  const form = {
    ...element("aiSettingsForm"),
    children: [claudeGroup, codexGroup, actions],
    contains: () => false,
    get firstElementChild() { return this.children[0]; },
    insertBefore(node, reference) {
      if (reference === node) return;
      this.children = this.children.filter((child) => child !== node);
      const index = reference ? this.children.indexOf(reference) : this.children.length;
      this.children.splice(index < 0 ? this.children.length : index, 0, node);
    }
  };
  for (const group of [claudeGroup, codexGroup, actions]) {
    Object.defineProperty(group, "nextElementSibling", { get: () => form.children[form.children.indexOf(group) + 1] || null });
  }
  Object.assign(nodes, { aiSettingsForm: form, aiClaudeGroup: claudeGroup, aiCodexGroup: codexGroup });
  const translations = { aiActiveEngine: "当前引擎", aiStandbyEngine: "未使用", aiClaudeActiveNote: "claude-active {model}", aiCodexDrawingNote: "codex-draws", aiClaudeStandbyNote: "claude-standby", aiCodexActiveNote: "", claudeEffortFollow: "跟随 Codex（{effort}）", aiSettingsHint: "hint", backgroundFollowModel: "跟随回复模型（{model}）", backgroundFollowEffort: "跟随回复（{effort}）" };
  const posted = [];
  const context = {
    $: (selector) => nodes[selector.slice(1)],
    t: (key, values = {}) => String(translations[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => values[name] ?? ""),
    escapeHtml: (value) => String(value),
    document: { activeElement: null },
    personaUi: {},
    showToast: (message) => posted.push({ toast: message }),
    api: async (path, options) => { posted.push({ path, body: JSON.parse(options.body) }); return {}; },
    mutate: async (run) => run(),
    renderAdminSettings: () => {},
    refreshState: async () => {},
    refreshMaintenance: async () => {}
  };
  vm.runInNewContext(
    [pick("renderAiSettingsForm"), pick("renderClaudeSettingsFields"), pick("renderTierSettingsFields"), pick("fillAiModelDependents"), pick("saveAiSettings"),
      "this.render = renderAiSettingsForm; this.save = saveAiSettings;"].join("\n"),
    context,
    { timeout: 100 }
  );
  const admin = {
    agent: { engine: "claude", drawing: "codex", modelCatalog: false },
    ai: { model: "gpt-x", reasoningEffort: "high", reasoningSummary: "auto", personality: "none", serviceTier: "" },
    claude: {
      model: "sonnet",
      reasoningEffort: "",
      suggestions: ["fable", "opus", "sonnet", "haiku", "claude-opus-5-5"],
      aliases: ["fable", "opus", "sonnet", "haiku"],
      efforts: ["low", "high"],
      defaultModel: "opus"
    },
    routing: { enabled: true, claudeModel: "sonnet[1m]", codexModel: "gpt-mini", reasoningEffort: "low" },
    background: { codexModel: "", claudeModel: "claude-sonnet-4-5", reasoningEffort: "medium", efforts: ["low", "medium", "high", "xhigh"] },
    models: []
  };
  context.personaUi.admin = admin;
  context.render(admin);
  assert.deepEqual(form.children.map((child) => child.id), ["aiClaudeGroup", "aiCodexGroup", "actions"]);
  assert.equal(nodes.aiClaudeBadge.textContent, "当前引擎");
  assert.equal(nodes.aiClaudeBadge.className, "badge ok");
  assert.equal(nodes.aiCodexBadge.textContent, "未使用");
  assert.equal(nodes.aiClaudeNote.textContent, "claude-active opus");
  assert.equal(nodes.aiCodexNote.textContent, "codex-draws");
  // Every model is a real option whatever is saved (a datalist hid all but
  // the saved one), grouped as aliases and pinned versions, then "custom".
  assert.equal(nodes.aiClaudeModel.value, "sonnet");
  const options = [...nodes.aiClaudeModel.innerHTML.matchAll(/<option value="([^"]*)">/g)].map((match) => match[1]);
  assert.deepEqual(options, ["fable", "opus", "sonnet", "haiku", "claude-opus-5-5", ""]);
  assert.match(nodes.aiClaudeModel.innerHTML, /<optgroup label="claudeModelAliases">(?:(?!<\/optgroup>).)*value="fable"/);
  assert.match(nodes.aiClaudeModel.innerHTML, /<optgroup label="claudeModelPinned"><option value="claude-opus-5-5">/);
  assert.equal(nodes.aiClaudeModelCustomField.hidden, true);
  assert.match(nodes.aiClaudeEffort.innerHTML, /跟随 Codex（high）/);
  assert.equal(nodes.aiClaudeEffort.value, "");

  // Background tasks: empty follows the reply settings; a saved model the
  // list does not offer stays selectable.
  assert.match(nodes.aiBackgroundClaudeModel.innerHTML, /<option value="">跟随回复模型（sonnet）<\/option>/);
  assert.equal(nodes.aiBackgroundClaudeModel.value, "claude-sonnet-4-5");
  assert.match(nodes.aiBackgroundClaudeModel.innerHTML, /value="claude-sonnet-4-5"/);
  assert.match(nodes.aiBackgroundCodexModel.innerHTML, /跟随回复模型（gpt-x）/);
  assert.equal(nodes.aiBackgroundCodexModel.value, "");
  assert.match(nodes.aiBackgroundEffort.innerHTML, /跟随回复（high）/);
  assert.equal(nodes.aiBackgroundEffort.value, "medium");

  assert.equal(nodes.aiRoutingEnabled.checked, true);
  assert.equal(nodes.aiRoutingClaudeModel.value, "sonnet[1m]");
  assert.match(nodes.aiRoutingClaudeModel.innerHTML, /value="__custom"/);
  assert.match(nodes.aiRoutingCodexModel.innerHTML, /value="gpt-mini"/);
  assert.equal(nodes.aiRoutingEffort.value, "low");
  nodes.aiRoutingEnabled.checked = false;
  nodes.aiRoutingClaudeModel.value = "__custom";
  nodes.aiRoutingCustom.value = " claude-example ";
  nodes.aiClaudeModel.value = "haiku";
  nodes.aiClaudeEffort.value = "low";
  nodes.aiBackgroundClaudeModel.value = "haiku";
  nodes.aiBackgroundEffort.value = "";
  await context.save(null, { announce: false });
  assert.deepEqual(posted.at(-1).body.claude, { model: "haiku", reasoningEffort: "low" });
  assert.deepEqual(posted.at(-1).body.routing, { enabled: false, claudeModel: "claude-example", codexModel: "gpt-mini", reasoningEffort: "low" });
  assert.deepEqual(posted.at(-1).body.background, { claudeModel: "haiku", codexModel: "", reasoningEffort: "" });
  assert.equal(posted.at(-1).body.model, "gpt-x");
  // "Custom" (the empty value) saves the typed name.
  nodes.aiClaudeModel.value = "";
  nodes.aiClaudeModelCustom.value = " opus[1m] ";
  await context.save(null, { announce: false });
  assert.deepEqual(posted.at(-1).body.claude, { model: "opus[1m]", reasoningEffort: "low" });
  nodes.aiClaudeModelCustom.value = "bad model";
  assert.equal(await context.save(null, { announce: false }), false);
  assert.ok(posted.at(-1).toast);
  assert.equal(focused.at(-1), "aiClaudeModelCustom");

  // A saved model outside the list opens as "custom" with its name filled in.
  context.render({ ...admin, claude: { ...admin.claude, model: "claude-opus-4-5" } });
  assert.equal(nodes.aiClaudeModel.value, "");
  assert.equal(nodes.aiClaudeModelCustom.value, "claude-opus-4-5");
  assert.equal(nodes.aiClaudeModelCustomField.hidden, false);

  // With Codex answering, its group leads and Claude says when it is used.
  context.render({ ...admin, agent: { engine: "codex", drawing: "native", modelCatalog: true } });
  assert.deepEqual(form.children.map((child) => child.id), ["aiCodexGroup", "aiClaudeGroup", "actions"]);
  assert.equal(nodes.aiCodexBadge.textContent, "当前引擎");
  assert.equal(nodes.aiClaudeNote.textContent, "claude-standby");
});

test("the judge model picker lists every model for the provider and keeps custom names", () => {
  const pick = (name) => {
    const start = personaScript.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `client-persona.js must define ${name}`);
    return personaScript.slice(start, personaScript.indexOf("\n}\n", start) + 2);
  };
  const focused = [];
  const element = (id) => ({ id, innerHTML: "", value: "", hidden: false, focus() { focused.push(id); } });
  const nodes = Object.fromEntries(["botJudgeModelPick", "botJudgeModel", "botJudgeModelCustomField", "botJudgeEffort", "botJudgeProvider"]
    .map((id) => [id, element(id)]));
  const context = {
    $: (selector) => nodes[selector.slice(1)],
    t: (key) => key,
    escapeHtml: (value) => String(value),
    app: { state: { qq: { interestSettings: { providers: [{ id: "openrouter", defaultModel: "openrouter/free" }] } } } },
    personaUi: { interestModels: { claudeModels: ["fable", "opus", "sonnet", "haiku", "claude-haiku-5-5"], codexModels: [{ model: "gpt-x", isDefault: true }] } }
  };
  vm.runInNewContext(
    [pick("personaFillModelOptions"), pick("pickJudgeModel"), pick("syncJudgeEffortOptions"),
      "this.fill = personaFillModelOptions; this.choose = pickJudgeModel;"].join("\n"),
    context,
    { timeout: 100 }
  );
  const options = () => [...nodes.botJudgeModelPick.innerHTML.matchAll(/<option value="([^"]*)">/g)].map((match) => match[1]);

  // A saved "haiku" no longer hides the other Claude models.
  nodes.botJudgeProvider.value = "claude";
  nodes.botJudgeModel.value = "haiku";
  context.fill("claude");
  assert.deepEqual(options(), ["fable", "opus", "sonnet", "haiku", "claude-haiku-5-5", ""]);
  assert.equal(nodes.botJudgeModelPick.value, "haiku");
  assert.equal(nodes.botJudgeModelCustomField.hidden, true);

  // Picking a listed model writes the saved value; "custom" opens the box.
  nodes.botJudgeModelPick.value = "sonnet";
  context.choose();
  assert.equal(nodes.botJudgeModel.value, "sonnet");
  nodes.botJudgeModelPick.value = "";
  context.choose();
  assert.equal(nodes.botJudgeModel.value, "sonnet");
  assert.equal(nodes.botJudgeModelCustomField.hidden, false);
  assert.equal(focused.at(-1), "botJudgeModel");

  // Any other name (an OpenRouter model, say) shows as custom.
  nodes.botJudgeProvider.value = "openrouter";
  nodes.botJudgeModel.value = "vendor/some-model";
  context.fill("openrouter");
  assert.deepEqual(options(), ["openrouter/free", ""]);
  assert.equal(nodes.botJudgeModelPick.value, "");
  assert.equal(nodes.botJudgeModelCustomField.hidden, false);
  nodes.botJudgeProvider.value = "codex";
  nodes.botJudgeModel.value = "default";
  context.fill("codex");
  assert.deepEqual(options(), ["default", "gpt-x", ""]);
  assert.equal(nodes.botJudgeModelPick.value, "default");
});
