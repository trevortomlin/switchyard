import { state, touch } from "../db.js";
import { randomToken, sha256 } from "../secrets.js";
import { HttpError, badRequest, notFound, shortId } from "../util.js";
import { applyTargeting, audit, getEnvironment, getFlag } from "./changes.js";

/**
 * Create a trigger. Its URL token is returned once and only its hash is stored. Triggers start
 * disabled; enabling one goes through approvals because firing it changes what is served.
 */
export function createTrigger({ flagKey, env, action, name }, actor) {
  getFlag(flagKey);
  getEnvironment(env);
  if (action !== "on" && action !== "off") badRequest('action must be "on" or "off"');
  if (name !== undefined && (typeof name !== "string" || name.length > 100)) badRequest("name must be at most 100 characters");
  const token = randomToken("trg-");
  const trigger = {
    id: shortId(),
    flagKey,
    env,
    action,
    name: name || `Turn ${action}`,
    tokenHash: sha256(token),
    tokenHint: token.slice(-4),
    enabled: false,
    createdBy: actor,
    createdAt: Date.now(),
    count: 0,
    lastFiredAt: null,
  };
  state.triggers.unshift(trigger);
  audit({ actor, action: "trigger-created", kind: "flag", key: flagKey, env, comment: trigger.name });
  return { trigger, token };
}

function findTrigger(id) {
  const trigger = state.triggers.find((t) => t.id === id);
  if (!trigger) notFound("unknown trigger");
  return trigger;
}

export function previewTriggerEnable({ triggerId }) {
  findTrigger(triggerId);
}

export function setTriggerEnabled({ triggerId, enabled }, actor) {
  const trigger = findTrigger(triggerId);
  trigger.enabled = enabled;
  audit({ actor, action: enabled ? "trigger-enabled" : "trigger-disabled", kind: "flag", key: trigger.flagKey, env: trigger.env, comment: trigger.name });
  return trigger;
}

export function deleteTrigger(id, actor) {
  const trigger = findTrigger(id);
  state.triggers.splice(state.triggers.indexOf(trigger), 1);
  audit({ actor, action: "trigger-deleted", kind: "flag", key: trigger.flagKey, env: trigger.env, comment: trigger.name });
}

export function fireTrigger(token) {
  const hash = sha256(token);
  const trigger = state.triggers.find((t) => t.tokenHash === hash);
  if (!trigger) notFound("unknown trigger");
  if (!trigger.enabled) throw new HttpError(409, "this trigger is disabled");
  applyTargeting({
    flagKey: trigger.flagKey,
    env: trigger.env,
    patch: { on: trigger.action === "on" },
    actor: { id: "trigger", name: `Trigger "${trigger.name}"` },
    comment: "Fired by trigger URL",
  });
  trigger.count++;
  trigger.lastFiredAt = Date.now();
  touch();
  return trigger;
}
