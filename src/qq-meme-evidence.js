const key = (value) => String(value || "").normalize("NFKC").toLowerCase().replace(/\s+/gu, "");

// Test the actual text of a group member. Quoted text, the Bot's own earlier
// lines, persona hints and summaries are never evidence of local usage.
export function groupMemeEvidence(term, { groupId, selfId, recentMessages = [] } = {}) {
  const title = key(term);
  return Boolean(groupId && title.length >= 2 && /[\p{L}\p{N}]/u.test(title)
    && recentMessages.some((entry) => entry && !entry.isAssistant && !entry.officialRobotMarker && !entry.isRobot
      && /^\d{4,20}$/.test(entry.senderId) && String(entry.senderId) !== String(selfId || entry.selfId)
      && (!entry.groupId || String(entry.groupId) === String(groupId)) && key(entry.text).includes(title)));
}

export function webMemeEvidence(term, webResults = []) {
  const title = key(term);
  return title.length >= 2 && /[\p{L}\p{N}]/u.test(title)
    && webResults.some((result) => key(result.title).includes(title) || key(result.snippet).includes(title));
}
