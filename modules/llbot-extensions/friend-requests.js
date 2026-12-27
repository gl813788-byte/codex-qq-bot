// NTQQ FriendReqType values. These are history states, distinct from the
// numbers passed to setFriendRequest. In particular 5 is PeerAgreedAndAdded.
const MY_REQUEST = 0;
const THEIR_REQUEST = 1;
// MeAgreeAnyone also remains in history *after* we add them back.
// Only a non-initiator row absent from a fresh friend list is actionable.
export const ALLOW_ANYONE = 9;
const WAITING_FOR_PEER = 13;

export async function groupSource(ctx, groupId, targetId) {
  if (!groupId) return null;
  const member = await ctx.ntGroupApi.getGroupMemberByUin(Number(groupId), Number(targetId), false);
  return String(member?.uin) === targetId ? { groupId, uid: member.uid } : null;
}

// Match the newest row for the *same* peer. A previous decision supersedes
// older pending rows. Avoid getUidByUin, which can scan all of our groups.
export function latestFriendRequests(rows, uid) {
  if (!Array.isArray(rows)) throw new Error("friend_history_unavailable");
  const latest = new Map();
  for (const row of rows) {
    if (!row?.friendUid || (uid && row.friendUid !== uid)) continue;
    const old = latest.get(row.friendUid);
    if (!old || Number(row.timestamp) > Number(old.timestamp)) latest.set(row.friendUid, row);
  }
  return [...latest.values()];
}

export async function readFriends(ctx) {
  const list = await ctx.ntFriendApi.getFriends(true);
  if (!Array.isArray(list?.friends)) throw new Error("friend_list_unavailable");
  return list.friends;
}

export function listed(friends, targetId, uid) {
  return friends.some((friend) => (uid && friend.uid === uid) || String(friend.uin) === targetId);
}

export async function friendState(ctx, targetId, uid) {
  const friends = await readFriends(ctx);
  if (listed(friends, targetId, uid)) return { status: "already_friend" };
  const rows = await ctx.ntFriendApi.getFriendRequests(50);
  for (const row of latestFriendRequests(rows, uid)) {
    if (![MY_REQUEST, WAITING_FOR_PEER, THEIR_REQUEST, ALLOW_ANYONE].includes(row.state)) continue;
    if (!uid && String(await ctx.ntUserApi.getUinByUid(row.friendUid)) !== targetId) continue;
    if (row.state === ALLOW_ANYONE) {
      if (row.isInitiator || listed(friends, targetId, row.friendUid)) return { status: "unknown" };
      return { status: "add_back_available", uid: row.friendUid };
    }
    if (row.state === THEIR_REQUEST) return { status: row.isInitiator ? "unknown" : "incoming_pending" };
    return { status: "outgoing_pending" };
  }
  return { status: "none" };
}

// Poll only reads. An empty response, a successful RPC or a record for a
// different person is never a delivery receipt.
export async function confirmFriendRequest(ctx, targetId, uid, delayMs = 750) {
  for (const delay of [0, delayMs]) {
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    const state = await friendState(ctx, targetId, uid).catch(() => null);
    if (["already_friend", "outgoing_pending"].includes(state?.status)) return state.status;
  }
  return "unconfirmed";
}
