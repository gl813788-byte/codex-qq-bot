import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  buildQqFavoriteStickerName,
  createQqStickerFavorites,
  detectQqStickerExtension,
  fingerprintQqSticker
} from "../src/qq-sticker-favorites.js";
import { extractQqStickerMd5FromUrl, normalizeQqAccountStickerCatalog } from "../src/qq-sticker-utils.js";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png-body")]);
const GIF = Buffer.concat([Buffer.from("GIF89a"), Buffer.from("gif-body")]);

async function withStore(run, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "qq-favorites-"));
  const stickerDir = join(dir, "qq-stickers");
  await import("node:fs/promises").then(({ mkdir }) => mkdir(stickerDir));
  const store = createQqStickerFavorites({
    stickerDir,
    indexPath: join(dir, "qq-sticker-favorites.json"),
    now: () => new Date("2026-12-03T12:00:00Z"),
    ...options
  });
  try {
    await run({ store, stickerDir, dir });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function accountUrl(md5) {
  return `https://p.qpic.cn/qq_expression/123456/123456_0_0_0_${md5.toUpperCase()}_0_0/0`;
}

test("pictures are typed by signature and fingerprinted by content", () => {
  assert.equal(detectQqStickerExtension(PNG), "png");
  assert.equal(detectQqStickerExtension(GIF), "gif");
  assert.equal(detectQqStickerExtension(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "jpg");
  assert.equal(detectQqStickerExtension(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")])), "webp");
  assert.equal(detectQqStickerExtension(Buffer.from("<svg/>")), "");
  const { md5, sha256 } = fingerprintQqSticker(PNG);
  assert.match(md5, /^[0-9a-f]{32}$/);
  assert.match(sha256, /^[0-9a-f]{64}$/);
});

test("favorite names come from the first tag, are file-safe and carry the hash", () => {
  assert.equal(buildQqFavoriteStickerName({ tags: ["狗头 保命"], md5: "abcdef1234" }), "收藏-狗头保命-abcdef");
  assert.equal(buildQqFavoriteStickerName({ name: "../a/b#c", md5: "0123456789" }), "收藏-abc-012345");
  assert.equal(buildQqFavoriteStickerName({ md5: "" }), "收藏-表情-sticker");
});

test("account favorite URLs expose the picture MD5", () => {
  const md5 = "0123456789abcdef0123456789abcdef";
  assert.equal(extractQqStickerMd5FromUrl(accountUrl(md5)), md5);
  assert.equal(extractQqStickerMd5FromUrl("https://p.qpic.cn/other/1"), "");
  const [item] = normalizeQqAccountStickerCatalog([accountUrl(md5)]);
  assert.equal(item.md5, md5);
});

test("saving locally writes one content-addressed file and refuses repeats", async () => {
  await withStore(async ({ store, stickerDir }) => {
    const first = await store.saveLocal(GIF, { name: "转圈", tags: ["转圈圈", "开心"], origin: { source: "market", emojiId: "e1", extra: "x" } });
    assert.equal(first.ok, true);
    assert.equal(first.duplicate, false);
    const { md5 } = fingerprintQqSticker(GIF);
    assert.equal(first.entry.file, `收藏-转圈圈-${md5.slice(0, 6)}.gif`);
    assert.equal(first.entry.animated, true);
    assert.deepEqual(first.entry.origin, { source: "market", emojiId: "e1" });
    assert.deepEqual(await readFile(join(stickerDir, first.entry.file)), GIF);
    assert.equal((await stat(join(stickerDir, first.entry.file))).mode & 0o777, 0o600);

    const again = await store.saveLocal(GIF, { name: "别的名字" });
    assert.equal(again.duplicate, true);
    assert.deepEqual((await readdir(stickerDir)).filter((name) => !name.endsWith(".tmp")), [first.entry.file]);

    assert.equal((await store.saveLocal(Buffer.from("not a picture"))).error, "type");
    assert.equal((await store.saveLocal(Buffer.alloc(0))).error, "size");
  });
});

test("the local library has a size and count limit", async () => {
  await withStore(async ({ store }) => {
    assert.equal((await store.saveLocal(PNG)).ok, true);
    const full = await store.saveLocal(GIF);
    assert.deepEqual([full.ok, full.error, full.limit], [false, "full", 1]);
  }, { maxItems: 1 });
  await withStore(async ({ store }) => {
    assert.equal((await store.saveLocal(PNG)).error, "size");
  }, { maxBytes: 4 });
});

test("duplicates are found in the account favorites, the index and hand-placed files", async () => {
  await withStore(async ({ store, stickerDir }) => {
    const png = fingerprintQqSticker(PNG).md5;
    const gif = fingerprintQqSticker(GIF).md5;
    assert.equal(await store.findDuplicate("not-md5"), null);
    assert.equal(await store.findDuplicate(png), null);

    const account = await store.findDuplicate(png, { accountCatalog: [{ name: "账号表情1", url: accountUrl(png), source: "account" }] });
    assert.equal(account.where, "account");

    await store.saveLocal(GIF, { tags: ["动图"] });
    assert.equal((await store.findDuplicate(gif)).where, "local");

    await writeFile(join(stickerDir, "手放的.png"), PNG);
    const handPlaced = await store.findDuplicate(png);
    assert.deepEqual(handPlaced, { where: "local", item: { file: "手放的.png", name: "手放的" } });
  });
});

test("account favorites keep their tags in the index", async () => {
  await withStore(async ({ store }) => {
    const md5 = "0123456789abcdef0123456789abcdef";
    await store.rememberAccountFavorite(md5, { name: "狗头", tags: ["狗头"] });
    const merged = await store.rememberAccountFavorite(md5.toUpperCase(), { tags: ["保命", "狗头"] });
    assert.equal(merged.storage, "account");
    assert.deepEqual(merged.tags, ["狗头", "保命"]);
    assert.equal(await store.rememberAccountFavorite("bad"), null);
  });
});

test("the catalog gets favorite tags and one entry per picture", async () => {
  await withStore(async ({ store, stickerDir }) => {
    const png = fingerprintQqSticker(PNG).md5;
    const gif = fingerprintQqSticker(GIF).md5;
    const savedGif = await store.saveLocal(GIF, { tags: ["动图"] });
    const savedPng = await store.saveLocal(PNG, { tags: ["静图"] });
    const accountMd5 = "0123456789abcdef0123456789abcdef";
    await store.rememberAccountFavorite(accountMd5, { tags: ["账号标签"] });
    const catalog = await store.decorate([
      { name: "账号表情1", url: accountUrl(accountMd5), source: "account", tags: [] },
      { name: "账号表情2", url: accountUrl(png), source: "account", tags: ["原生"] },
      { name: savedGif.entry.name, file: join(stickerDir, savedGif.entry.file) },
      { name: savedPng.entry.name, file: join(stickerDir, savedPng.entry.file) },
      { name: "别的", file: join(stickerDir, "别的.png") }
    ]);
    assert.deepEqual(catalog.map((item) => item.name), ["账号表情1", "账号表情2", savedGif.entry.name, "别的"],
      "the local PNG duplicates an account favorite and is left out");
    assert.deepEqual(catalog[0].tags, ["账号标签"]);
    assert.equal(catalog[0].md5, accountMd5);
    assert.deepEqual(catalog[1].tags, ["原生"], "native tags win");
    assert.equal(catalog[2].favorite, true);
    assert.equal(catalog[2].md5, gif);
    assert.deepEqual(catalog[2].tags, ["动图"]);
    assert.equal(catalog[2].animated, true);
    assert.equal(catalog[3].favorite, undefined);
  });
});

test("a malformed index is reported instead of being replaced", async () => {
  await withStore(async ({ store, dir }) => {
    await writeFile(join(dir, "qq-sticker-favorites.json"), "{not json");
    await assert.rejects(store.saveLocal(PNG), /Unable to read QQ sticker favorites/);
    assert.equal(await readFile(join(dir, "qq-sticker-favorites.json"), "utf8"), "{not json");
  });
});
