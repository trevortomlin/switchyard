import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_LENGTH = 32;

let masterKey = null;

/**
 * Load the key used to encrypt secrets at rest: from `envValue` (base64), else from `file`
 * (created with mode 0600 on first run), else a random key that lives only in memory.
 */
export function loadMasterKey({ envValue, file } = {}) {
  if (envValue) {
    masterKey = Buffer.from(envValue, "base64");
    if (masterKey.length !== KEY_LENGTH) throw new Error("SWITCHYARD_SECRET_KEY must be 32 bytes, base64 encoded");
    return;
  }
  if (file) {
    try {
      masterKey = Buffer.from(readFileSync(file, "utf8").trim(), "base64");
      return;
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
    masterKey = randomBytes(KEY_LENGTH);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, masterKey.toString("base64"), { mode: 0o600, flag: "wx" });
    return;
  }
  masterKey = randomBytes(KEY_LENGTH);
}

/** AES-256-GCM. Returns "v1.iv.tag.ciphertext" in base64url. */
export function encrypt(plaintext) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), ciphertext].map((part) => (typeof part === "string" ? part : part.toString("base64url"))).join(".");
}

export function decrypt(value) {
  const [version, iv, tag, ciphertext] = value.split(".");
  if (version !== "v1") throw new Error("unknown secret format");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
}

function key() {
  if (!masterKey) throw new Error("master key not loaded");
  return masterKey;
}

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function randomToken(prefix = "", bytes = 24) {
  return `${prefix}${randomBytes(bytes).toString("base64url")}`;
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ""));
  const y = Buffer.from(String(b ?? ""));
  return x.length === y.length && timingSafeEqual(x, y);
}

function formatHash(salt, hash) {
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  return formatHash(salt, await scryptAsync(password, salt, KEY_LENGTH, SCRYPT));
}

export function hashPasswordSync(password) {
  const salt = randomBytes(16);
  return formatHash(salt, scryptSync(password, salt, KEY_LENGTH, SCRYPT));
}

export async function verifyPassword(password, stored) {
  const [scheme, N, r, p, salt, expected] = stored.split("$");
  if (scheme !== "scrypt") return false;
  const options = { N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem };
  const actual = await scryptAsync(password, Buffer.from(salt, "base64url"), KEY_LENGTH, options);
  return timingSafeEqual(actual, Buffer.from(expected, "base64url"));
}
