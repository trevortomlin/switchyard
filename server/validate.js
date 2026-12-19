import { OPERATORS, regexProblem } from "../engine/operators.js";
import { state } from "./db.js";
import { badRequest } from "./util.js";

const MAX_VARIATIONS = 20;
const MAX_TARGET_VALUES = 10_000;
const MAX_RULES = 100;
const MAX_CLAUSE_VALUES = 1000;

export function validateVariations(variations) {
  if (!Array.isArray(variations) || variations.length < 2) badRequest("a flag needs at least 2 variations");
  if (variations.length > MAX_VARIATIONS) badRequest(`a flag can have at most ${MAX_VARIATIONS} variations`);
  const types = new Set(variations.map((v) => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v)));
  if (types.size > 1) badRequest("all variations must have the same type");
  if (new Set(variations.map((v) => JSON.stringify(v))).size !== variations.length) badRequest("variations must be different");
  if (JSON.stringify(variations).length > 32 * 1024) badRequest("variations are too large");
}

export function validateEnvConfig(flag, config, env) {
  const count = flag.variations.length;
  const variationIndex = (value, where) => {
    if (!Number.isInteger(value) || value < 0 || value >= count) badRequest(`${where}: variation must be 0 to ${count - 1}`);
  };

  if (typeof config.on !== "boolean") badRequest("on must be true or false");
  if (typeof config.trackEvents !== "boolean") badRequest("trackEvents must be true or false");
  variationIndex(config.offVariation, "off variation");
  validateServe(config.fallthrough, variationIndex, "default rule");

  let targetValues = 0;
  list(config.targets, "targets").forEach((target, i) => {
    variationIndex(target.variation, `target ${i + 1}`);
    contextKind(target.contextKind, `target ${i + 1}`);
    if (!Array.isArray(target.values) || !target.values.every((v) => typeof v === "string")) badRequest(`target ${i + 1}: values must be context keys`);
    targetValues += target.values.length;
  });
  if (targetValues > MAX_TARGET_VALUES) badRequest(`at most ${MAX_TARGET_VALUES} individual targets`);

  list(config.rules, "rules", MAX_RULES).forEach((rule, i) => {
    validateClauses(rule.clauses, env, `rule ${i + 1}`);
    validateServe(rule, variationIndex, `rule ${i + 1}`);
  });

  list(config.prerequisites, "prerequisites").forEach((prereq, i) => {
    if (prereq.key === flag.key) badRequest("a flag can't be its own prerequisite");
    if (typeof prereq.key !== "string" || !Object.hasOwn(state.flags, prereq.key)) badRequest(`prerequisite ${i + 1}: unknown flag ${prereq.key}`);
    const other = state.flags[prereq.key];
    if (!Number.isInteger(prereq.variation) || prereq.variation < 0 || prereq.variation >= other.variations.length) {
      badRequest(`prerequisite ${i + 1}: ${prereq.key} has no variation ${prereq.variation}`);
    }
  });
  if (prerequisitesLoop(flag.key, config.prerequisites)) badRequest("these prerequisites would make a flag depend on itself");
}

export function validateDependents(flagKey, variationCount) {
  for (const other of Object.values(state.flags)) {
    for (const [env, config] of Object.entries(other.environments)) {
      for (const prereq of config.prerequisites) {
        if (prereq.key === flagKey && prereq.variation >= variationCount) {
          badRequest(`${other.key} in ${env} needs variation ${prereq.variation} of this flag`);
        }
      }
    }
  }
}

export function validateSegment(segment, env) {
  for (const field of ["included", "excluded"]) {
    if (!Array.isArray(segment[field]) || !segment[field].every((v) => typeof v === "string")) badRequest(`${field} must be context keys`);
  }
  if (segment.included.length + segment.excluded.length > MAX_TARGET_VALUES) badRequest(`at most ${MAX_TARGET_VALUES} keys per segment`);
  if (typeof segment.name !== "string" || segment.name === "") badRequest("a segment needs a name");
  list(segment.rules, "rules", MAX_RULES).forEach((rule, i) => {
    validateClauses(rule.clauses, env, `segment rule ${i + 1}`);
    if (rule.clauses.some((c) => c.op === "segmentMatch" && c.values.includes(segment.key))) badRequest("a segment can't include itself");
  });
}

function validateServe(serve, variationIndex, where) {
  const hasVariation = serve?.variation !== undefined;
  const hasRollout = serve?.rollout !== undefined;
  if (hasVariation === hasRollout) badRequest(`${where}: set either variation or rollout`);
  if (hasVariation) return variationIndex(serve.variation, where);

  const { variations, bucketBy = "key" } = serve.rollout;
  contextKind(serve.rollout.contextKind, where);
  if (typeof bucketBy !== "string" || bucketBy === "") badRequest(`${where}: bucketBy must be an attribute name`);
  if (!Array.isArray(variations) || variations.length === 0) badRequest(`${where}: rollout needs variations`);
  let total = 0;
  for (const { variation, weight } of variations) {
    variationIndex(variation, `${where} rollout`);
    if (typeof weight !== "number" || !Number.isFinite(weight) || weight < 0) badRequest(`${where}: weights must be 0 or more`);
    total += weight;
  }
  if (Math.abs(total - 100) > 0.001) badRequest(`${where}: weights add up to ${total}, not 100`);
}

function validateClauses(clauses, env, where) {
  list(clauses, `${where} clauses`, 50);
  if (clauses.length === 0) badRequest(`${where}: needs at least one clause`);
  for (const clause of clauses) {
    if (!Array.isArray(clause.values) || clause.values.length === 0) badRequest(`${where}: a clause needs values`);
    if (clause.values.length > MAX_CLAUSE_VALUES) badRequest(`${where}: at most ${MAX_CLAUSE_VALUES} values per clause`);
    if (clause.negate !== undefined && typeof clause.negate !== "boolean") badRequest(`${where}: negate must be true or false`);
    contextKind(clause.contextKind, where);
    if (clause.op === "segmentMatch") {
      for (const key of clause.values) {
        if (typeof key !== "string" || !Object.hasOwn(state.segments[env] ?? {}, key)) badRequest(`${where}: no segment ${key} in ${env}`);
      }
      continue;
    }
    if (!Object.hasOwn(OPERATORS, clause.op)) badRequest(`${where}: unknown operator ${clause.op}`);
    if (typeof clause.attribute !== "string" || clause.attribute === "") badRequest(`${where}: a clause needs an attribute`);
    if (!clause.values.every((v) => ["string", "number", "boolean"].includes(typeof v))) badRequest(`${where}: clause values must be strings, numbers or booleans`);
    if (clause.op === "matches") {
      for (const pattern of clause.values) {
        const problem = regexProblem(pattern);
        if (problem) badRequest(`${where}: regex ${JSON.stringify(pattern)}: ${problem}`);
      }
    }
  }
}

function contextKind(kind, where) {
  if (kind !== undefined && (typeof kind !== "string" || !/^[a-z][a-z0-9_-]{0,31}$/i.test(kind) || kind === "multi")) {
    badRequest(`${where}: invalid context kind`);
  }
}

function list(value, name, max = 1000) {
  if (!Array.isArray(value)) badRequest(`${name} must be a list`);
  if (value.length > max) badRequest(`${name}: at most ${max}`);
  return value;
}

function prerequisitesLoop(startKey, prerequisites) {
  const stack = prerequisites.map((p) => p.key);
  const seen = new Set();
  while (stack.length > 0) {
    const key = stack.pop();
    if (key === startKey) return true;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!Object.hasOwn(state.flags, key)) continue;
    for (const config of Object.values(state.flags[key].environments)) {
      for (const prereq of config.prerequisites) stack.push(prereq.key);
    }
  }
  return false;
}
