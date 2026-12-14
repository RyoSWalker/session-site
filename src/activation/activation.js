// アクティベーションキーの正規化と照合（DOM に触らない。Node でもテストできる）

export const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford Base32（I L O U を除く）
const PREFIX = "SESSION";
const BODY_LENGTH = 25;
const BODY_RE = new RegExp(`^[${ALPHABET}]{${BODY_LENGTH}}$`);

export const STORAGE_KEY = "session.activation";

/**
 * 入力を正規形 SESSION-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX に整える。
 * 大文字に変換し、空白とハイフンを取り除いてから組み直す。形式が違えば null。
 */
export function normalizeKey(input) {
  const compact = String(input).toUpperCase().replace(/[\s-]/g, "");
  if (!compact.startsWith(PREFIX)) return null;
  const body = compact.slice(PREFIX.length);
  if (!BODY_RE.test(body)) return null;
  return PREFIX + "-" + body.match(/.{5}/g).join("-");
}

/** 文字列の SHA-256 を 16 進で返す（Web Crypto） */
export async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 入力されたキーを照合する。通ればそのハッシュ、通らなければ null。
 * @param {string} input
 * @param {string[]} validHashes
 */
export async function checkKey(input, validHashes) {
  const key = normalizeKey(input);
  if (!key) return null;
  const hash = await sha256Hex(key);
  return validHashes.includes(hash) ? hash : null;
}

/** 保存済みのハッシュがまだ有効か（一覧から消えていれば無効） */
export function isStoredHashValid(stored, validHashes) {
  return typeof stored === "string" && validHashes.includes(stored);
}
