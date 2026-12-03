// Sticker favorites kept by the Hub itself.
//
// /收藏表情 saves to the QQ account when the protocol side can, and otherwise
// (or when that fails) stores the picture in the local sticker library
// (data/qq-stickers), which the catalog, #ref selection and send-path checks
// already cover. Either way the favorite is recorded here by content MD5 with
// its QQ-provided tags, so:
// - a sticker already in the account favorites or the local library (index
//   or files placed there by hand) is never added twice;
// - account favorites get their tags back on protocol sides that cannot
//   label them natively (LuckyLilliaBot);
// - a local copy whose content is also an account favorite is hidden from
//   the catalog, keeping one entry per picture.
// The index stores names, tags, hashes and origin ids only, never chat text.

import { createHash } from "node:crypto";
import { readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { serializeFileOperation, writeJsonAtomically } from "./file-store.js";
import { normalizeQqStickerTags } from "./qq-sticker-label-store.js";
import { extractQqStickerMd5FromUrl } from "./qq-sticker-utils.js";

const DEFAULT_MAX_ITEMS = 300;
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const LOCAL_SCAN_LIMIT = 500;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);

export function fingerprintQqSticker(buffer) {
  return {
    md5: createHash("md5").update(buffer).digest("hex"),
    sha256: createHash("sha256").update(buffer).digest("hex")
  };
}

// Picture type from the file signature; the name is never trusted.
export function detectQqStickerExtension(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.alloc(0);
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("latin1"))) return "gif";
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  return "";
}

export function buildQqFavoriteStickerName({ tags = [], name = "", md5 = "" } = {}) {
  const label = [...normalizeQqStickerTags(tags), String(name || "")]
    .map((value) => String(value || "")
      .replace(/[\\/:*?"<>|#\u0000-\u001f\s]+/g, "")
      .replace(/^[.\-_]+/, "")
      .slice(0, 16))
    .find(Boolean) || "表情";
  return `收藏-${label}-${String(md5 || "").slice(0, 6) || "sticker"}`;
}

export function createQqStickerFavorites({
  stickerDir,
  indexPath,
  now = () => new Date(),
  maxItems = DEFAULT_MAX_ITEMS,
  maxBytes = DEFAULT_MAX_BYTES
} = {}) {
  if (!stickerDir) throw new Error("QQ sticker favorites require stickerDir");
  if (!indexPath) throw new Error("QQ sticker favorites require indexPath");
  let snapshot = null;
  const fileHashCache = new Map();

  async function load() {
    if (!snapshot) snapshot = await readIndex(indexPath);
    return snapshot;
  }

  function mutate(operation) {
    return serializeFileOperation(indexPath, async () => {
      const state = await readIndex(indexPath);
      const result = await operation(state);
      state.updatedAt = now().toISOString();
      await writeJsonAtomically(indexPath, state);
      snapshot = state;
      return result;
    });
  }

  // MD5 of every picture in the local library, including files placed there
  // by hand; cached by name, size and modification time.
  async function localFileHashes() {
    const entries = await readdir(stickerDir, { withFileTypes: true }).catch(() => []);
    const hashes = new Map();
    for (const entry of entries.slice(0, LOCAL_SCAN_LIMIT)) {
      if (!entry.isFile() || !IMAGE_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue;
      const path = join(stickerDir, entry.name);
      const info = await stat(path).catch(() => null);
      if (!info || info.size <= 0 || info.size > maxBytes) continue;
      const cacheKey = `${entry.name}:${info.size}:${info.mtimeMs}`;
      let md5 = fileHashCache.get(cacheKey);
      if (!md5) {
        const content = await readFile(path).catch(() => null);
        if (!content) continue;
        md5 = fingerprintQqSticker(content).md5;
        fileHashCache.set(cacheKey, md5);
      }
      hashes.set(md5, entry.name);
    }
    return hashes;
  }

  return {
    async get(md5) {
      const state = await load();
      return state.items[String(md5 || "").toLowerCase()] || null;
    },

    // Where a picture with this MD5 already is: the account favorites (from
    // the given catalog), a local favorite, or a file in the library.
    async findDuplicate(md5, { accountCatalog = [] } = {}) {
      const key = String(md5 || "").toLowerCase();
      if (!/^[0-9a-f]{32}$/.test(key)) return null;
      const account = (Array.isArray(accountCatalog) ? accountCatalog : [])
        .find((item) => accountStickerMd5(item) === key);
      if (account) return { where: "account", item: account };
      const state = await load();
      const entry = state.items[key];
      if (entry?.storage === "local" && entry.file && await fileExists(join(stickerDir, entry.file))) {
        return { where: "local", item: entry };
      }
      const fileName = (await localFileHashes()).get(key);
      if (fileName) return { where: "local", item: { file: fileName, name: basename(fileName, extname(fileName)) } };
      return null;
    },

    async saveLocal(buffer, { name = "", tags = [], origin = {} } = {}) {
      const content = Buffer.isBuffer(buffer) ? buffer : Buffer.alloc(0);
      if (!content.length || content.length > maxBytes) return { ok: false, error: "size" };
      const ext = detectQqStickerExtension(content);
      if (!ext) return { ok: false, error: "type" };
      const { md5, sha256 } = fingerprintQqSticker(content);
      return mutate(async (state) => {
        const existing = state.items[md5];
        if (existing?.storage === "local" && existing.file && await fileExists(join(stickerDir, existing.file))) {
          return { ok: true, duplicate: true, entry: existing };
        }
        const localCount = Object.values(state.items).filter((item) => item.storage === "local").length;
        if (localCount >= maxItems) return { ok: false, error: "full", limit: maxItems };
        const normalizedTags = normalizeQqStickerTags(tags);
        const fileName = `${buildQqFavoriteStickerName({ tags: normalizedTags, name, md5 })}.${ext}`;
        const target = join(stickerDir, fileName);
        const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
        await writeFile(temporary, content, { flag: "wx", mode: 0o600 });
        try {
          await rename(temporary, target);
        } catch (error) {
          await unlink(temporary).catch(() => {});
          throw error;
        }
        const entry = {
          md5,
          sha256,
          storage: "local",
          file: fileName,
          name: basename(fileName, `.${ext}`),
          tags: normalizedTags,
          animated: ext === "gif",
          size: content.length,
          origin: normalizeOrigin(origin),
          addedAt: now().toISOString()
        };
        state.items[md5] = entry;
        return { ok: true, duplicate: false, entry, path: target };
      });
    },

    // An account favorite's tags, kept here when the protocol side cannot
    // label it (or as the Hub's own copy when it can).
    async rememberAccountFavorite(md5, { name = "", tags = [], origin = {} } = {}) {
      const key = String(md5 || "").toLowerCase();
      if (!/^[0-9a-f]{32}$/.test(key)) return null;
      return mutate((state) => {
        const previous = state.items[key] || {};
        const entry = {
          ...previous,
          md5: key,
          storage: previous.storage === "local" ? "local" : "account",
          name: previous.name || String(name || "").slice(0, 40),
          tags: normalizeQqStickerTags([...(previous.tags || []), ...normalizeQqStickerTags(tags)]),
          origin: previous.origin || normalizeOrigin(origin),
          addedAt: previous.addedAt || now().toISOString(),
          accountAt: now().toISOString()
        };
        state.items[key] = entry;
        return entry;
      });
    },

    // Adds favorite tags and markers to a merged catalog and keeps one entry
    // per picture: a local favorite that is also an account favorite is left
    // out, because the account copy is the one QQ shows as favorite.
    async decorate(catalog = []) {
      const state = await load();
      const list = Array.isArray(catalog) ? catalog : [];
      const byFile = new Map(Object.values(state.items)
        .filter((item) => item.storage === "local" && item.file)
        .map((item) => [item.file, item]));
      const accountMd5s = new Set(list.map(accountStickerMd5).filter(Boolean));
      const output = [];
      for (const item of list) {
        const accountMd5 = accountStickerMd5(item);
        if (accountMd5) {
          const favorite = state.items[accountMd5];
          output.push(favorite?.tags?.length && !(item.tags || []).length
            ? { ...item, md5: accountMd5, tags: favorite.tags, description: item.description || `收藏时的标签：${favorite.tags.join("、")}` }
            : { ...item, md5: item.md5 || accountMd5 });
          continue;
        }
        const favorite = item?.file ? byFile.get(basename(String(item.file))) : null;
        if (!favorite) {
          output.push(item);
          continue;
        }
        if (accountMd5s.has(favorite.md5)) continue;
        output.push({
          ...item,
          md5: favorite.md5,
          favorite: true,
          animated: item.animated ?? favorite.animated,
          tags: (item.tags || []).length ? item.tags : favorite.tags,
          description: item.description || (favorite.tags.length ? `收藏时的标签：${favorite.tags.join("、")}` : "本地收藏表情")
        });
      }
      return output;
    }
  };
}

function accountStickerMd5(item) {
  if (!item?.url) return "";
  const md5 = String(item.md5 || "").trim().toLowerCase();
  return /^[0-9a-f]{32}$/.test(md5) ? md5 : extractQqStickerMd5FromUrl(item.url);
}

function normalizeOrigin(origin = {}) {
  const out = {};
  for (const key of ["source", "emojiId", "packageId"]) {
    const value = String(origin?.[key] ?? "").trim().slice(0, 64);
    if (value) out[key] = value;
  }
  return out;
}

async function fileExists(path) {
  return Boolean((await stat(path).catch(() => null))?.isFile());
}

async function readIndex(indexPath) {
  try {
    const parsed = JSON.parse(await readFile(indexPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("root must be an object");
    return {
      version: 1,
      updatedAt: parsed.updatedAt || null,
      items: parsed.items && typeof parsed.items === "object" && !Array.isArray(parsed.items) ? parsed.items : {}
    };
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, updatedAt: null, items: {} };
    throw new Error(`Unable to read QQ sticker favorites: ${error.message}`);
  }
}
