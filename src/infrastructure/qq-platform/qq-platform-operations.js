// The Hub's internal QQ platform API: every operation the Hub asks of the QQ
// protocol side (NapCat, LuckyLilliaBot, any other OneBot 11 implementation).
//
// Callers use these operation ids, never protocol action names. Parameters
// and results use the OneBot 11 / go-cqhttp shapes listed here (snake_case
// payload fields, `{ status, retcode, data }` bodies), so a backend only has
// to translate where its protocol side differs. Adding a backend means
// writing one mapping in qq-platform-backends.js; callers do not change.
//
// `action` is the standard OneBot 11 (or go-cqhttp extension) action a plain
// OneBot 11 backend uses. `null` marks an operation that has no standard
// action: only a backend that declares it supports it.

const OPERATION_GROUPS = Object.freeze([
  "account",
  "message",
  "media",
  "contact",
  "moderation",
  "social",
  "request",
  "sticker"
]);

function operation(group, action, description, { write = false } = {}) {
  if (!OPERATION_GROUPS.includes(group)) throw new TypeError(`Unknown QQ platform operation group: ${group}`);
  return Object.freeze({ group, action, write, description });
}

export const QQ_PLATFORM_OPERATIONS = Object.freeze({
  // Account
  setAccountProfile: operation("account", null, "Update our own nickname or personal_note.", { write: true }),
  setAccountAvatar: operation("account", null, "Set our avatar from a verified local drawing.", { write: true }),
  getLoginInfo: operation("account", "get_login_info", "Logged-in account: data.user_id, data.nickname."),
  getLoginStatus: operation("account", "get_login_info", "Read-only health probe: current user_id, nickname and online when available."),
  getStatus: operation("account", "get_status", "OneBot runtime flags: data.online and data.good."),
  getVersionInfo: operation("account", "get_version_info", "Protocol side name and version: data.app_name, data.app_version."),
  getCredentials: operation("account", "get_credentials", "Cookies for a QQ web domain ({ domain }): data.cookies, data.bkn/csrf_token."),

  // Messages
  sendGroupMessage: operation("message", "send_group_msg", "Send { group_id, message } (segment array): data.message_id.", { write: true }),
  sendPrivateMessage: operation("message", "send_private_msg", "Send { user_id, message } (segment array): data.message_id.", { write: true }),
  getMessage: operation("message", "get_msg", "One message by { message_id }: OneBot message object."),
  getForwardMessage: operation("message", "get_forward_msg", "Merged-forward content by { id | message_id }: data.messages or data.message."),
  deleteMessage: operation("message", "delete_msg", "Recall { message_id }.", { write: true }),
  setMessageReaction: operation("message", "set_msg_emoji_like", "React to { message_id } with { emoji_id, set }.", { write: true }),
  setInputStatus: operation("message", "set_input_status", "Private typing indicator { user_id, event_type }.", { write: true }),
  getGroupHistory: operation("message", "get_group_msg_history", "Server history { group_id, message_seq (end cursor, 0 = latest), count }: data.messages."),
  getFriendHistory: operation("message", "get_friend_msg_history", "Server history { user_id, message_seq (end cursor, 0 = latest), count }: data.messages."),

  // Media and files
  getImage: operation("media", "get_image", "Resolve an image segment { file }: data.file (local path) and/or data.url."),
  getFile: operation("media", "get_file", "Resolve a file/video segment { file, file_id }: data.file and/or data.url."),
  getRecord: operation("media", "get_record", "Resolve a voice segment { file, out_format }: data.file (converted local path)."),
  getGroupFileUrl: operation("media", "get_group_file_url", "Download URL for { group_id, file_id, busid }: data.url."),
  getPrivateFileUrl: operation("media", "get_private_file_url", "Download URL for { user_id, file_id }: data.url."),
  getGroupRootFiles: operation("media", "get_group_root_files", "Group file root { group_id }: data.files, data.folders."),
  getGroupFilesByFolder: operation("media", "get_group_files_by_folder", "Group folder { group_id, folder_id }: data.files, data.folders."),
  uploadGroupFile: operation("media", "upload_group_file", "Upload { group_id, file (file:// URI), name }.", { write: true }),
  uploadPrivateFile: operation("media", "upload_private_file", "Upload { user_id, file (file:// URI), name }.", { write: true }),

  // Contacts and groups
  getFriendList: operation("contact", "get_friend_list", "Friends: data[] with user_id, nickname, remark."),
  getStrangerInfo: operation("contact", "get_stranger_info", "Profile { user_id }: data.nickname, data.level, ..."),
  getGroupInfo: operation("contact", "get_group_info", "Group { group_id }: data.group_name, data.member_count, ..."),
  getGroupMemberInfo: operation("contact", "get_group_member_info", "Member { group_id, user_id }: data.card, data.role, data.title, ..."),
  getGroupMemberList: operation("contact", "get_group_member_list", "Members { group_id }: data[]."),
  getGroupNotices: operation("contact", "_get_group_notice", "Group announcements { group_id }: data[]."),
  getEssenceMessages: operation("contact", "get_essence_msg_list", "Essence messages { group_id }: data[]."),
  getGroupShutList: operation("contact", "get_group_shut_list", "Muted members { group_id }: data[]."),

  // Moderation
  setGroupBan: operation("moderation", "set_group_ban", "Mute { group_id, user_id, duration }.", { write: true }),
  setGroupWholeBan: operation("moderation", "set_group_whole_ban", "Mute everyone { group_id, enable }.", { write: true }),
  setGroupKick: operation("moderation", "set_group_kick", "Remove { group_id, user_id, reject_add_request }.", { write: true }),

  // Social actions
  sendLike: operation("social", "send_like", "Profile likes { user_id, times }.", { write: true }),
  poke: operation("social", null, "Poke { user_id, group_id? } (no standard action; each backend lists its own).", { write: true }),
  shareContact: operation("social", null, "Contact card for { user_id } or { group_id }: data.segment, a message segment to send."),
  getMiniAppArk: operation("social", null, "Signed mini-app card { type, title, desc, picUrl, jumpUrl, webUrl }: data (ark JSON)."),

  // Friend and group requests
  getGroupSystemMessages: operation("request", "get_group_system_msg", "Pending group invitations/join requests: data.invited_requests, data.join_requests."),
  getDoubtFriendRequests: operation("request", null, "Filtered (suspicious) friend requests { count }: data[]."),
  getFriendRequests: operation("request", null, "Ordinary friend requests { count }: data[] with flag, user_id, comment, source, state (1 = pending, 9 plus can_add_back = add back), time."),
  handleRequest: operation("request", null, "Decide a request { request_type, sub_type, flag, user_id, group_id, approve, note }.", { write: true }),
  listPendingRequests: operation("request", null, "Every pending friend/group request { count }: body.requests, body.source_errors."),
  inspectFriend: operation("request", null, "Read friend status and verification settings { target_id, group_id? }."),
  addFriend: operation("request", null, "Send one friend request { target_id, group_id?, message, answer, allow_add_back? }: body.status.", { write: true }),
  joinGroup: operation("request", null, "Ask to join a group { group_id, message, answer }: body.status.", { write: true }),

  // The account's own sticker collection
  fetchCustomFaces: operation("sticker", null, "Favorite stickers { count }: data[] (URL strings or { url, desc } objects)."),
  addCustomFace: operation("sticker", null, "Add a picture to favorites { file }.", { write: true }),
  setCustomFaceDescription: operation("sticker", null, "Label a favorite { resId | emoji_id, desc }.", { write: true })
});

export const QQ_PLATFORM_OPERATION_IDS = Object.freeze(Object.keys(QQ_PLATFORM_OPERATIONS));

export function isQqPlatformOperation(id) {
  return Object.hasOwn(QQ_PLATFORM_OPERATIONS, String(id || ""));
}
