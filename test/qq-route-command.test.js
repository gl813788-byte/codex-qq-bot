import test from "node:test";
import assert from "node:assert/strict";
import { getQqCommand, isQqCommandAllowed, defaultQqPublicCommands } from "../src/qq-command-catalog.js";
import { buildQqRouteAction, parseQqRouteCommand } from "../src/qq-route-command.js";
import { routeQqReply } from "../src/qq-reply-model-router.js";
import { selectQqPendingBatch } from "../src/qq-reply-steering.js";
import { normalizeCodexModels } from "../src/codex-model-catalog.js";
import { normalizeOneBotEvent } from "../src/channels/qq/onebot-event.js";
import { analyzeQqConversationIntent, formatQqCurrentMessagePrompt } from "../src/qq-message-content.js";

const settings = {
  ai: { model: "big", reasoningEffort: "high", serviceTier: "fast",
    routing: { enabled: false, codexModel: "small", claudeModel: "sonnet", reasoningEffort: "low" } },
  claudeModel: "opus"
};
const catalog = { list: async () => normalizeCodexModels([
  { model: "big", supportedReasoningEfforts: ["high"] },
  { model: "small", supportedReasoningEfforts: ["low", "medium"], defaultReasoningEffort: "medium" }
]) };

function action(text, options = {}) {
  return buildQqRouteAction({
    request: parseQqRouteCommand(text), engine: "codex", event: {}, allowed: true, settings, catalog, ...options
  });
}

test("route has independent menu and execution permissions in groups and private chats", async () => {
  assert.equal(getQqCommand("route").configurable, true);
  const permissions = { publicCommands: { ...defaultQqPublicCommands, model: true }, userCommands: { route: ["12345"] } };
  for (const groupId of [null, "33333"]) {
    for (const role of [{ isOwner: true }, { isBotAdmin: true }, { senderId: "12345" }, { senderId: "45678" }]) {
      const event = { groupId, ...role };
      const allowed = isQqCommandAllowed("route", event, permissions);
      const result = await action("路由 主 hello", { event, allowed });
      assert.equal(Boolean(result.manualRoute), role.senderId !== "45678");
    }
  }
  assert.equal(isQqCommandAllowed("route", {}, { ...permissions, publicCommands: { route: true } }), true);
  let reads = 0;
  assert.match((await action("路由", { allowed: false, catalog: { list: () => reads++ } })).reply, /不对普通群友开放/);
  assert.equal(reads, 0);
});

test("one-shot routing strips just the outer command, preserves multiline text and leaves settings unchanged", async () => {
  const before = structuredClone(settings);
  for (const input of ["路由 2", "ROUTE SMALL"]) {
    const result = await action(input + "  /stop\n第二行");
    assert.deepEqual(result.manualRoute, { model: "small", reasoningEffort: "medium" });
    assert.equal(result.message.text, "/stop\n第二行");
  }
  assert.equal(parseQqRouteCommand("路由器 1"), null);
  assert.equal(parseQqRouteCommand("模型 1"), null);
  assert.match((await action("路由")).reply, /2\. small/);
  assert.match((await action("路由 99 hello")).reply, /找不到/);
  assert.match((await action("路由 big")).reply, /请在模型后/);
  assert.match((await action("路由 big", { event: { replyMessageId: "5" } })).reply, /没读到/);
  assert.match((await action("路由 1 hi", { catalog: { list: async () => { throw new Error("secret"); } } })).reply, /暂时读不到/);
  assert.deepEqual(settings, before);
});

test("a reply-only OneBot command retains the original speaker, quote and attachments as context", async () => {
  const event = normalizeOneBotEvent({
    message_type: "group", group_id: 11111, user_id: 22222,
    message: [{ type: "reply", data: { id: 123 } }, { type: "text", data: { text: "/路由 闲聊" } }]
  });
  event.replyContext = { text: "为什么？", senderId: "33333", images: [{}] };
  const result = await action(event.text.slice(1), { event });
  const routed = { ...event, ...result.message };
  assert.equal(routed.senderId, "22222");
  assert.equal(routed.replyContext, event.replyContext);
  assert.equal(analyzeQqConversationIntent(routed).replyOnly, true);
  assert.match(formatQqCurrentMessagePrompt(routed, routed.text), /被引用消息/);
  assert.equal((await action("路由 主", { event: { images: [{}] } })).manualRoute.model, "big");
});

test("configured model shortcuts work with automatic routing off and bypass classification", async () => {
  for (const [selector, model, effort] of [["主", "big", "high"], ["casual", "small", "low"]]) {
    const { manualRoute } = await action("路由 " + selector + " 内容", { catalog: null });
    assert.deepEqual(manualRoute, { model, reasoningEffort: effort });
    for (const enabled of [true, false]) {
      assert.deepEqual(await routeQqReply({ enabled, manualRoute, runTask: assert.fail }), { outcome: "manual", manualRoute });
    }
  }
  assert.equal((await routeQqReply({ enabled: false, event: { manualRoute: { model: "forged" } } })).outcome, "disabled");
});

test("Claude accepts aliases and custom model IDs without consulting the Codex catalog", async () => {
  const options = { engine: "claude", catalog: null };
  assert.equal((await action("路由 主 hi", options)).manualRoute.model, "opus");
  assert.equal((await action("路由 闲聊 hi", options)).manualRoute.model, "sonnet");
  assert.equal((await action("route opus[1m] hi", options)).manualRoute.model, "opus[1m]");
  assert.match((await action("route --bad hi", options)).reply, /完整模型名/);
  assert.match((await action("route 1 hi", options)).reply, /完整模型名/);
});

test("steering, send-time fusion and dequeue respect each manual request in order", () => {
  const first = { id: 1 }, second = { id: 2 }, last = { id: 5 };
  const a = { id: 3, routeAction: { manualRoute: { model: "a" } } };
  const b = { id: 4, routeAction: { manualRoute: { model: "b" } } };
  const queue = [first, second, a, b, last];
  assert.deepEqual(selectQqPendingBatch(queue, { fusion: true }), [first, second]);
  assert.deepEqual(selectQqPendingBatch(queue, { fusion: true, manualActive: true }), []);
  assert.deepEqual(selectQqPendingBatch(queue.slice(2), { fusion: true }), []);
  assert.deepEqual(selectQqPendingBatch(queue.slice(2)), [a]);
  assert.deepEqual(selectQqPendingBatch(queue.slice(3)), [b]);
  assert.deepEqual(selectQqPendingBatch([last]), [last]);
});
