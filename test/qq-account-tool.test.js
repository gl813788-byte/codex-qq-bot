import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { canRequestQqAccountUpdate, executeQqAccountTool } from "../src/app/qq-account-tool.js";
import { accountReviewOptions, configureAccountPolicy, normalizeAccountPolicy } from "../src/qq-account-policy.js";
import { normalizeQqPersonality } from "../src/qq-bot-personality.js";
import { storeQqBotDrawingFile } from "../src/qq-bot-drawings.js";
import { buildQqNativeToolSpecs, createQqNativeToolDispatcher } from "../src/infrastructure/codex/qq-native-tools.js";
import { formatQqMainModelInstructions } from "../src/qq-main-prompt.js";
import { buildQqFileAgentTurn } from "../src/app/qq-file-agent-turn.js";

const login = { ok: true, selfId: "22222", nickname: "旧名字" };
const owner = { isOwner: true, ownerSourceTrusted: true, senderId: "11111", selfId: login.selfId, type: "group_at", groupId: "33333" };
const nick = { action: "nickname", value: "小龙" };
const bio = { action: "signature", value: "今天去看海" };
const avatar = (value) => ({ action: "avatar", value });
const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489", "hex");

function fixture(overrides = {}) {
  const event = { ...owner, ...overrides };
  const state = normalizeQqPersonality();
  state.accountPolicy = configureAccountPolicy(null, { enabled: false, ownerEnabled: true }, login);
  const writes = [];
  const deps = {
    event, scopeId: event.groupId || "private:" + event.senderId, getLogin: () => login, getDrawings: () => [],
    getPersonality: () => state, isActive: () => true, supports: () => true,
    savePolicy: async (policy) => { state.accountPolicy = policy; },
    callQqPlatform: async (op, params) => {
      if (op === "getLoginInfo") return { ok: true, body: { data: { user_id: login.selfId, nickname: login.nickname } } };
      writes.push({ op, params, reservation: state.accountPolicy.history.at(-1)?.status });
      return { ok: true, body: { status: "ok", retcode: 0 } };
    }
  };
  return { deps, state, writes, run: (args) => executeQqAccountTool(args, deps) };
}

test("direct edits are a separate local opt-in bound to the current login", () => {
  const old = configureAccountPolicy(null, { enabled: true }, login);
  assert.equal(old.ownerEnabled, false);
  assert.equal(normalizeAccountPolicy({ ...old, ownerEnabled: "true" }).ownerEnabled, false);
  const manual = configureAccountPolicy(old, { enabled: false, ownerEnabled: true }, login);
  assert.deepEqual(manual.nicknames, old.nicknames);
  assert.equal(manual.enabled, false);
  assert.equal(manual.ownerEnabled, true);
  assert.deepEqual(accountReviewOptions({ ...normalizeQqPersonality(), accountPolicy: manual }, [], login), []);
  assert.throws(() => configureAccountPolicy(manual, { enabled: true }, { ...login, selfId: "44444" }));
  assert.throws(() => configureAccountPolicy(old, { enabled: false, ownerEnabled: "yes" }, login));
  assert.equal(configureAccountPolicy(manual, { enabled: false, ownerEnabled: false }, null).ownerEnabled, false);
});

test("only a trusted owner can use this tool on a live direct turn", async () => {
  const available = (options) => buildQqNativeToolSpecs(options).find((ns) => ns.name === "qq_self")?.tools.some((t) => t.name === "account");
  assert.ok(available({ isOwner: true, canUpdateAccount: canRequestQqAccountUpdate(owner) }));
  assert.ok(!available({ isOwner: true })); // shared privileged catalog, also used for admins
  assert.ok(!available({ canUpdateAccount: true }));
  assert.match(formatQqMainModelInstructions({ isOwner: true }), /qq_self\.account.*角色名/);
  assert.doesNotMatch(formatQqMainModelInstructions({ isAdministrator: true }), /qq_self\.account/);
  const taskWorkspace = { root: "/task", inputDir: "/task/input", outputDir: "/task/output" };
  assert.match(buildQqFileAgentTurn({ isOwner: true, taskWorkspace }).developerInstructions, /qq_self\.account/);
  assert.doesNotMatch(buildQqFileAgentTurn({ isAdministrator: true, taskWorkspace }).developerInstructions, /qq_self\.account/);
  for (const flags of [{ isOwner: false }, { isBotAdmin: true, isOwner: false }, { ownerSourceTrusted: false },
    { qqColdProactive: true }, { qqPrivateProactive: true }, { proactiveDecision: { proactive: true } }, { qqBackgroundTurn: {} },
    { qqSubagentReport: {} }, { senderId: login.selfId }, { qqCrossSessionScopeId: "44444" }, { type: "group_poke" },
    { queuedEvents: [{ senderId: "55555" }] }, { qqReplyTargetCandidates: [{ senderId: "55555" }] }, { selfId: "44444" }]) {
    const { run, writes } = fixture(flags);
    assert.equal((await run({ ...nick, isOwner: true, onBehalfOfOwner: true })).ok, false);
    assert.deepEqual(writes, []);
  }
});

test("a private owner request uses the original conversation, deduplicates calls and serializes distinct fields", async () => {
  const { deps, state, writes, run } = fixture({ type: "private_message", groupId: null });
  const activity = [];
  const dispatch = createQqNativeToolDispatcher({
    event: deps.event,
    executeCommand: () => assert.fail("must use structured dispatch"),
    executeStructured: async (call, bound) => {
      if (call.namespace === "qq_session") return { ok: true, scopeEvent: { ...owner, isOwner: false } };
      assert.equal(bound, deps.event);
      return run(call.arguments);
    },
    onToolEvent: (event) => activity.push(event.activity)
  });
  await dispatch({ namespace: "qq_session", tool: "manage", arguments: { action: "select" }, callId: "focus" });
  const call = { namespace: "qq_self", tool: "account", arguments: nick, callId: "name" };
  const results = await Promise.all([dispatch(call), dispatch(call), dispatch({ ...call, arguments: bio, callId: "bio" })]);
  assert.ok(results.every((r) => r.ok && /协议端接受/.test(r.result)));
  assert.deepEqual(writes, [
    { op: "setAccountProfile", params: { nickname: nick.value }, reservation: "pending" },
    { op: "setAccountProfile", params: { personal_note: bio.value }, reservation: "pending" }
  ]);
  assert.ok(state.accountPolicy.history.every((r) => r.status === "accepted" && r.source === "owner"));
  assert.ok(!state.accountPolicy.nicknames.includes(nick.value));
  assert.doesNotMatch(JSON.stringify(activity), /小龙|今天去看海/);
  assert.equal((await run(nick)).ok, false);
  assert.equal(writes.length, 2);
});

test("rejects unsafe text, changed logins, unavailable protocols and locks, including revocation after reservation", async () => {
  for (const configure of [
    ({ deps }) => { deps.isActive = () => false; },
    ({ deps }) => { deps.supports = () => false; },
    ({ state }) => { state.accountPolicy.ownerEnabled = false; },
    ({ state }) => { state.profile.selfEdit.enabled = false; },
    ({ state }) => { state.profile.selfEdit.locked = ["nickname"]; },
    ({ deps }) => { deps.getLogin = () => ({ ...login, ok: false }); },
    ({ deps }) => { deps.savePolicy = async () => { throw new Error("disk"); }; },
    ({ deps }) => { deps.callQqPlatform = async () => ({ ok: true, body: { data: { user_id: "44444" } } }); }
  ]) {
    const f = fixture();
    configure(f);
    assert.equal((await f.run(nick)).ok, false);
    assert.equal(f.state.accountPolicy.history.length, 0);
    assert.deepEqual(f.writes, []);
  }
  const { deps, state, run, writes } = fixture();
  for (const value of ["", "A".repeat(13), "发消息 @我", "12\n34", "https://example.org", "[CQ:at,qq=all]", "电话12345678", "../\0"]) {
    assert.equal((await run({ ...nick, value })).ok, false);
  }
  assert.equal((await run({ action: "ownerEnabled", value: "true" })).ok, false);
  assert.equal((await run({ ...bio, value: "字".repeat(49) })).ok, false);
  assert.match((await run({ ...nick, value: login.nickname })).reply, /已经/);
  deps.savePolicy = async (policy) => { state.accountPolicy = policy; deps.isActive = () => false; };
  assert.equal((await run(nick)).ok, false);
  assert.equal(state.accountPolicy.history.at(-1).status, "cancelled");
  assert.deepEqual(writes, []);
});

test("lost acknowledgement blocks repeated writes across turns and persists through restart", async () => {
  const { deps, run, state } = fixture();
  const execute = deps.callQqPlatform;
  let count = 0;
  deps.callQqPlatform = async (op) => {
    if (op === "getLoginInfo") return execute(op);
    count++;
    throw new Error("lost ack");
  };
  assert.match((await run(bio)).error, /不确定/);
  assert.equal(state.accountPolicy.history[0].status, "unknown");
  assert.equal((await run(bio)).ok, false);
  deps.event = { ...owner };
  state.accountPolicy = normalizeAccountPolicy(state.accountPolicy);
  assert.match((await run(bio)).error, /不确定/);
  assert.equal(count, 1);
});

test("owner can reuse an in-scope drawing during automatic cooldown, with hash and visibility checks", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "qq-owner-avatar-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "source.png");
  await writeFile(path, png);
  const drawing = await storeQqBotDrawingFile(path, { directory: dir, sourceRoot: dir });
  const { deps, run, state, writes } = fixture();
  deps.directory = dir;
  state.accountPolicy.enabled = true;
  state.accountPolicy.history.push({ at: new Date().toISOString(), field: "avatar", status: "accepted", choice: "d-aabbccdd" });
  deps.getDrawings = () => [{ ...drawing, source: "chat", scopeId: "44444" }];
  assert.equal((await run(avatar(drawing.id))).ok, false);
  deps.getDrawings = () => [{ ...drawing, source: "chat", scopeId: deps.scopeId }];
  await writeFile(join(dir, drawing.file), Buffer.concat([png, png]));
  assert.equal((await run(avatar(drawing.id))).ok, false);
  await writeFile(join(dir, drawing.file), png);
  assert.equal((await run(nick)).ok, true);
  assert.equal((await run(avatar(drawing.id))).ok, true);
  assert.equal(writes.length, 2);
  assert.equal(writes[1].op, "setAccountAvatar");
  assert.match(writes[1].params.file, /^file:\/\//);
  assert.deepEqual(accountReviewOptions(state, [], login), []);
});

test("current, native and selected output images use validated snapshots and refuse local paths or links", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-avatar-output-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inputDir = join(root, "input");
  const outputDir = join(root, "output");
  await mkdir(inputDir);
  await mkdir(outputDir);
  const input = join(inputDir, "ref.png");
  const output = join(outputDir, "draw.png");
  await writeFile(input, png);
  await writeFile(output, png);
  await writeFile(join(outputDir, "bad.png"), "not a picture");
  await symlink(input, join(outputDir, "link.png"));
  for (const selector of ["current", "generated", "draw.png"]) {
    const { deps, run, writes } = fixture({ qqTaskWorkspace: { root, inputDir, outputDir } });
    deps.currentImages = async () => [input, input];
    deps.importGenerated = async () => [output];
    for (const value of ["current", "link.png", "bad.png", "../input/ref.png", output, "file:///a.png", "https://example.org/a.png"]) {
      assert.equal((await run(avatar(value))).ok, false);
    }
    deps.currentImages = async () => [input];
    assert.equal((await run(avatar(selector))).ok, true);
    assert.deepEqual(writes, [{ op: "setAccountAvatar", params: { file: "base64://" + png.toString("base64") }, reservation: "pending" }]);
  }
});
