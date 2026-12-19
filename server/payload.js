import { bus, state } from "./db.js";

const storeCache = new Map();

// Registered first so caches are invalid before any stream listener runs.
bus.prependListener("flag", ({ env }) => storeCache.delete(env));
bus.prependListener("segment", ({ env }) => storeCache.delete(env));
bus.on("reset", () => storeCache.clear());

/** One flag as an SDK in `env` sees it. Archived or missing flags come back as deleted. */
export function sdkFlag(env, key) {
  const flag = state.flags[key];
  if (!flag) return { key, version: 0, deleted: true };
  const config = flag.environments[env];
  if (flag.archived) return { key, version: config.version, deleted: true };
  return {
    key,
    version: config.version,
    on: config.on,
    variations: flag.variations,
    offVariation: config.offVariation,
    fallthrough: config.fallthrough,
    targets: config.targets,
    rules: config.rules,
    prerequisites: config.prerequisites,
    salt: config.salt,
    trackEvents: config.trackEvents,
    clientSide: flag.clientSide,
  };
}

/** `{ flags, segments }` for `env`, shared by every stream until the next change. */
export function sdkStore(env) {
  let store = storeCache.get(env);
  if (!store) {
    const flags = {};
    for (const flag of Object.values(state.flags)) {
      if (!flag.archived) flags[flag.key] = sdkFlag(env, flag.key);
    }
    store = { flags, segments: state.segments[env] ?? {} };
    storeCache.set(env, store);
  }
  return store;
}
