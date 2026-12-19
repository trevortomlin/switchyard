import { test, beforeEach, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initDb, state } from "../server/db.js";
import { postJson } from "../server/outbound.js";
import { loadMasterKey, sha256 } from "../server/secrets.js";
import { requestOrRun, reviewApproval } from "../server/services/approvals.js";
import * as changes from "../server/services/changes.js";
import { startExperiment } from "../server/services/experiments.js";
import { environmentInsights, ingest, resetInsights } from "../server/services/insights.js";
import { startRollout } from "../server/services/rollouts.js";
import { gammaQ, normalCdf, sampleRatioMismatch } from "../server/services/stats.js";
import { tick } from "../server/services/scheduler.js";
import { createTrigger, fireTrigger, setTriggerEnabled } from "../server/services/triggers.js";
import { sanitizeEvents, contextProblem } from "../server/limits.js";

const ada = { id: "ada", name: "Ada" };
const wes = { id: "wes", name: "Wes" };

before(() => loadMasterKey());
beforeEach(() => {
  initDb({ demo: true });
  resetInsights();
});

const status = (fn) => {
  try {
    fn();
  } catch (err) {
    return err.status;
  }
  return "no error";
};

const change = (patch, { env = "test", flagKey = "new-checkout", actor = ada, baseVersion } = {}) =>
  requestOrRun({ type: "targeting", action: { flagKey, env, patch, baseVersion }, envs: [env], actor });

test("invalid configs are rejected with 400", () => {
  assert.equal(status(() => change({ offVariation: 5 })), 400);
  assert.equal(status(() => change({ fallthrough: { rollout: { variations: [{ variation: 1, weight: 60 }] } } })), 400);
  assert.equal(status(() => change({ rules: [{ clauses: [{ attribute: "email", op: "matches", values: ["("] }], variation: 1 }] })), 400);
  assert.equal(status(() => change({ rules: [{ clauses: [{ attribute: "email", op: "matches", values: ["(a+)+$"] }], variation: 1 }] })), 400);
  assert.equal(status(() => change({ rules: [{ clauses: [{ attribute: "", op: "segmentMatch", values: ["nope"] }], variation: 1 }] })), 400);
  assert.equal(status(() => change({ rules: [{ clauses: [{ attribute: "x", op: "constructor", values: ["a"] }], variation: 1 }] })), 400);
  assert.equal(status(() => change({ salt: "x" })), 400);
  assert.equal(status(() => change({ rules: [{ clauses: [{ attribute: "", op: "segmentMatch", values: ["__proto__"] }], variation: 1 }] })), 400);
  assert.equal(status(() => change({ prerequisites: [{ key: "__proto__", variation: 0 }] })), 400);
  assert.equal(status(() => change({ prerequisites: [{ key: "constructor", variation: 0 }] })), 400);
});

test("a stale baseVersion gets 409 instead of overwriting", () => {
  change({ on: false }, { flagKey: "button-color", baseVersion: 1 });
  assert.equal(status(() => change({ on: true }, { flagKey: "button-color", baseVersion: 1, actor: wes })), 409);
});

test("prerequisite loops are refused when saving", () => {
  assert.equal(status(() => change({ prerequisites: [{ key: "checkout-confetti", variation: 1 }] })), 400);
});

test("approvals: gated changes wait, requesters can't approve their own, approving applies", () => {
  const { approval } = change({ on: true }, { flagKey: "maintenance-banner", env: "production", actor: wes });
  assert.ok(approval);
  assert.equal(state.flags["maintenance-banner"].environments.production.on, false);
  assert.equal(status(() => reviewApproval(approval.id, "approve", wes)), 403);
  reviewApproval(approval.id, "approve", ada);
  assert.equal(state.flags["maintenance-banner"].environments.production.on, true);
  assert.equal(approval.status, "applied");
});

test("approvals cover segments, archiving, variations, schedules, rollouts and triggers", () => {
  const gated = (type, action, envs = ["production"]) => requestOrRun({ type, action, envs, actor: wes }).approval;
  assert.ok(gated("segment", { env: "production", segmentKey: "beta-testers", patch: { included: ["mallory"] } }));
  assert.ok(gated("archive", { flagKey: "beta-search", archived: true }, ["test", "production"]));
  assert.ok(gated("settings", { flagKey: "pricing-banner", patch: { variations: ["none", "10% off", "free shipping", "bogo"] } }, ["test", "production"]));
  assert.ok(gated("schedule", { flagKey: "maintenance-banner", env: "production", at: Date.now() + 60_000, patch: { on: true } }));
  assert.ok(gated("rollout", { flagKey: "new-checkout", env: "production", treatmentVariation: 1, controlVariation: 0, steps: [{ weight: 50, durationSec: 60 }] }));
  const { trigger } = createTrigger({ flagKey: "maintenance-banner", env: "production", action: "on" }, wes);
  assert.ok(gated("trigger-enable", { triggerId: trigger.id, enabled: true }));
  assert.deepEqual(state.segments.production["beta-testers"].included, ["carol"]);
  assert.equal(state.flags["beta-search"].archived, false);
  assert.equal(state.flags["pricing-banner"].variations.length, 3);
  assert.equal(state.scheduled.length, 0);
  assert.equal(state.rollouts.length, 0);
  assert.equal(trigger.enabled, false);
});

test("archiving a flag used as a prerequisite is refused", () => {
  const archive = (flagKey) => requestOrRun({ type: "archive", action: { flagKey, archived: true }, envs: ["test"], actor: ada });
  assert.equal(status(() => archive("new-checkout")), 400);
  archive("checkout-confetti");
  assert.equal(state.flags["checkout-confetti"].archived, true);
});

test("scheduled changes run when due", () => {
  requestOrRun({ type: "schedule", action: { flagKey: "maintenance-banner", env: "test", at: Date.now() + 60_000, patch: { on: true } }, envs: ["test"], actor: ada });
  tick(Date.now());
  assert.equal(state.flags["maintenance-banner"].environments.test.on, false);
  tick(Date.now() + 61_000);
  assert.equal(state.flags["maintenance-banner"].environments.test.on, true);
  assert.equal(state.scheduled[0].status, "done");
});

test("triggers store only a token hash, start disabled, and skip approval when fired", () => {
  const { trigger, token } = createTrigger({ flagKey: "maintenance-banner", env: "production", action: "on" }, ada);
  assert.equal(trigger.tokenHash, sha256(token));
  assert.ok(!JSON.stringify(state).includes(token));
  assert.equal(status(() => fireTrigger(token)), 409);
  setTriggerEnabled({ triggerId: trigger.id, enabled: true }, ada);
  fireTrigger(token);
  assert.equal(state.flags["maintenance-banner"].environments.production.on, true);
  assert.equal(status(() => fireTrigger("trg-wrong")), 404);
});

/** Pretend `n` users were exposed to `variation` and `converted` of them sent `metric`. */
function simulate(flagKey, env, variation, n, converted, metric, offset) {
  const events = [];
  for (let i = 0; i < n; i++) {
    const contextKeys = { user: `u${offset + i}` };
    events.push({ kind: "feature", key: flagKey, variation, reason: { kind: "FALLTHROUGH" }, contextKeys });
    if (i < converted) events.push({ kind: "custom", key: metric, contextKeys });
  }
  ingest(env, events);
}

test("progressive rollout steps up, then completes", () => {
  const r = startRollout(
    { flagKey: "new-checkout", env: "test", treatmentVariation: 1, controlVariation: 0, steps: [{ weight: 10, durationSec: 10 }, { weight: 50, durationSec: 10 }] },
    ada,
  );
  const weight = () => state.flags["new-checkout"].environments.test.fallthrough.rollout?.variations[0].weight;
  assert.equal(weight(), 10);
  tick(r.stepStartedAt + 11_000);
  assert.equal(weight(), 50);
  tick(r.stepStartedAt + 22_000);
  assert.deepEqual(state.flags["new-checkout"].environments.test.fallthrough, { variation: 1 });
  assert.equal(r.status, "completed");
});

test("guarded rollout rolls back when the metric gets credibly worse", () => {
  const r = startRollout(
    {
      flagKey: "new-checkout",
      env: "test",
      treatmentVariation: 1,
      controlVariation: 0,
      steps: [{ weight: 20, durationSec: 600 }],
      guard: { metricKey: "checkout-error", maxRegression: 0.05, minSample: 50 },
    },
    ada,
  );
  assert.equal(state.flags["new-checkout"].environments.test.trackEvents, true);
  simulate("new-checkout", "test", 0, 100, 2, "checkout-error", 0);
  simulate("new-checkout", "test", 1, 100, 4, "checkout-error", 1000);
  tick();
  assert.equal(r.status, "running", "a small difference is within the allowed regression");
  simulate("new-checkout", "test", 1, 100, 40, "checkout-error", 2000);
  tick();
  assert.equal(r.status, "rolled_back");
  assert.deepEqual(state.flags["new-checkout"].environments.test.fallthrough, { variation: 0 });
  assert.equal(state.flags["new-checkout"].environments.test.trackEvents, false);
});

test("experiment results: lift, interval, chance to beat control and SRM", () => {
  const exp = startExperiment({ flagKey: "pricing-banner", env: "test", metricKey: "purchase", controlVariation: 0 }, ada);
  simulate("pricing-banner", "test", 0, 1000, 80, "purchase", 0);
  simulate("pricing-banner", "test", 2, 1000, 130, "purchase", 5000);
  const { variations, srm } = environmentInsights("test").experiments[exp.id];
  assert.equal(variations[0].rate, 0.08);
  assert.ok(Math.abs(variations[2].lift - 0.625) < 1e-9);
  assert.ok(variations[2].liftLow > 0 && variations[2].liftHigh > variations[2].lift);
  assert.ok(variations[2].chanceToBeatControl > 0.99);
  assert.equal(srm.mismatch, true, "variation 1 got no traffic despite a 33% weight");
});

test("statistics helpers", () => {
  assert.ok(Math.abs(normalCdf(1.96) - 0.975) < 1e-4);
  assert.ok(Math.abs(gammaQ(0.5, 3.841 / 2) - 0.05) < 1e-3, "chi-square, 1 dof, critical value 3.841");
  assert.ok(Math.abs(gammaQ(1, 2) - Math.exp(-2)) < 1e-9);
  assert.ok(Math.abs(gammaQ(2, 9.488 / 2) - 0.05) < 1e-3, "chi-square, 4 dof");
  assert.equal(sampleRatioMismatch({ 0: 5000, 1: 5050 }, { 0: 50, 1: 50 }).mismatch, false);
  assert.equal(sampleRatioMismatch({ 0: 5000, 1: 4000 }, { 0: 50, 1: 50 }).mismatch, true);
});

test("untrusted events and contexts are bounded", () => {
  assert.equal(contextProblem({ key: "a", big: "x".repeat(2000) }) !== null, true);
  assert.equal(contextProblem(Object.fromEntries([["key", "a"], ...Array.from({ length: 60 }, (_, i) => [`a${i}`, i])])) !== null, true);
  assert.equal(contextProblem({ key: "a", nested: { deep: true } }) !== null, true);
  assert.equal(contextProblem({ kind: "multi", user: { key: "a" }, org: { key: "b" } }), null);
  assert.equal(status(() => sanitizeEvents(Array(1001).fill({ kind: "custom" }))), 413);
  const kept = sanitizeEvents([{ kind: "custom", key: "purchase", contextKeys: { user: "a" } }, { kind: "custom", key: "../../x", contextKeys: {} }, { kind: "evil" }, null]);
  assert.equal(kept.length, 1);
});

test("summaries for unknown flags are ignored", () => {
  ingest("test", [{ kind: "summary", features: { "made-up": { counters: [{ variation: 0, count: 5 }] } } }]);
  assert.equal(environmentInsights("test").flags["made-up"], undefined);
});

test("secrets are encrypted at rest and the file is private", () => {
  const dir = mkdtempSync(join(tmpdir(), "switchyard-"));
  const path = join(dir, "db.json");
  loadMasterKey({ file: join(dir, "master.key") });
  initDb({ path, demo: true });
  const raw = readFileSync(path, "utf8");
  for (const secret of ["sdk-test-demo", "sdk-production-demo", "whsec-demo-0001", "switchyard-demo"]) {
    assert.ok(!raw.includes(secret), `${secret} is stored in plain text`);
  }
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, "master.key")).mode & 0o777, 0o600);
});

test("webhook delivery refuses private addresses unless allowed", async () => {
  await assert.rejects(postJson("http://127.0.0.1:9/", "{}", {}), /private address/);
  await assert.rejects(postJson("http://[::1]:9/", "{}", {}), /private address/);
  await assert.rejects(postJson("http://localhost:9/", "{}", {}), /private address/);
  await assert.rejects(postJson("http://169.254.169.254/latest/meta-data", "{}", {}), /private address/);
  await assert.rejects(postJson("file:///etc/passwd", "{}", {}), /only http and https/);
  await assert.rejects(postJson("http://127.0.0.1:9/", "{}", {}, { allowedHosts: ["127.0.0.1:9"] }), (err) => !/private address/.test(err.message));
});
