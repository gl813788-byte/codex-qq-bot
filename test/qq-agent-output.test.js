import assert from "node:assert/strict";
import test from "node:test";
import {
  extractQqAgentInnerState,
  parseQqAgentOutput,
  qqAgentOutputSchema,
  qqAgentToolModeOutputSchema,
  stripObsoleteQqControlMarkers
} from "../src/infrastructure/codex/qq-agent-output.js";

test("QQ agent output schema is strict and covers reply addressing and attachments", () => {
  assert.equal(qqAgentOutputSchema.additionalProperties, false);
  assert.deepEqual(qqAgentOutputSchema.required, ["innerThought", "status", "text", "bubbles", "reply", "attachments", "sticker", "affinity", "growth", "mood"]);
  assert.deepEqual(qqAgentOutputSchema.properties.affinity.properties.delta.enum, [-3, -2, -1, 0, 1, 2, 3]);
  // The private inner monologue is generated before anything visible.
  assert.equal(Object.keys(qqAgentOutputSchema.properties)[0], "innerThought");
  assert.deepEqual(qqAgentOutputSchema.properties.reply.properties.mode.enum, ["automatic", "plain", "quote", "mention"]);
});

test("structured QQ output is translated at the delivery compatibility boundary", () => {
  const parsed = parseQqAgentOutput(JSON.stringify({
    status: "reply",
    text: "",
    bubbles: ["第一条", "第二条"],
    reply: { mode: "quote", targetUserId: "123456" },
    attachments: [
      { kind: "image", path: "/tmp/task/output/a.png", name: "" },
      { kind: "file", path: "/tmp/task/output/a.txt", name: "结果.txt" }
    ]
  }), { bubbleSeparator: "|||" });
  assert.equal(parsed.structured, true);
  assert.match(parsed.output, /第一条\n\|\|\|\n第二条/);
  assert.match(parsed.output, /\[\[qq_reply:quote:123456\]\]/);
  assert.match(parsed.output, /\[\[qq_image:\/tmp\/task\/output\/a\.png\]\]/);
  assert.match(parsed.output, /\[\[qq_file:\/tmp\/task\/output\/a\.txt\|结果\.txt\]\]/);
});

test("structured QQ output removes legacy reply markers from visible text", () => {
  const parsed = parseQqAgentOutput(JSON.stringify({
    status: "reply",
    text: "[[qq_reply:quote:123456]]\n正文还在",
    bubbles: [],
    reply: { mode: "mention", targetUserId: "654321" },
    attachments: []
  }));
  assert.equal(parsed.output, "正文还在\n[[qq_reply:mention:654321]]");
});

test("structured silence and legacy-control stripping fail closed", () => {
  const silent = parseQqAgentOutput(JSON.stringify({
    status: "silent",
    text: "ignored",
    bubbles: [],
    reply: { mode: "automatic", targetUserId: "" },
    attachments: []
  }));
  assert.equal(silent.output, "[[qq_silent]]");
  assert.equal(stripObsoleteQqControlMarkers("正文\n[[qq_progress:处理中]]\n[[qq_done]]"), "正文");

  const unsafe = parseQqAgentOutput(JSON.stringify({
    status: "reply",
    text: "完成",
    bubbles: [],
    reply: { mode: "quote", targetUserId: "not-a-qq" },
    attachments: [{ kind: "file", path: "relative.txt", name: "x" }]
  }));
  assert.equal(unsafe.output, "完成");
});

test("a structured sticker becomes its own final bubble and inner state is never visible", () => {
  const parsed = parseQqAgentOutput(JSON.stringify({
    innerThought: "他又在装傻，我才不上当",
    status: "reply",
    text: "你猜",
    bubbles: [],
    reply: { mode: "automatic", targetUserId: "" },
    attachments: [],
    sticker: "#3f2a9c",
    mood: "有点想笑"
  }), { bubbleSeparator: "|||" });
  assert.equal(parsed.output, "你猜\n|||\n[[qq_sticker:#3f2a9c]]");
  assert.doesNotMatch(parsed.output, /上当|想笑/);
  const stickerOnly = parseQqAgentOutput(JSON.stringify({
    innerThought: "", status: "reply", text: "", bubbles: [], reply: { mode: "automatic", targetUserId: "" },
    attachments: [], sticker: "[[狗头]]|", mood: ""
  }));
  assert.equal(stickerOnly.output, "[[qq_sticker:狗头]]");
  assert.deepEqual(extractQqAgentInnerState({ innerThought: " 懒得理 ", mood: "困", status: "silent" }), {
    innerThought: "懒得理", mood: "困", silent: true, affinityDelta: 0, affinityReason: "", nickname: ""
  });
  assert.deepEqual(extractQqAgentInnerState(null), {
    innerThought: "", mood: "", silent: false, affinityDelta: 0, affinityReason: "", nickname: ""
  });
  // A model step outside the schema range is clamped before the Hub sees it.
  assert.deepEqual(extractQqAgentInnerState({
    innerThought: "", mood: "", status: "reply", affinity: { delta: 9, reason: " 真心感谢 ", nickname: "[老王]" }
  }), { innerThought: "", mood: "", silent: false, affinityDelta: 3, affinityReason: "真心感谢", nickname: "老王" });
});

test("when the model speaks through qq_chat.send its final output carries nothing visible", () => {
  assert.equal(qqAgentToolModeOutputSchema.additionalProperties, false);
  assert.deepEqual(qqAgentToolModeOutputSchema.required, ["innerThought", "status", "affinity", "growth", "mood"]);
  for (const visible of ["text", "bubbles", "reply", "attachments", "sticker"]) {
    assert.equal(Object.hasOwn(qqAgentToolModeOutputSchema.properties, visible), false, visible);
  }
  assert.deepEqual(qqAgentToolModeOutputSchema.properties.status.enum, ["sent", "silent"]);
  assert.equal(qqAgentToolModeOutputSchema.properties.affinity, qqAgentOutputSchema.properties.affinity);
  const sent = { innerThought: "他今天挺开心", status: "sent", affinity: { delta: 1, reason: "聊得来", nickname: "" }, mood: "开心" };
  assert.deepEqual(parseQqAgentOutput(JSON.stringify(sent)), { structured: true, output: "", value: sent });
  assert.equal(parseQqAgentOutput(JSON.stringify({ ...sent, status: "silent" })).output, "[[qq_silent]]");
  const inner = extractQqAgentInnerState(sent);
  assert.equal(inner.innerThought, "他今天挺开心");
  assert.equal(inner.silent, false);
  assert.equal(inner.affinityDelta, 1);
});
