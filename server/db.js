import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { EventEmitter } from "node:events";
import { seed } from "./seed.js";

/**
 * Change notifications inside the process:
 *   flag { env, key }, segment { env, key, version }, audit entry, sdk-key-rotated { env },
 *   admin (anything changed), insights (env), reset (state replaced).
 */
export const bus = new EventEmitter();
bus.setMaxListeners(0);

export let state;
let file = null;

/**
 * Load `path`, or create it from seed data. Without a path, state lives in memory only.
 * Returns `{ created, initialPassword }`; `initialPassword` is set when a new admin was made.
 */
export function initDb({ path, demo = false } = {}) {
  file = path ?? null;
  if (file) {
    try {
      state = JSON.parse(readFileSync(file, "utf8"));
      bus.emit("reset");
      return { created: false };
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  }
  const seeded = seed({ demo });
  state = seeded.state;
  save();
  bus.emit("reset");
  return { created: true, initialPassword: seeded.initialPassword };
}

/** Write durably before returning: temp file, fsync, rename. */
export function writeFileAtomic(path, contents) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.tmp`;
  const fd = openSync(temp, "w", 0o600);
  try {
    writeSync(fd, contents);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, path);
}

export function save() {
  if (file) writeFileAtomic(file, JSON.stringify(state));
}

export function touch() {
  save();
  bus.emit("admin");
}
