import { stripObsoleteQqControlMarkers } from "./infrastructure/codex/qq-agent-output.js";
import { stripQqConversationMemoryMarkers } from "./qq-conversation-memory.js";
import { stripQqKnowledgeMarkers } from "./qq-knowledge-base.js";
import { flattenQqMarkdownLinks } from "./qq-markdown-links.js";

// Shared by immediate sends and final replies. Never rename roles in the
// body or drop a conditional sentence just because it starts with “如果”.
export function normalizeVisibleQqReply(reply, { isOwner = false, ownerLabel = "" } = {}) {
  let text = flattenQqMarkdownLinks(stripObsoleteQqControlMarkers(
    stripQqKnowledgeMarkers(stripQqConversationMemoryMarkers(reply))
  ))
    .replace(/\[\[qq_(?:context_more|silent)\]\]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!isOwner && ownerLabel && text.startsWith(ownerLabel)) {
    const rest = text.slice(ownerLabel.length);
    if (/^[，,、\s]/u.test(rest)) text = rest.replace(/^[，,、\s]+/u, "");
  }
  return text;
}
