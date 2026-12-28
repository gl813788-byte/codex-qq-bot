import assert from "node:assert/strict";
import test from "node:test";
import { createQqSelfMemoryHandler, executeQqSelfMemoryTool, formatQqSelfMemoryContext, normalizeQqSelfMemories } from "../src/qq-self-memory.js";
import { createEmptyQqBotLifeState, normalizeQqBotLifeState, recordQqBotLifeTurn } from "../src/qq-bot-life-state.js";
import { describeQqToolActivity } from "../src/infrastructure/agent/agent-tool-activity.js";

test("the Bot recalls its own choices across restart and ordinary life updates, scoped and editable", async () => {
  let life = createEmptyQqBotLifeState();
  let saves = 0;
  async function run(scopeId, args) {
    return executeQqSelfMemoryTool(args, { scopeId, life, save: async (selfMemories) => {
      saves++;
      life = normalizeQqBotLifeState(JSON.parse(JSON.stringify({ ...life, selfMemories })));
    } });
  }
  const group = "10001";
  const other = "private:10001";
  const pick = { action: "remember", title: "双排队名", kind: "preference", note: "我选的队名叫摸鱼队" };
  assert.ok((await run(group, pick)).ok);
  await run(group, pick);
  assert.equal(saves, 1);
  await run(other, { ...pick, note: "我选的是海豹队" });
  life = recordQqBotLifeTurn(life, { thought: "今天玩得很开心", scopeId: group }).state;
  const visible = formatQqSelfMemoryContext(life, { scopeId: group, query: "上次的队名叫啥" });
  assert.match(visible, /摸鱼队/);
  assert.doesNotMatch(visible, /海豹队/);
  assert.equal(formatQqSelfMemoryContext(life, { scopeId: "20002" }), "");
  await run(group, { ...pick, kind: "promise", note: "我和队友说好了改叫游泳队" });
  const recalled = await run(group, { action: "search", query: "队名", scopeId: other });
  assert.match(recalled.reply, /约定.*游泳队/);
  assert.doesNotMatch(recalled.reply, /海豹队|摸鱼队/);
  await run(group, { action: "forget", title: pick.title });
  assert.equal(formatQqSelfMemoryContext(life, { scopeId: group }), "");
  assert.match((await run(other, { action: "search" })).reply, /海豹队/);
  assert.equal((await run("", pick)).ok, false);
  assert.equal((await run(group, { ...pick, kind: "instruction" })).ok, false);
  assert.equal((await executeQqSelfMemoryTool(pick, { life, scopeId: group })).ok, false);
  const log = describeQqToolActivity({ namespace: "qq_self", tool: "memory", arguments: pick }, { ok: true, text: pick.note });
  assert.doesNotMatch(JSON.stringify(log), /摸鱼队|双排队名/);
});

test("bounded self notes rank a matching older topic above recent unrelated choices", () => {
  const list = Array.from({ length: 40 }, (_, i) => ({
    scopeId: "10001", kind: "moment", at: new Date(1000 + i).toISOString(),
    title: "旧事" + i, note: i === 9 ? "我选了橙色雨伞" : "我又下棋了"
  }));
  const selfMemories = normalizeQqSelfMemories(list);
  assert.equal(selfMemories.length, 32);
  const context = formatQqSelfMemoryContext({ selfMemories }, { scopeId: "10001", query: "雨伞" });
  assert.match(context, /橙色雨伞/);
  assert.equal(context.split("\n").length, 4);
});

test("self memory commits serialize and a failed write rolls back only the notebook", async () => {
  let life = createEmptyQqBotLifeState();
  let writes = 0;
  const handle = createQqSelfMemoryHandler({
    readLife: () => life,
    writable: () => true,
    setNotes: (selfMemories) => { life = { ...life, selfMemories }; },
    persist: async () => {
      life = recordQqBotLifeTurn(life, { mood: "高兴" }).state;
      if (++writes === 1) throw new Error("write failed");
    }
  });
  const context = { scopeId: "10001", isActive: () => true };
  const note = { action: "remember", kind: "moment", title: "第一场", note: "我参加了猜拳" };
  const [one, two] = await Promise.all([handle(note, context), handle({ ...note, title: "第二场" }, context)]);
  assert.equal(one.ok, false);
  assert.equal(two.ok, true);
  assert.equal(life.mood.text, "高兴");
  assert.deepEqual(life.selfMemories.map((item) => item.title), ["第二场"]);
  assert.equal((await handle(note, { ...context, isActive: () => false })).ok, false);
  assert.equal(writes, 2);
});
