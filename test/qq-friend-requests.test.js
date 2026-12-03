import assert from "node:assert/strict";
import test from "node:test";

import { selectPendingQqFriendRequests } from "../src/qq-friend-requests.js";

test("only pending friend requests with a valid requester become request events", () => {
  const events = selectPendingQqFriendRequests([
    { flag: "u_pending", user_id: 123456, comment: "你好", source: "QQ群", state: 1, time: 1700000000 },
    { flag: "u_rejected", user_id: 223456, state: 5, time: 1 },
    { flag: "u_old", user_id: 323456, state: 9, time: 1 },
    { flag: "", user_id: 423456, state: 1 },
    { flag: "u_bad", user_id: "abc", state: 1 }
  ]);
  assert.deepEqual(events, [{
    post_type: "request",
    request_type: "friend",
    sub_type: "add",
    flag: "u_pending",
    user_id: "123456",
    comment: "你好",
    source: "QQ群",
    time: 1700000000
  }]);
  assert.deepEqual(selectPendingQqFriendRequests(null), []);
});
