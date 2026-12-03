import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import {
  extractBearerToken,
  hasOneBotSignatureHeader,
  oneBotSignatureMatches,
  requestHasValidToken,
  safeTokenEqual
} from "../src/request-auth.js";

test("accepts exact bearer and explicitly allowed alternative token headers", () => {
  assert.equal(requestHasValidToken({ headers: { authorization: "Bearer secret-value" } }, "secret-value"), true);
  assert.equal(requestHasValidToken({ headers: { "x-onebot-access-token": "secret-value" } }, "secret-value", {
    alternativeHeaders: ["x-onebot-access-token"]
  }), true);
  assert.equal(requestHasValidToken({ headers: { authorization: "Bearer wrong" } }, "secret-value"), false);
});

test("does not treat empty or malformed credentials as valid", () => {
  assert.equal(extractBearerToken("Basic abc"), "");
  assert.equal(safeTokenEqual("", ""), false);
  assert.equal(requestHasValidToken({ headers: {} }, ""), false);
});

test("OneBot X-Signature is an HMAC-SHA1 of the exact body", () => {
  const body = Buffer.from('{"post_type":"message","raw_message":"你好"}');
  const signature = `sha1=${createHmac("sha1", "secret-1").update(body).digest("hex")}`;
  assert.equal(hasOneBotSignatureHeader({ headers: { "x-signature": signature } }), true);
  assert.equal(hasOneBotSignatureHeader({ headers: { "x-signature": "sha1=nothex" } }), false);
  assert.equal(hasOneBotSignatureHeader({ headers: {} }), false);
  assert.equal(oneBotSignatureMatches(body, signature, "secret-1"), true);
  assert.equal(oneBotSignatureMatches(body, signature.toUpperCase().replace("SHA1=", "sha1="), "secret-1"), true);
  assert.equal(oneBotSignatureMatches(body, signature, "secret-2"), false);
  assert.equal(oneBotSignatureMatches(Buffer.from(`${body} `), signature, "secret-1"), false);
  assert.equal(oneBotSignatureMatches(body, signature, ""), false);
  assert.equal(oneBotSignatureMatches(body, "", "secret-1"), false);
});
