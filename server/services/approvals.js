import { state, touch } from "../db.js";
import { HttpError, badRequest, notFound, shortId } from "../util.js";
import * as changes from "./changes.js";
import { previewRollout, startRollout } from "./rollouts.js";
import { previewSchedule, scheduleChange } from "./scheduler.js";
import { previewTriggerEnable, setTriggerEnabled } from "./triggers.js";

/**
 * Every action that changes what an environment serves goes through `requestOrRun`. In an
 * environment with `requireApproval`, it is stored as a request instead and only runs when
 * someone other than the requester approves it. Each action is validated when requested and
 * again when approved.
 */
const ACTIONS = {
  targeting: {
    preview: (a) => changes.previewTargeting(a),
    run: (a, actor, comment) => changes.applyTargeting({ ...a, actor, comment }),
    summary: (a) => `change targeting of ${a.flagKey}`,
  },
  settings: {
    preview: (a) => changes.previewFlagSettings(a.flagKey, a.patch),
    run: (a, actor, comment) => changes.applyFlagSettings({ ...a, actor, comment }),
    summary: (a) => `change variations of ${a.flagKey}`,
  },
  archive: {
    preview: (a) => changes.previewArchive(a.flagKey, a.archived),
    run: (a, actor, comment) => changes.applyArchive({ ...a, actor, comment }),
    summary: (a) => `${a.archived ? "archive" : "restore"} ${a.flagKey}`,
  },
  segment: {
    preview: (a) => changes.previewSegment(a),
    run: (a, actor, comment) => changes.applySegment({ ...a, actor, comment }),
    summary: (a) => `change segment ${a.segmentKey}`,
  },
  schedule: {
    preview: (a) => previewSchedule(a),
    run: (a, actor) => scheduleChange(a, actor),
    summary: (a) => `schedule a change to ${a.flagKey} for ${new Date(a.at).toISOString()}`,
  },
  rollout: {
    preview: (a) => previewRollout(a),
    run: (a, actor) => startRollout(a, actor),
    summary: (a) => `start a progressive rollout of ${a.flagKey}`,
  },
  "trigger-enable": {
    preview: (a) => previewTriggerEnable(a),
    run: (a, actor) => {
      setTriggerEnabled(a, actor);
      return { ok: true };
    },
    summary: (a) => `enable trigger ${a.triggerId}`,
  },
};

/**
 * Run `action` now, or store it for approval. `envs` are the environments it affects.
 * Returns `{ result }` or `{ approval }`.
 */
export function requestOrRun({ type, action, envs, actor, comment = "" }) {
  const handler = ACTIONS[type];
  handler.preview(action);
  const gated = envs.map((env) => changes.getEnvironment(env)).find((e) => e.requireApproval);
  if (!gated) return { result: handler.run(action, actor, comment) };

  const approval = {
    id: shortId(),
    type,
    action,
    env: gated.key,
    summary: handler.summary(action),
    comment,
    requestedBy: actor,
    createdAt: Date.now(),
    status: "pending",
  };
  state.approvals.unshift(approval);
  if (state.approvals.length > 500) state.approvals.length = 500;
  changes.audit({ actor, action: "approval-requested", kind: "approval", key: approval.id, env: gated.key, comment: `${approval.summary}. ${comment}`.trim() });
  return { approval };
}

/** Environments where this flag-wide change matters: all of them. */
export function allEnvironments() {
  return state.environments.map((e) => e.key);
}

export function reviewApproval(id, decision, actor, comment = "") {
  const approval = state.approvals.find((a) => a.id === id);
  if (!approval) notFound("unknown approval request");
  if (approval.status !== "pending") badRequest(`this request is already ${approval.status}`);
  if (approval.requestedBy.id === actor.id) throw new HttpError(403, "you can't review your own request");
  if (typeof comment !== "string" || comment.length > 500) badRequest("comment must be at most 500 characters");

  approval.reviewedBy = actor;
  approval.reviewedAt = Date.now();
  approval.reviewComment = comment;

  if (decision === "decline") {
    approval.status = "declined";
    changes.audit({ actor, action: "approval-declined", kind: "approval", key: id, env: approval.env, comment });
    return approval;
  }

  try {
    const handler = ACTIONS[approval.type];
    handler.preview(approval.action);
    handler.run(approval.action, actor, `${approval.comment} (requested by ${approval.requestedBy.name}, approved by ${actor.name})`.trim());
    approval.status = "applied";
    touch();
  } catch (err) {
    approval.status = "failed";
    approval.error = err.message;
    touch();
    throw err;
  }
  return approval;
}
