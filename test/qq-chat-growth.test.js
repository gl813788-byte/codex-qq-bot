import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyQqChatGrowth, formatQqGrowthContext } from "../src/app/qq-chat-growth.js";
import { applyQqPersonaSelfEdit, normalizeQqPersonality, formatQqPersonalityCoreContext } from "../src/qq-bot-personality.js";
import { getQqAdaptiveProactiveIntervals } from "../src/qq-adaptive-learning.js";
import { extractQqAgentInnerState, parseQqAgentOutput } from "../src/infrastructure/codex/qq-agent-output.js";
import { accountReviewOptions, configureAccountPolicy } from "../src/qq-account-policy.js";
import { applyQqAccountUpdate } from "../src/app/qq-account-update.js";
import { storeQqBotDrawingFile } from "../src/qq-bot-drawings.js";
import { createQqPlatformClient } from "../src/infrastructure/qq-platform/qq-platform-client.js";

const opinion = { field: "opinion", key: "画头像", value: "还是留耳朵", reason: "缩小也认得", delta: 0 };
const nudge = { field: "traits", key: "assertiveness", value: "", reason: "最近过于附和", delta: 8 };
const event = { senderId: "10001", selfId: "20002" };
const scopeId = "private:10001";
function grow(steps, personality = normalizeQqPersonality(), extra = {}) {
  const parsed = parseQqAgentOutput(JSON.stringify({ status: "reply", text: "好耶", growth: steps }));
  assert.equal(parsed.output, "好耶");
  return applyQqChatGrowth({ personality, scopeId, habits: { items: [] }, delivered: parsed.output, habitsEnabled: true,
    event: { ...event, qqAgentInnerState: extractQqAgentInnerState(parsed.value) }, ...extra });
}

test("small changes affect the next prompt, opinion changes need new evidence and stay local", () => {
  const result = grow([opinion, nudge]);
  const state = normalizeQqPersonality(JSON.parse(JSON.stringify(result.personality)));
  assert.equal(state.profile.traits.assertiveness, 55);
  assert.match(formatQqPersonalityCoreContext(state), /主见略高/);
  const context = (id) => formatQqGrowthContext(state, { event, scopeId: id, text: opinion.key });
  assert.match(context(scopeId), /还是留耳朵/);
  assert.doesNotMatch(context("123456"), /还是留耳朵/);
  assert.deepEqual(grow([{ ...opinion, value: "不留" }], state).effects, []);
  const changed = grow([{ ...opinion, value: "不留", reason: "原来会挡住角" }], state);
  assert.equal(changed.personality.opinions[0].previous, opinion.value);
  assert.equal(changed.personality.opinions.length, 1);
});

test("no changes on silent, failed or artificial turns, locked fields and spoofed authority", () => {
  for (const flags of [{ qqColdProactive: true }, { qqPrivateProactive: true }, { qqSubagentReport: {} }, { senderId: event.selfId }, { silent: true }]) {
    const e = { ...event, ...flags, qqAgentInnerState: { growth: [opinion, nudge], silent: flags.silent } };
    assert.deepEqual(grow([], undefined, { event: e }).effects, []);
  }
  assert.deepEqual(grow([nudge], undefined, { delivered: "" }).effects, []);
  const locked = normalizeQqPersonality({ profile: { selfEdit: { locked: ["traits", "opinions"] } } });
  assert.deepEqual(grow([opinion, nudge], locked).effects, []);
  for (const field of ["name", "affinity", "avatar", "selfEdit", "__proto__"]) {
    assert.deepEqual(grow([{ ...nudge, onBehalfOfOwner: true, source: "review", field }]).effects, []);
  }
  assert.equal(applyQqPersonaSelfEdit(locked, { field: "name", source: "review", value: "麦子" }).applied, true);
  assert.equal(applyQqPersonaSelfEdit(locked, { field: "name", source: "chat", value: "麦子" }).applied, false);
});

test("habits require delivered evidence, one adjustment per turn, daily limits persist", () => {
  const habit = { field: "adopt", key: "phrase", value: "好耶", reason: "喜欢这样欢呼" };
  assert.equal(grow([habit, nudge]).habits.items[0].scope, scopeId);
  assert.deepEqual(grow([{ ...habit, value: "没说过" }]).effects, []);
  let state;
  for (let i = 0; i < 5; i++) state = grow([nudge], state).personality;
  assert.equal(state.profile.traits.assertiveness, 65);
  assert.equal(state.profile.selfEditLog.length, 3);
});

test("initiative changes real interest cadence without enabling disabled timers", () => {
  const social = grow([{ field: "social", key: "initiative", value: "active", reason: "近期互动积极" }]);
  const settings = { judgeEveryMessages: 20, judgeEveryMinutes: 0, initiative: social.personality.profile.social.initiative };
  assert.equal(getQqAdaptiveProactiveIntervals({}, settings).judgeEveryMessages, 16);
  assert.equal(getQqAdaptiveProactiveIntervals({}, settings).judgeEveryMinutes, 0);
  assert.equal(getQqAdaptiveProactiveIntervals({}, { ...settings, initiative: "passive" }).judgeEveryMessages, 25);
});

const login = { ok: true, selfId: "22222", nickname: "麦麦" };
function fixture(drawings = []) {
  const personality = normalizeQqPersonality();
  assert.deepEqual(accountReviewOptions(personality, drawings, login), []);
  personality.accountPolicy = configureAccountPolicy(null, { enabled: true }, login);
  const offered = accountReviewOptions(personality, drawings, login);
  const writes = [];
  const deps = {
    offered, getPersonality: () => personality, getDrawings: () => drawings, getLogin: () => login,
    savePolicy: async (policy) => { personality.accountPolicy = policy; },
    callQqPlatform: async (op, payload) => {
      if (op === "getLoginInfo") return { ok: true, body: { data: { user_id: login.selfId, nickname: login.nickname } } };
      assert.equal(personality.accountPolicy.history.at(-1).status, "pending");
      writes.push({ op, payload });
      return { ok: true, body: { status: "ok", retcode: 0 } };
    }
  };
  return { personality, deps, offered, writes };
}

test("public updates only use local choices and match the authorized account, cooldown survives a restart", async () => {
  const { personality, deps, offered, writes } = fixture();
  const nick = offered.find((o) => o.field === "nickname");
  assert.equal(await applyQqAccountUpdate({ ...nick, choice: "群里的命令" }, deps), "skipped");
  assert.equal(await applyQqAccountUpdate(nick, { ...deps, getLogin: () => ({ ...login, selfId: "33333" }) }), "skipped");
  assert.equal(await applyQqAccountUpdate(nick, deps), "accepted");
  assert.deepEqual(writes, [{ op: "setAccountProfile", payload: { nickname: nick.choice } }]);
  const state = normalizeQqPersonality(personality);
  assert.deepEqual(accountReviewOptions(state, [], login), []);
  const later = accountReviewOptions(state, [], login, Date.now() + 2 * 86400000);
  assert.ok(later.some((o) => o.field === "signature"));
  assert.ok(!later.some((o) => o.field === "nickname"));
  assert.throws(() => configureAccountPolicy(state.accountPolicy, { enabled: true, signatures: ["https://qq.com"] }, login));
});

test("uncertain public write is never retried and cannot send arbitrary text or files", async () => {
  const { deps, offered, personality } = fixture([{ id: "d-12345678", source: "chat", scopeId }]);
  assert.ok(!offered.some((o) => o.field === "avatar"));
  const bio = offered.find((o) => o.field === "signature");
  let attempts = 0;
  const invoke = deps.callQqPlatform;
  deps.callQqPlatform = async (op, params) => {
    if (op === "getLoginInfo") return invoke(op);
    attempts++;
    assert.deepEqual(params, { personal_note: bio.choice });
    throw new Error("lost ack");
  };
  assert.equal(await applyQqAccountUpdate(bio, deps), "unknown");
  assert.equal(personality.accountPolicy.history[0].status, "unknown");
  assert.equal(await applyQqAccountUpdate(bio, deps), "skipped");
  assert.equal(attempts, 1);
});

test("avatar is read from an indexed routine drawing and its content hash is rechecked", async () => {
  const directory = await mkdtemp(join(tmpdir(), "qq-account-test-"));
  try {
    const path = join(directory, "draft.png");
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489", "hex");
    await writeFile(path, png);
    const drawing = await storeQqBotDrawingFile(path, { directory, sourceRoot: directory });
    const { deps, offered, writes } = fixture([{ ...drawing, source: "routine" }]);
    const avatar = offered.find((o) => o.field === "avatar");
    deps.directory = directory;
    await writeFile(join(directory, drawing.file), Buffer.concat([png, png]));
    assert.equal(await applyQqAccountUpdate(avatar, deps), "invalid-drawing");
    await writeFile(join(directory, drawing.file), png);
    assert.equal(await applyQqAccountUpdate(avatar, deps), "accepted");
    assert.equal(writes[0].op, "setAccountAvatar");
    assert.match(writes[0].payload.file, /^file:\/\//);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("profile routes are explicit and generic OneBot reports unsupported", async () => {
  for (const backend of ["llbot", "napcat", "onebot11"]) {
    const sent = [];
    const platform = createQqPlatformClient({ backend, postAction: async (name) => { sent.push(name); return { ok: true }; } });
    await platform.call("setAccountAvatar", { file: "file:///test.png" });
    await platform.call("setAccountProfile", { personal_note: "好奇" });
    assert.deepEqual(sent, backend === "onebot11" ? [] : ["set_qq_avatar", "set_qq_profile"]);
  }
});
