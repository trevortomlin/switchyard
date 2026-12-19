/** `{ flags: {}, segments: {} }` */
export function emptyStore() {
  return { flags: {}, segments: {} };
}

/**
 * Apply one stream message to `store` and return the items that changed, as
 * `[{ kind: "flags" | "segments", key }]`.
 *
 * An update whose version is not newer than the one held is ignored, so out-of-order messages
 * are harmless. Deletes leave a tombstone so an older patch can't bring the item back.
 */
export function applyStreamMessage(store, event, message) {
  if (event === "put") {
    const changed = [];
    for (const kind of ["flags", "segments"]) {
      const next = message.data[kind] ?? {};
      for (const key of new Set([...Object.keys(store[kind]), ...Object.keys(next)])) {
        if (store[kind][key]?.version !== next[key]?.version) changed.push({ kind, key });
      }
      store[kind] = { ...next };
    }
    return changed;
  }

  const [, kind, key] = message.path.split("/");
  if ((kind !== "flags" && kind !== "segments") || !key || key === "__proto__") return [];
  const current = store[kind][key];

  if (event === "patch") {
    if (current && current.version >= message.data.version) return [];
    store[kind][key] = message.data;
    return [{ kind, key }];
  }
  if (event === "delete") {
    if (current && current.version >= message.version) return [];
    store[kind][key] = { key, version: message.version, deleted: true };
    return [{ kind, key }];
  }
  return [];
}
