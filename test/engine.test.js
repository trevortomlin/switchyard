import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate } from "../engine/evaluate.js";
import { OPERATORS, regexProblem } from "../engine/operators.js";
import { canonicalKey } from "../sdk/shared/context.js";

function flag(overrides) {
  return {
    key: "f",
    version: 1,
    on: true,
    variations: [false, true],
    offVariation: 0,
    fallthrough: { variation: 0 },
    targets: [],
    rules: [],
    prerequisites: [],
    salt: "s",
    ...overrides,
  };
}

const store = (flags = {}, segments = {}) => ({ flags, segments });
const bob = { kind: "multi", user: { key: "bob", country: "CA", appVersion: "2.4.1", tags: ["a", "b"] }, organization: { key: "acme", plan: "enterprise" } };

test("operators: semver, dates, regex, numbers", () => {
  assert.ok(OPERATORS.semVerGreaterThan("2.4.1", "2.0.0"));
  assert.ok(!OPERATORS.semVerGreaterThan("2.0.0", "2.0.0"));
  assert.ok(OPERATORS.semVerLessThan("2.0.0-beta", "2.0.0"));
  assert.ok(OPERATORS.semVerEqual("2", "2.0.0"));
  assert.ok(OPERATORS.before("2020-01-01", "2021-01-01"));
  assert.ok(OPERATORS.after(Date.parse("2022-01-01"), "2021-01-01"));
  assert.ok(OPERATORS.matches("bob@acme.test", "@acme\\.test$"));
  assert.ok(!OPERATORS.matches("x", "("));
  assert.ok(OPERATORS.greaterThanOrEqual("10", 10));
  assert.ok(!OPERATORS.lessThan("abc", 5));
});

test("regex patterns with catastrophic backtracking are refused", () => {
  for (const ok of ["@acme\\.test$", "^[a-z0-9._-]+@example\\.(com|dev)$", "^v\\d+\\.\\d+", "(ab)+", "a{2}b"]) {
    assert.equal(regexProblem(ok), null, ok);
  }
  for (const bad of ["(a+)+$", "(a|aa)*", "(x*y*)+", "(\\w+\\s?)*$", "(a)\\1", "(?=a)b", "(?<!a)b", "a*b*c*d*", "(", "x".repeat(201)]) {
    assert.notEqual(regexProblem(bad), null, bad);
  }
  assert.equal(OPERATORS.matches("a".repeat(30) + "!", "(a+)+$"), false, "unsafe patterns never run");
  assert.equal(OPERATORS.matches("x".repeat(300), "^x+$"), false, "long inputs are not matched");
});

test("rules match attributes of the right context kind", () => {
  const f = flag({
    rules: [{ id: "ent", clauses: [{ contextKind: "organization", attribute: "plan", op: "in", values: ["enterprise"] }], variation: 1 }],
  });
  const r = evaluate(f, bob, store());
  assert.deepEqual([r.value, r.reason.kind, r.reason.ruleId], [true, "RULE_MATCH", "ent"]);
  assert.equal(evaluate(f, { key: "solo" }, store()).reason.kind, "FALLTHROUGH");
});

test("array attributes match any element; negate flips; missing attribute never matches", () => {
  const rule = (clause) => flag({ rules: [{ id: "r", clauses: [clause], variation: 1 }] });
  assert.equal(evaluate(rule({ attribute: "tags", op: "in", values: ["b"] }), bob, store()).value, true);
  assert.equal(evaluate(rule({ attribute: "country", op: "in", values: ["US"], negate: true }), bob, store()).value, true);
  assert.equal(evaluate(rule({ attribute: "missing", op: "in", values: ["x"], negate: true }), bob, store()).value, false);
});

test("targets work per context kind", () => {
  const f = flag({ targets: [{ contextKind: "organization", variation: 1, values: ["acme"] }] });
  assert.equal(evaluate(f, bob, store()).reason.kind, "TARGET_MATCH");
});

test("segments: included wins, then excluded, then rules", () => {
  const seg = { key: "beta", contextKind: "user", included: ["carol"], excluded: ["bob"], rules: [{ clauses: [{ attribute: "country", op: "in", values: ["CA"] }] }] };
  const f = flag({ rules: [{ id: "r", clauses: [{ attribute: "", op: "segmentMatch", values: ["beta"] }], variation: 1 }] });
  const s = store({}, { beta: seg });
  assert.equal(evaluate(f, { key: "carol" }, s).value, true);
  assert.equal(evaluate(f, bob, s).value, false, "excluded even though the rule matches");
  assert.equal(evaluate(f, { key: "dan", country: "CA" }, s).value, true);
});

test("rollouts are stable, close to the weights, and can bucket by organization", () => {
  const f = flag({ fallthrough: { rollout: { contextKind: "user", variations: [{ variation: 1, weight: 30 }, { variation: 0, weight: 70 }] } } });
  let on = 0;
  for (let i = 0; i < 10_000; i++) {
    const ctx = { key: `u${i}` };
    const first = evaluate(f, ctx, store()).value;
    assert.equal(evaluate(f, ctx, store()).value, first);
    if (first) on++;
  }
  assert.ok(on > 2800 && on < 3200, `got ${on / 100}%`);

  const byOrg = flag({ fallthrough: { rollout: { contextKind: "organization", variations: [{ variation: 1, weight: 50 }, { variation: 0, weight: 50 }] } } });
  const results = new Set();
  for (let i = 0; i < 50; i++) {
    results.add(evaluate(byOrg, { kind: "multi", user: { key: `u${i}` }, organization: { key: "acme" } }, store()).value);
  }
  assert.equal(results.size, 1, "everyone in one organization gets the same answer");
});

test("raising a rollout only adds people", () => {
  const at = (w) => flag({ fallthrough: { rollout: { variations: [{ variation: 1, weight: w }, { variation: 0, weight: 100 - w }] } } });
  for (let i = 0; i < 2000; i++) {
    const ctx = { key: `u${i}` };
    if (evaluate(at(10), ctx, store()).value) assert.equal(evaluate(at(50), ctx, store()).value, true);
  }
});

test("prerequisites: diamond shape works, loops fail safely", () => {
  const d = flag({ key: "d", fallthrough: { variation: 1 } });
  const b = flag({ key: "b", fallthrough: { variation: 1 }, prerequisites: [{ key: "d", variation: 1 }] });
  const c = flag({ key: "c", fallthrough: { variation: 1 }, prerequisites: [{ key: "d", variation: 1 }] });
  const a = flag({ key: "a", fallthrough: { variation: 1 }, prerequisites: [{ key: "b", variation: 1 }, { key: "c", variation: 1 }] });
  assert.equal(evaluate(a, { key: "x" }, store({ a, b, c, d })).value, true);

  const x = flag({ key: "x", fallthrough: { variation: 1 }, prerequisites: [{ key: "y", variation: 1 }] });
  const y = flag({ key: "y", fallthrough: { variation: 1 }, prerequisites: [{ key: "x", variation: 1 }] });
  assert.equal(evaluate(x, { key: "u" }, store({ x, y })).reason.kind, "PREREQUISITE_FAILED");
});

test("errors return null so the caller uses its fallback", () => {
  assert.equal(evaluate(undefined, { key: "u" }, store()).reason.errorKind, "FLAG_NOT_FOUND");
  assert.equal(evaluate(flag(), { name: "no key" }, store()).reason.errorKind, "USER_NOT_SPECIFIED");
  assert.equal(evaluate(flag({ fallthrough: { variation: 9 } }), { key: "u" }, store()).reason.errorKind, "MALFORMED_FLAG");
});

test("inherited object keys are never treated as flags or segments", () => {
  const f = flag({ prerequisites: [{ key: "__proto__", variation: 0 }] });
  assert.equal(evaluate(f, { key: "u" }, store()).reason.kind, "PREREQUISITE_FAILED");
  const g = flag({ rules: [{ id: "r", clauses: [{ attribute: "", op: "segmentMatch", values: ["constructor"] }], variation: 1 }] });
  assert.equal(evaluate(g, { key: "u" }, store()).value, false);
});

test("canonical keys", () => {
  assert.equal(canonicalKey({ key: "bob" }), "bob");
  assert.equal(canonicalKey(bob), "organization:acme:user:bob");
});
