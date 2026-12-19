import { state } from "../db.js";
import { HttpError, badRequest, notFound, shortId } from "../util.js";
import { applyTargeting, audit, getEnvironment, getFlag } from "./changes.js";
import { syncTrackEvents } from "./experiments.js";
import { measurementStats, startMeasurement, stopMeasurement } from "./insights.js";
import { chanceWorseBy } from "./stats.js";

const ROLLOUT_ACTOR = { id: "rollout", name: "Progressive rollout" };
const ROLLBACK_CONFIDENCE = 0.95;
const METRIC_PATTERN = /^[\w.:-]{1,100}$/;

export function previewRollout({ flagKey, env, treatmentVariation, controlVariation, steps, guard }) {
  const flag = getFlag(flagKey);
  getEnvironment(env);
  if (flag.archived) badRequest("this flag is archived");
  const count = flag.variations.length;
  for (const v of [treatmentVariation, controlVariation]) {
    if (!Number.isInteger(v) || v < 0 || v >= count) badRequest("pick variations that exist on this flag");
  }
  if (treatmentVariation === controlVariation) badRequest("the new and old variations must differ");
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > 20) badRequest("a rollout needs 1 to 20 steps");
  steps.forEach((step, i) => {
    if (typeof step?.weight !== "number" || !(step.weight > 0 && step.weight <= 100)) badRequest("step weights must be above 0 and at most 100");
    if (i > 0 && step.weight <= steps[i - 1].weight) badRequest("step weights must go up");
    if (typeof step.durationSec !== "number" || !(step.durationSec >= 1 && step.durationSec <= 30 * 86400)) {
      badRequest("each step needs a duration between 1 second and 30 days");
    }
  });
  if (guard) {
    if (typeof guard.metricKey !== "string" || !METRIC_PATTERN.test(guard.metricKey)) badRequest("the guard needs a metric");
    if (typeof guard.maxRegression !== "number" || !(guard.maxRegression >= 0 && guard.maxRegression < 1)) badRequest("maxRegression must be from 0 to 1");
    if (!Number.isInteger(guard.minSample) || guard.minSample < 1) badRequest("minSample must be at least 1");
  }
  if (!flag.environments[env].on) badRequest("turn the flag on before starting a rollout");
  if (state.rollouts.some((r) => r.status === "running" && r.flagKey === flagKey && r.env === env)) {
    throw new HttpError(409, "a rollout is already running on this flag in this environment");
  }
}

/**
 * Raise the default rule's percentage for `treatmentVariation` step by step. With a guard, roll
 * back when the treatment is credibly worse than control on the guard metric.
 */
export function startRollout(input, actor) {
  previewRollout(input);
  const { flagKey, env, treatmentVariation, controlVariation, steps, guard } = input;
  const rollout = {
    id: shortId(),
    flagKey,
    env,
    treatmentVariation,
    controlVariation,
    steps: steps.map(({ weight, durationSec }) => ({ weight, durationSec })),
    guard: guard ? { metricKey: guard.metricKey, maxRegression: guard.maxRegression, minSample: guard.minSample } : null,
    stepIndex: 0,
    stepStartedAt: Date.now(),
    status: "running",
    startedBy: actor,
    startedAt: Date.now(),
    measurementId: guard ? startMeasurement({ env, flagKey, metricKey: guard.metricKey }) : null,
  };
  state.rollouts.unshift(rollout);
  if (state.rollouts.length > 200) state.rollouts.length = 200;
  applyWeight(rollout, actor, `Rollout started at ${steps[0].weight}%`);
  if (guard) syncTrackEvents(env, flagKey, actor, `Rollout guard watching ${guard.metricKey}`);
  return rollout;
}

export function stopRollout(id, actor) {
  const rollout = state.rollouts.find((r) => r.id === id);
  if (!rollout) notFound("unknown rollout");
  if (rollout.status !== "running") badRequest("this rollout is not running");
  rollout.status = "stopped";
  rollout.finishedAt = Date.now();
  audit({ actor, action: "rollout-stopped", kind: "flag", key: rollout.flagKey, env: rollout.env, comment: "Left at the current percentage" });
  endMeasurement(rollout, actor);
  return rollout;
}

/** Called by the scheduler. Returns true if anything changed. */
export function advanceRollout(rollout, now) {
  try {
    if (rollout.guard && guardTripped(rollout)) return true;

    const step = rollout.steps[rollout.stepIndex];
    if (now - rollout.stepStartedAt < step.durationSec * 1000) return false;

    if (rollout.stepIndex === rollout.steps.length - 1) {
      finish(rollout, "completed", rollout.treatmentVariation, "Rollout complete");
    } else {
      rollout.stepIndex++;
      rollout.stepStartedAt = now;
      applyWeight(rollout, ROLLOUT_ACTOR, `Rollout step ${rollout.stepIndex + 1}: ${rollout.steps[rollout.stepIndex].weight}%`);
    }
    return true;
  } catch (err) {
    rollout.status = "failed";
    rollout.error = err.message;
    if (rollout.measurementId) stopMeasurement(rollout.measurementId);
    return true;
  }
}

function guardTripped(rollout) {
  const stats = measurementStats(rollout.measurementId);
  const treatment = stats?.[rollout.treatmentVariation];
  const control = stats?.[rollout.controlVariation];
  const { minSample, maxRegression, metricKey } = rollout.guard;
  if (!treatment || !control || treatment.exposed < minSample || control.exposed < minSample) return false;
  if (chanceWorseBy(treatment, control, maxRegression) < ROLLBACK_CONFIDENCE) return false;

  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  finish(rollout, "rolled_back", rollout.controlVariation, `Rolled back: ${metricKey} at ${pct(treatment.rate)} vs ${pct(control.rate)} for control`);
  return true;
}

// Treatment is listed first so the same low buckets keep it as the weight grows.
function applyWeight(rollout, actor, comment) {
  const weight = rollout.steps[rollout.stepIndex].weight;
  const fallthrough = {
    rollout: {
      contextKind: "user",
      bucketBy: "key",
      variations: [
        { variation: rollout.treatmentVariation, weight },
        { variation: rollout.controlVariation, weight: 100 - weight },
      ],
    },
  };
  applyTargeting({ flagKey: rollout.flagKey, env: rollout.env, patch: { fallthrough }, actor, comment });
}

function finish(rollout, status, variation, comment) {
  rollout.status = status;
  rollout.finishedAt = Date.now();
  rollout.reason = comment;
  applyTargeting({ flagKey: rollout.flagKey, env: rollout.env, patch: { fallthrough: { variation } }, actor: ROLLOUT_ACTOR, comment });
  endMeasurement(rollout, ROLLOUT_ACTOR);
}

function endMeasurement(rollout, actor) {
  if (!rollout.measurementId) return;
  stopMeasurement(rollout.measurementId);
  syncTrackEvents(rollout.env, rollout.flagKey, actor, "Rollout guard stopped");
}
