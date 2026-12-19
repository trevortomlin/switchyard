import { randomBytes } from "node:crypto";
import { bus, state, touch } from "../db.js";
import { encrypt, randomToken, sha256 } from "../secrets.js";
import { HttpError, badRequest, checkKey, notFound, pick, shortId } from "../util.js";
import { validateDependents, validateEnvConfig, validateSegment, validateVariations } from "../validate.js";

const ENV_FIELDS = ["on", "offVariation", "fallthrough", "targets", "rules", "prerequisites", "trackEvents"];
const FLAG_FIELDS = ["name", "description", "tags", "temporary", "clientSide", "variations"];
const SEGMENT_FIELDS = ["name", "description", "included", "excluded", "rules"];
const MAX_AUDIT_ENTRIES = 1000;

export function getEnvironment(env) {
  const environment = state.environments.find((e) => e.key === env);
  if (!environment) notFound(`unknown environment: ${env}`);
  return environment;
}

export function getFlag(key) {
  if (!Object.hasOwn(state.flags, key)) notFound(`unknown flag: ${key}`);
  return state.flags[key];
}

export function getSegment(env, key) {
  getEnvironment(env);
  if (!Object.hasOwn(state.segments[env], key)) notFound(`unknown segment: ${key}`);
  return state.segments[env][key];
}

export function audit(entry) {
  const full = { id: shortId(), date: Date.now(), comment: "", env: null, ...entry };
  state.audit.unshift(full);
  if (state.audit.length > MAX_AUDIT_ENTRIES) state.audit.length = MAX_AUDIT_ENTRIES;
  bus.emit("audit", full);
  touch();
  return full;
}

function comment(value) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > 500) badRequest("comment must be text of at most 500 characters");
  return value;
}

function checkVersion(current, baseVersion, what) {
  if (baseVersion !== undefined && baseVersion !== null && baseVersion !== current.version) {
    throw new HttpError(409, `this ${what} changed since you loaded it (now version ${current.version}); reload and try again`);
  }
}

function patchFields(patch, allowed) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) badRequest("patch must be an object");
  const unknown = Object.keys(patch).filter((field) => !allowed.includes(field));
  if (unknown.length > 0) badRequest(`can't change ${unknown.join(", ")} here`);
  return pick(patch, allowed);
}

function withRuleIds(rules) {
  return rules.map((rule) => (typeof rule.id === "string" && rule.id ? rule : { ...rule, id: shortId() }));
}

/** Merge `patch` into a flag's targeting for `env` and validate it, without saving. */
export function previewTargeting({ flagKey, env, patch, baseVersion }) {
  const flag = getFlag(flagKey);
  getEnvironment(env);
  if (flag.archived) badRequest("this flag is archived; restore it first");
  const current = flag.environments[env];
  checkVersion(current, baseVersion, "flag");
  const next = { ...current, ...patchFields(patch, ENV_FIELDS) };
  next.rules = withRuleIds(Array.isArray(next.rules) ? next.rules : badRequest("rules must be a list"));
  validateEnvConfig(flag, next, env);
  return next;
}

/** Save a targeting change. Approval checks happen before this is called. */
export function applyTargeting({ flagKey, env, patch, baseVersion, actor, comment: note }) {
  const next = previewTargeting({ flagKey, env, patch, baseVersion });
  const flag = state.flags[flagKey];
  const before = flag.environments[env];
  const after = { ...next, version: before.version + 1 };
  flag.environments[env] = after;
  audit({ actor, action: "updated", kind: "flag", key: flagKey, env, comment: comment(note), before, after });
  bus.emit("flag", { env, key: flagKey });
  return after;
}

export function createFlag(input, actor) {
  checkKey(input.key, "flag");
  if (Object.hasOwn(state.flags, input.key)) throw new HttpError(409, `a flag called ${input.key} already exists`);
  const variations = input.variations ?? [false, true];
  validateVariations(variations);

  const isBoolean = typeof variations[0] === "boolean";
  const salt = randomBytes(4).toString("hex");
  const environments = {};
  for (const env of state.environments) {
    environments[env.key] = {
      on: false,
      offVariation: isBoolean ? variations.indexOf(false) : 0,
      fallthrough: { variation: isBoolean ? variations.indexOf(true) : 0 },
      targets: [],
      rules: [],
      prerequisites: [],
      trackEvents: false,
      salt,
      version: 1,
    };
  }

  const flag = {
    key: input.key,
    name: input.name || input.key,
    description: input.description ?? "",
    tags: input.tags ?? [],
    temporary: input.temporary ?? true,
    clientSide: input.clientSide ?? false,
    variations,
    archived: false,
    createdAt: Date.now(),
    createdBy: actor.name,
    environments,
  };
  checkSettings(flag);
  state.flags[flag.key] = flag;
  audit({ actor, action: "created", kind: "flag", key: flag.key });
  for (const env of Object.keys(environments)) bus.emit("flag", { env, key: flag.key });
  return flag;
}

export function previewFlagSettings(key, patch) {
  const flag = getFlag(key);
  const changes = patchFields(patch, FLAG_FIELDS);
  const next = { ...flag, ...changes };
  checkSettings(next);
  if (changes.variations) {
    validateVariations(next.variations);
    for (const env of state.environments) validateEnvConfig(next, next.environments[env.key], env.key);
    validateDependents(key, next.variations.length);
  }
  return changes;
}

export function applyFlagSettings({ flagKey, patch, actor, comment: note }) {
  const changes = previewFlagSettings(flagKey, patch);
  const flag = state.flags[flagKey];
  const before = pick(flag, FLAG_FIELDS);
  Object.assign(flag, changes);
  bumpAllEnvironments(flag);
  audit({ actor, action: "settings", kind: "flag", key: flagKey, comment: comment(note), before, after: pick(flag, FLAG_FIELDS) });
  return flag;
}

export function previewArchive(flagKey, archived) {
  const flag = getFlag(flagKey);
  if (flag.archived === archived) badRequest(archived ? "already archived" : "not archived");
  if (archived) {
    const dependents = Object.values(state.flags).filter(
      (other) => !other.archived && Object.values(other.environments).some((c) => c.prerequisites.some((p) => p.key === flagKey)),
    );
    if (dependents.length > 0) badRequest(`used as a prerequisite by ${dependents.map((f) => f.key).join(", ")}`);
  }
}

export function applyArchive({ flagKey, archived, actor, comment: note }) {
  previewArchive(flagKey, archived);
  const flag = state.flags[flagKey];
  flag.archived = archived;
  bumpAllEnvironments(flag);
  audit({ actor, action: archived ? "archived" : "restored", kind: "flag", key: flagKey, comment: comment(note) });
  return flag;
}

export function deleteFlag(key, actor) {
  const flag = getFlag(key);
  if (!flag.archived) badRequest("archive the flag before deleting it");
  delete state.flags[key];
  audit({ actor, action: "deleted", kind: "flag", key });
}

function bumpAllEnvironments(flag) {
  for (const env of Object.keys(flag.environments)) {
    flag.environments[env] = { ...flag.environments[env], version: flag.environments[env].version + 1 };
    bus.emit("flag", { env, key: flag.key });
  }
}

function checkSettings(flag) {
  if (typeof flag.name !== "string" || flag.name === "" || flag.name.length > 100) badRequest("name must be 1-100 characters");
  if (typeof flag.description !== "string" || flag.description.length > 1000) badRequest("description must be at most 1000 characters");
  if (!Array.isArray(flag.tags) || flag.tags.length > 20 || !flag.tags.every((t) => typeof t === "string" && t.length <= 40)) {
    badRequest("tags must be at most 20 short strings");
  }
  if (typeof flag.temporary !== "boolean") badRequest("temporary must be true or false");
  if (typeof flag.clientSide !== "boolean") badRequest("clientSide must be true or false");
}

export function createSegment(env, input, actor) {
  getEnvironment(env);
  checkKey(input.key, "segment");
  if (Object.hasOwn(state.segments[env], input.key)) throw new HttpError(409, `a segment called ${input.key} already exists in ${env}`);
  const segment = {
    key: input.key,
    name: input.name || input.key,
    description: typeof input.description === "string" ? input.description.slice(0, 1000) : "",
    contextKind: "user",
    included: [],
    excluded: [],
    rules: [],
    version: 1,
    createdAt: Date.now(),
  };
  validateSegment(segment, env);
  state.segments[env][segment.key] = segment;
  audit({ actor, action: "created", kind: "segment", key: segment.key, env });
  bus.emit("segment", { env, key: segment.key, version: segment.version });
  return segment;
}

export function previewSegment({ env, segmentKey, patch, baseVersion }) {
  const segment = getSegment(env, segmentKey);
  checkVersion(segment, baseVersion, "segment");
  const next = { ...segment, ...patchFields(patch, SEGMENT_FIELDS), version: segment.version + 1 };
  next.rules = withRuleIds(Array.isArray(next.rules) ? next.rules : badRequest("rules must be a list"));
  validateSegment(next, env);
  return next;
}

export function applySegment({ env, segmentKey, patch, baseVersion, actor, comment: note }) {
  const next = previewSegment({ env, segmentKey, patch, baseVersion });
  const before = state.segments[env][segmentKey];
  state.segments[env][segmentKey] = next;
  audit({ actor, action: "updated", kind: "segment", key: segmentKey, env, comment: comment(note), before, after: next });
  bus.emit("segment", { env, key: segmentKey, version: next.version });
  return next;
}

export function deleteSegment(env, key, actor) {
  const segment = getSegment(env, key);
  const usesIt = (rules) => rules.some((r) => r.clauses.some((c) => c.op === "segmentMatch" && c.values.includes(key)));
  const users = [
    ...Object.values(state.flags).filter((f) => usesIt(f.environments[env].rules)).map((f) => `flag ${f.key}`),
    ...Object.values(state.segments[env]).filter((s) => s.key !== key && usesIt(s.rules)).map((s) => `segment ${s.key}`),
  ];
  if (users.length > 0) badRequest(`still used by ${users.join(", ")}`);
  delete state.segments[env][key];
  audit({ actor, action: "deleted", kind: "segment", key, env });
  bus.emit("segment", { env, key, version: segment.version + 1 });
}

export function updateEnvironment(env, patch, actor) {
  const environment = getEnvironment(env);
  const changes = patchFields(patch, ["secureMode", "requireApproval", "allowedOrigins"]);
  for (const field of ["secureMode", "requireApproval"]) {
    if (field in changes && typeof changes[field] !== "boolean") badRequest(`${field} must be true or false`);
  }
  if ("allowedOrigins" in changes) {
    const origins = changes.allowedOrigins;
    if (!Array.isArray(origins) || origins.length > 50) badRequest("allowedOrigins must be a list of at most 50 origins");
    for (const origin of origins) {
      let parsed;
      try {
        parsed = new URL(origin);
      } catch {
        badRequest(`not an origin: ${origin}`);
      }
      if (parsed.origin !== origin) badRequest(`not an origin (scheme://host[:port] only): ${origin}`);
    }
  }
  Object.assign(environment, changes);
  audit({ actor, action: "settings", kind: "environment", key: env, env, after: pick(environment, ["secureMode", "requireApproval", "allowedOrigins"]) });
  return environment;
}

/** Replace the SDK key. Streams using the old key are closed. Returns the new key. */
export function rotateSdkKey(env, actor) {
  const environment = getEnvironment(env);
  const sdkKey = randomToken("sdk-");
  environment.sdkKeyHash = sha256(sdkKey);
  environment.sdkKeyEncrypted = encrypt(sdkKey);
  environment.sdkKeyHint = sdkKey.slice(-4);
  audit({ actor, action: "sdk-key-rotated", kind: "environment", key: env, env });
  bus.emit("sdk-key-rotated", { env });
  return sdkKey;
}
