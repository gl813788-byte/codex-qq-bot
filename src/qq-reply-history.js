import { formatQqContextTime } from "./qq-context-time.js";

// Each delivery is recorded twice, first as an exchange and then as a
// transcript line. Their timestamps can differ by a few milliseconds.
// Keep the transcript authoritative, including repeated short human replies.
export function formatQqReplyHistory({
  recent = [], related = [], exchanges = [], senderId, assistantName, formatSpeaker, formatLine
}) {
  const delivered = [...related, ...recent].filter((line) => line.isAssistant);
  const earlier = exchanges.filter((exchange) => {
    if (!exchange.reply || !senderId || exchange.senderId !== senderId) return false;
    if (/把[^，。！？\n]{1,12}(?:端|递|拿|放|发)(?:上来|出来|来)/.test(exchange.reply)) return false;
    return !delivered.some((line) => line.text === exchange.reply
      && Math.abs(Date.parse(line.at) - Date.parse(exchange.at)) < 1000);
  });
  return [
    earlier.length ? "与本次发言者的旧对话摘录（仅供追溯，不要主动接旧话）：" : null,
    ...earlier.map((entry) => {
      const quoted = entry.quotedText ? `（当时引用：${entry.quotedText}）` : "";
      return `${formatQqContextTime(entry.at)} ${formatSpeaker(entry)}：${entry.userText || "（没有文字记录）"}${quoted}\n你（${assistantName}）：${entry.reply}`;
    }),
    related.length ? "更早的相关片段（中间有省略，不是连续对话）：" : null,
    ...related.map(formatLine),
    recent.length ? "最近连续完整记录（按时间顺序。注意发言人、引用和话题变化）：" : null,
    ...recent.map(formatLine)
  ].filter(Boolean).join("\n");
}

// The interest judge sees a shorter snapshot of the same group history.
// Never put its stale tail after the live conversation or a resumed thread.
export function formatQqInterestHistory(event) {
  const snapshot = event.proactiveDecision?.replyContext;
  if (!snapshot?.length || event.qqDistantContextRecall?.recentCount > 0) return "";
  return [
    event.qqColdProactive
      ? "冷群旧聊天线索（不是刚发生的消息，不直接续聊）："
      : "触发时的群聊片段（有更新以最新对话为准）：",
    ...snapshot.map((item) => {
      const time = item.at ? formatQqContextTime(item.at) : item.time;
      const mentions = item.mentions?.length ? `（@ ${item.mentions.join("、")}）` : "";
      const images = item.imageCount ? `（附图 ${item.imageCount} 张）` : "";
      return `- ${time || ""} ${item.sender}: ${item.text || "（纯图片消息）"}${mentions}${images}${item.replyToBot ? "（回复 bot）" : ""}`;
    })
  ].join("\n");
}
