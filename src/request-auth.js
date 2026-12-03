import { createHmac, timingSafeEqual } from "node:crypto";

export function requestHasValidToken(req, expectedToken, {
  alternativeHeaders = []
} = {}) {
  const expected = String(expectedToken || "");
  if (!expected) return false;
  const candidates = [
    extractBearerToken(req?.headers?.authorization),
    ...alternativeHeaders.map((name) => req?.headers?.[String(name).toLowerCase()])
  ];
  return candidates.some((candidate) => safeTokenEqual(candidate, expected));
}

export function extractBearerToken(value) {
  const match = String(value || "").match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

export function safeTokenEqual(value, expected) {
  const left = Buffer.from(String(value || ""));
  const right = Buffer.from(String(expected || ""));
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

// OneBot 11 HTTP POST signs each event body as `X-Signature: sha1=<hex>`
// (HMAC-SHA1 keyed with the shared secret). LuckyLilliaBot sends only this
// header, no bearer token, so the webhook checks it against the raw body.
export function hasOneBotSignatureHeader(req) {
  return /^sha1=[0-9a-f]{40}$/i.test(String(req?.headers?.["x-signature"] || "").trim());
}

export function oneBotSignatureMatches(rawBody, signatureHeader, secret) {
  const key = String(secret || "");
  const match = String(signatureHeader || "").trim().match(/^sha1=([0-9a-f]{40})$/i);
  if (!key || !match) return false;
  const expected = createHmac("sha1", key).update(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ""))).digest();
  const received = Buffer.from(match[1], "hex");
  return received.length === expected.length && timingSafeEqual(received, expected);
}
