import { state, touch } from "../db.js";
import { HttpError, badRequest, notFound, shortId } from "../util.js";
import { applyTargeting, audit, getEnvironment, getFlag } from "./changes.js";
import { isMeasured, startMeasurement, stopMeasurement } from "./insights.js";

const METRIC_PATTERN = /^[\w.:-]{1,100}$/;

/**
 * Experiments need the default rule to be a percentage rollout (the random split). Starting
 * one turns on trackEvents so SDKs report each exposure; it does not change what anyone is
 * served, so it needs no approval.
 */
export function startExperiment({ name, flagKey, env, metricKey, controlVariation = 0 }, actor) {
  const flag = getFlag(flagKey);
  getEnvironment(env);
  const { rollout } = flag.environments[env].fallthrough;
  if (!rollout) badRequest("make the default rule a percentage rollout to run an experiment");
  if (!Number.isInteger(controlVariation) || controlVariation < 0 || controlVariation >= flag.variations.length) {
    badRequest("control must be one of the flag's variations");
  }
  if (typeof metricKey !== "string" || !METRIC_PATTERN.test(metricKey)) badRequest("pick a metric");
  if (name !== undefined && (typeof name !== "string" || name.length > 100)) badRequest("name must be at most 100 characters");
  if (state.experiments.some((e) => e.status === "running" && e.flagKey === flagKey && e.env === env)) {
    throw new HttpError(409, "an experiment is already running on this flag in this environment");
  }

  const experiment = {
    id: shortId(),
    name: name || `${flagKey}: ${metricKey}`,
    flagKey,
    env,
    metricKey,
    controlVariation,
    expectedSplit: Object.fromEntries(rollout.variations.map((v) => [v.variation, v.weight])),
    status: "running",
    startedAt: Date.now(),
    startedBy: actor,
    measurementId: startMeasurement({ env, flagKey, metricKey }),
  };
  state.experiments.unshift(experiment);
  syncTrackEvents(env, flagKey, actor, `Experiment "${experiment.name}" started`);
  return experiment;
}

export function stopExperiment(id, actor) {
  const experiment = state.experiments.find((e) => e.id === id);
  if (!experiment) notFound("unknown experiment");
  if (experiment.status !== "running") badRequest("this experiment is not running");
  experiment.status = "stopped";
  experiment.stoppedAt = Date.now();
  stopMeasurement(experiment.measurementId);
  audit({ actor, action: "experiment-stopped", kind: "flag", key: experiment.flagKey, env: experiment.env, comment: experiment.name });
  syncTrackEvents(experiment.env, experiment.flagKey, actor, `Experiment "${experiment.name}" stopped`);
  return experiment;
}

/** trackEvents is on exactly while something measures the flag. */
export function syncTrackEvents(env, flagKey, actor, comment) {
  const flag = state.flags[flagKey];
  if (!flag || flag.archived) return;
  const wanted = isMeasured(env, flagKey);
  if (flag.environments[env].trackEvents === wanted) return touch();
  applyTargeting({ flagKey, env, patch: { trackEvents: wanted }, actor, comment });
}
