// Pending ordinary friend requests from the protocol side's list
// (`getFriendRequests`), shaped like OneBot `request` events for the request
// store. State 1 is pending; LLBot decides with 3 (accept) / 5 (reject), and
// old handled requests also show 9, so everything else is skipped.
export const PENDING_QQ_FRIEND_REQUEST_STATE = 1;

export function selectPendingQqFriendRequests(items) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => Number(item?.state) === PENDING_QQ_FRIEND_REQUEST_STATE)
    .filter((item) => String(item?.flag || "").trim() && /^[1-9]\d{4,19}$/.test(String(item?.user_id ?? "")))
    .slice(0, 50)
    .map((item) => ({
      post_type: "request",
      request_type: "friend",
      sub_type: "add",
      flag: String(item.flag).trim().slice(0, 200),
      user_id: String(item.user_id),
      comment: String(item.comment || "").slice(0, 300),
      source: String(item.source || "").slice(0, 80),
      time: Number(item.time) || undefined
    }));
}
