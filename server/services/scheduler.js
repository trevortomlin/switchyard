import { state, touch } from "../db.js";
import { badRequest, notFound, shortId } from "../util.js";
import { applyTargeting, audit, previewTargeting } from "./changes.js";
import { advanceRollout } from "./rollouts.js";

const SCHEDULER_ACTOR = { id: "scheduler", name: "Scheduler" };
const MAX_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;

export function previewSchedule({ flagKey, env, at, patch }) {
  if (!Number.isFinite(at)) badRequest("at must be a timestamp in milliseconds");
  if (at > Date.now() + MAX_AHEAD_MS) badRequest("schedule at most a year ahead");
  previewTargeting({ flagKey, env, patch });
}

export function scheduleChange({ flagKey, env, at, patch, comment = "" }, actor) {
  previewSchedule({ flagKey, env, at, patch });
  const item = { id: shortId(), flagKey, env, at, patch, comment, createdBy: actor, createdAt: Date.now(), status: "pending" };
  state.scheduled.unshift(item);
  if (state.scheduled.length > 500) state.scheduled.length = 500;
  audit({ actor, action: "scheduled", kind: "flag", key: flagKey, env, comment: `For ${new Date(at).toISOString()}. ${comment}`.trim() });
  return item;
}

export function cancelScheduled(id, actor) {
  const item = state.scheduled.find((s) => s.id === id);
  if (!item) notFound("unknown scheduled change");
  if (item.status !== "pending") badRequest(`this change is already ${item.status}`);
  item.status = "cancelled";
  audit({ actor, action: "schedule-cancelled", kind: "flag", key: item.flagKey, env: item.env });
  return item;
}

/** Run due scheduled changes and advance rollouts. Takes the clock as a parameter for tests. */
export function tick(now = Date.now()) {
  let changed = false;
  for (const item of state.scheduled) {
    if (item.status !== "pending" || item.at > now) continue;
    try {
      applyTargeting({
        flagKey: item.flagKey,
        env: item.env,
        patch: item.patch,
        actor: SCHEDULER_ACTOR,
        comment: `Scheduled by ${item.createdBy.name}. ${item.comment}`.trim(),
      });
      item.status = "done";
    } catch (err) {
      item.status = "failed";
      item.error = err.message;
    }
    changed = true;
  }
  for (const rollout of state.rollouts) {
    if (rollout.status === "running" && advanceRollout(rollout, now)) changed = true;
  }
  if (changed) touch();
}

export function startScheduler() {
  return setInterval(() => tick(), 1000);
}
