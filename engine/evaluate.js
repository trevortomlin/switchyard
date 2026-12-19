import { createHash } from "node:crypto";
import { getContext, validateContext } from "../sdk/shared/context.js";
import { OPERATORS } from "./operators.js";

/**
 * Evaluate `flag` for `context` against `store` (`{ flags, segments }` for one environment).
 *
 * Checks run in order: off, prerequisites, individual targets, rules (first match wins),
 * then the default rule. Returns `{ value, variation, reason }`. On error, `value` and
 * `variation` are null and `reason` is `{ kind: "ERROR", errorKind }`, so the caller can
 * use its fallback.
 */
export function evaluate(flag, context, store) {
  if (!flag || flag.deleted) return errorResult("FLAG_NOT_FOUND");
  if (validateContext(context)) return errorResult("USER_NOT_SPECIFIED");
  return evaluateFlag(flag, context, store, new Set());
}

/**
 * Evaluate every flag in `store`. With `clientSideOnly`, skips flags not available to
 * client-side SDKs. Each result also carries the flag's `version` and `trackEvents`.
 */
export function evaluateAll(store, context, { clientSideOnly = false } = {}) {
  const out = {};
  for (const flag of Object.values(store.flags)) {
    if (flag.deleted || (clientSideOnly && !flag.clientSide)) continue;
    out[flag.key] = { ...evaluate(flag, context, store), version: flag.version, trackEvents: flag.trackEvents };
  }
  return out;
}

function evaluateFlag(flag, context, store, path) {
  if (!flag.on) return result(flag, flag.offVariation, { kind: "OFF" });

  const failed = failedPrerequisite(flag, context, store, path);
  if (failed) return result(flag, flag.offVariation, { kind: "PREREQUISITE_FAILED", prerequisiteKey: failed });

  for (const target of flag.targets) {
    const part = getContext(context, target.contextKind ?? "user");
    if (part && target.values.includes(part.key)) return result(flag, target.variation, { kind: "TARGET_MATCH" });
  }

  for (const [ruleIndex, rule] of flag.rules.entries()) {
    if (clausesMatch(rule.clauses, context, store, new Set())) {
      return result(flag, serve(rule, flag, context), { kind: "RULE_MATCH", ruleIndex, ruleId: rule.id });
    }
  }

  return result(flag, serve(flag.fallthrough, flag, context), { kind: "FALLTHROUGH" });
}

/** `path` holds the flags on the current evaluation path, so a cycle fails instead of recursing forever. */
function failedPrerequisite(flag, context, store, path) {
  path.add(flag.key);
  try {
    for (const prereq of flag.prerequisites) {
      const other = Object.hasOwn(store.flags, prereq.key) ? store.flags[prereq.key] : undefined;
      if (!other || other.deleted || path.has(prereq.key) || !other.on) return prereq.key;
      if (evaluateFlag(other, context, store, path).variation !== prereq.variation) return prereq.key;
    }
    return null;
  } finally {
    path.delete(flag.key);
  }
}

function clausesMatch(clauses, context, store, segmentPath) {
  return clauses.every((clause) => clauseMatches(clause, context, store, segmentPath));
}

function clauseMatches(clause, context, store, segmentPath) {
  if (clause.op === "segmentMatch") {
    const inAny = clause.values.some((key) => Object.hasOwn(store.segments, key) && inSegment(store.segments[key], context, store, segmentPath));
    return clause.negate ? !inAny : inAny;
  }

  // A missing context kind or attribute never matches, even when negated.
  const part = getContext(context, clause.contextKind ?? "user");
  if (!part) return false;
  const actual = clause.attribute === "kind" ? part.kind : part[clause.attribute];
  const test = OPERATORS[clause.op];
  if (actual === undefined || actual === null || !test) return false;

  const actualValues = Array.isArray(actual) ? actual : [actual];
  const matched = actualValues.some((a) => clause.values.some((expected) => test(a, expected)));
  return clause.negate ? !matched : matched;
}

function inSegment(segment, context, store, segmentPath) {
  if (!segment || segment.deleted || segmentPath.has(segment.key)) return false;
  const part = getContext(context, segment.contextKind ?? "user");
  if (part && segment.included.includes(part.key)) return true;
  if (part && segment.excluded.includes(part.key)) return false;

  segmentPath.add(segment.key);
  try {
    return segment.rules.some((rule) => clausesMatch(rule.clauses, context, store, segmentPath));
  } finally {
    segmentPath.delete(segment.key);
  }
}

function serve(variationOrRollout, flag, context) {
  const { rollout } = variationOrRollout;
  if (rollout === undefined) return variationOrRollout.variation;

  const bucket = bucketContext(flag, context, rollout.contextKind, rollout.bucketBy) * 100;
  let total = 0;
  for (const { variation, weight } of rollout.variations) {
    total += weight;
    if (bucket < total) return variation;
  }
  return rollout.variations.at(-1).variation;
}

/**
 * Map a context to a stable number in [0, 1) by hashing "flagKey.salt.value", where value is
 * the `bucketBy` attribute of the `contextKind` part. Stable buckets mean raising a rollout
 * percentage only adds contexts. A context without that attribute lands in bucket 0.
 */
export function bucketContext(flag, context, contextKind = "user", bucketBy = "key") {
  const value = getContext(context, contextKind)?.[bucketBy];
  if (typeof value !== "string" && !Number.isInteger(value)) return 0;
  const hash = createHash("sha1").update(`${flag.key}.${flag.salt}.${value}`).digest("hex");
  return parseInt(hash.slice(0, 15), 16) / 0x1000000000000000;
}

function result(flag, variation, reason) {
  if (!Number.isInteger(variation) || variation < 0 || variation >= flag.variations.length) {
    return errorResult("MALFORMED_FLAG");
  }
  return { value: flag.variations[variation], variation, reason };
}

function errorResult(errorKind) {
  return { value: null, variation: null, reason: { kind: "ERROR", errorKind } };
}
