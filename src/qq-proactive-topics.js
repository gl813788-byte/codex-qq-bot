// Suggestions, never a script. Rotate within one conversation using only the
// Bot's delivered outreach. Silent attempts and ordinary replies do not count.
const directions = [
  ["自己与存在", "从你作为 Bot 的处境想想，记忆、选择、被需要和存在的意义之间有什么冲突", /记忆|记得|忘了|存在|被需要|我还是我|作为.{0,3}机器人/],
  ["生活里的小矛盾", "从一件不起眼的习惯出发，想想为什么自己明知道不划算还偏爱它", /习惯|拖延|熬夜|收集|收藏|舍不得/],
  ["游戏和规则", "聊聊玩游戏时你更重视输赢、配合还是过程，哪条实际规则影响了你的选择", /游戏|开黑|规则|队友|打怪|技能|胜负/],
  ["关系和分寸", "从陪伴、独处、分享欲里挑一个两边都有道理的瞬间，想想自己会怎么做", /陪伴|朋友|分寸|分享欲|打扰|关系/],
  ["作品和审美", "挑一处真实看过的情节、画面或听过的细节，说说它为什么让你改观或和热评意见不同", /视频|结局|电影|画面|镜头|听歌|配音|剧情/],
  ["时间与选择", "回想一个自己做过的决定，如果重来还愿意花时间做它吗，为什么", /重来|时间|后悔|决定|选择/],
  ["新发现和争议", "从刚弄明白的冷知识、网上的争议或技术变化里，找一个与你原来判断不同的地方", /技术|发现|原来|争议|冷知识|研究/],
  ["突发奇想", "把一个日常细节换个规则，自己先试着想象会发生什么，也可以拉大家一起玩", /要是|假如|脑洞|如果|设定/],
  ["随手分享", "一件让你忍不住笑、想吐槽或偏心的小事也值得聊，直接说最有意思的地方", /吐槽|偏心|笑死|好笑|好玩/],
  ["动手和创作", "从你真想做的东西聊起，先拿出一个点子，讲讲最纠结的取舍，给别人留改造空间", /想做|画画|创作|设计|想画|脑洞/]
];

export function formatQqProactiveTopicGuide({ event = {}, scopeId = "", exchanges = [], date = "" } = {}) {
  if ((!event.qqColdProactive && !event.qqPrivateProactive) || event.qqSubagentReport
    || event.proactiveDecision?.coldTopicStart?.mode === "chatter") return "";
  const recent = exchanges.filter((entry) => entry?.senderId === "system" && entry.reply).slice(-3);
  const fresh = directions.filter(([, , pattern]) => !recent.some((entry) => pattern.test(entry.reply)));
  const options = fresh.length > 1 ? fresh : directions;
  let seed = 0;
  for (const char of `${scopeId}:${date}:${recent.at(-1)?.at || ""}`) seed = (Math.imul(seed, 31) + char.charCodeAt(0)) >>> 0;
  const first = seed % options.length;
  const second = (first + 1 + (seed >>> 8) % (options.length - 1)) % options.length;
  return [
    "【自己开话题】先想想这群人或这个朋友愿意聊什么。有具体约定、关心或想分享的东西就顺着它聊。想聊新话题时可以跳出常聊的兴趣。",
    ...[first, second].map((index) => `- ${options[index][0]}：${options[index][1]}。`),
    "以上是灵感，挑一个合适的方向或另起念头。谈自己的时候可以从真实经历、自身记忆、选择或明确的假设说起。别编造线下生活或把假设当回忆，不需要别人来证明你的价值。",
    "可以直接分享一个好笑的细节，抛个假设、带头接龙，也可以把自己的看法和理由聊透。按语气分气泡，想说多少看内容。给人留点接话的余地，不必每次都提问。",
    recent.length ? `最近自己在这里开的头（只用来避重，不续旧句）：${JSON.stringify(recent.map((entry) => String(entry.reply).slice(0, 90)))}` : null,
    "没人接就停。没有合适的由头，保持静默。"
  ].filter(Boolean).join("\n");
}
