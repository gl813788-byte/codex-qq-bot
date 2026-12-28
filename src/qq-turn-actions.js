// Only successful, visible gestures. No chat text, users, tool arguments or
// unpublished plans. A brief memory per conversation, independent of whether
// the model's thread is reused.
const gestures = new Map([
  ["react", "贴表情"], ["poke", "拍一拍"], ["sticker", "发表情包"],
  ["dice", "掷骰子"], ["rps", "猜拳"], ["music", "发音乐卡片"],
  ["bilibili", "发视频卡片"], ["forward", "发合并转发"]
]);

export function createQqRecentActions({ now = Date.now, ttlMs = 5 * 60_000, maxScopes = 256 } = {}) {
  const scopes = new Map();
  function entries(scopeId) {
    const cutoff = now() - ttlMs;
    return (scopes.get(scopeId) || []).filter((entry) => entry.at > cutoff);
  }
  return {
    record(scopeId, action) {
      if (!scopeId || !gestures.has(action)) return;
      const recent = entries(scopeId);
      scopes.delete(scopeId);
      scopes.set(scopeId, [...recent.slice(-3), { action, at: now() }]);
      if (scopes.size > maxScopes) scopes.delete(scopes.keys().next().value);
    },
    recent: (scopeId) => entries(scopeId).map(({ action }) => action)
  };
}

// Keep deferred tools discoverable even when a turn has no statistical
// suggestion. Use the actual authorized schema, never names from a message.
export function formatQqTurnActions(specs, event, { recent = [], plan = null } = {}) {
  if (!specs?.length || event.qqPrivateProactive || event.qqSubagentReport) return "";
  const has = (namespace, tool, action) => {
    const fn = specs.find((entry) => entry.name === namespace)?.tools?.find((item) => item.name === tool);
    return fn && (!action || fn.inputSchema?.properties?.action?.enum?.includes(action));
  };
  const canAct = (action) => has("qq_message", "act", action);
  const canReact = event.groupId && event.raw?.message_id != null && !event.qqColdProactive
    && !event.queuedAggregate && !String(event.type || "").endsWith("_poke") && canAct("react");
  const routes = [];
  if (canReact && !plan?.actions?.some((a) => a === "react" || a === "reaction_only")) {
    const quoted = event.replyContext?.messageId || event.replyMessageId;
    routes.push("只想给这条消息一个反应就用 qq_message.act react" + (quoted ? "（贴给原文用 target=quoted）" : ""));
  }
  if (has("qq_sticker", "manage", "search")) routes.push("斗图按情绪或梗搜 qq_sticker.manage search，选贴切的 #编号");
  const games = [canAct("dice") && "骰子 dice", canAct("rps") && "猜拳 rps"].filter(Boolean);
  if (games.length) routes.push("一起玩用 qq_message.act（" + games.join("、") + "）");
  if (has("qq_media", "music") && canAct("music")) routes.push("点歌用 qq_media.music 搜到 song-N 交给 qq_message.act music");
  if (has("qq_media", "bilibili") && canAct("bilibili")) routes.push("分享视频用 qq_media.bilibili 的 bili-N 接 qq_message.act bilibili");
  if (has("qq_agent", "manage", "spawn")) routes.push("耗时的独立任务可交给 qq_agent.manage spawn");
  if (!event.qqColdProactive) {
    if (has("qq_memory", "short_term") && has("qq_knowledge", "manage")) {
      const personal = event.groupId ? "group-member（当前发送者在本群），本群共用才选 group" : "member（当前私聊对象）";
      routes.push("记安排用 qq_memory.short_term（search/add，value 填主题或内容），长期偏好用 qq_knowledge.manage（search/write，scope=" + personal + "）");
    }
    if (has("qq_self", "memory", "remember")) routes.push("你自己真心选定的偏好、参与过的事、说定的约定用 qq_self.memory 记住或回想");
  }
  const used = recent.filter((kind) => gestures.has(kind)).map((kind) => gestures.get(kind));
  return [
    routes.length ? "按需选用，没点工具名也能做：" + routes.join("；") + "。" : "",
    used.length ? "刚才你在这里做过（从早到晚）：" + used.join("、") + "。看大家的反应，别惯性重复；有人明确要继续玩就接着玩。" : ""
  ].filter(Boolean).join("\n");
}
