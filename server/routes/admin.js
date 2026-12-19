import { evaluateAll } from "../../engine/evaluate.js";
import { hasRole, sdkKeyFor } from "../auth.js";
import { config } from "../config.js";
import { state } from "../db.js";
import { sendJson } from "../http.js";
import { checkContext } from "../limits.js";
import { sdkStore } from "../payload.js";
import { route } from "../router.js";
import { allEnvironments, requestOrRun, reviewApproval } from "../services/approvals.js";
import * as changes from "../services/changes.js";
import { findCodeReferences } from "../services/code-refs.js";
import { startExperiment, stopExperiment } from "../services/experiments.js";
import { environmentInsights } from "../services/insights.js";
import * as members from "../services/members.js";
import { stopRollout } from "../services/rollouts.js";
import { cancelScheduled } from "../services/scheduler.js";
import { createTrigger, deleteTrigger, setTriggerEnabled } from "../services/triggers.js";
import { createWebhook, deleteWebhook, updateWebhook } from "../services/webhooks.js";
import { openEventStream, sendEvent } from "../sse.js";
import { HttpError, badRequest, checkKey, debounce } from "../util.js";
import { listen } from "./sdk.js";

const actor = (member) => ({ id: member.id, name: member.name });

/** The dashboard's view of the state, split into slices. Secrets never leave the server. */
function stateSlices(member) {
  const isAdmin = hasRole(member, "admin");
  return {
    me: members.publicMember(member, { withEmail: true }),
    members: state.members.map((m) => members.publicMember(m, { withEmail: isAdmin })),
    environments: state.environments.map(({ sdkKeyHash, sdkKeyEncrypted, ...env }) => env),
    flags: state.flags,
    segments: state.segments,
    metrics: state.metrics,
    approvals: state.approvals.slice(0, 100),
    scheduled: state.scheduled.slice(0, 100),
    rollouts: state.rollouts.slice(0, 100),
    experiments: state.experiments,
    triggers: state.triggers.map(({ tokenHash, ...trigger }) => trigger),
    webhooks: isAdmin ? state.webhooks.map(({ secretEncrypted, ...hook }) => hook) : [],
    webhookDeliveries: isAdmin ? state.webhookDeliveries : [],
    audit: state.audit.slice(0, 200).map(({ before, after, ...entry }) => entry),
  };
}

function allInsights() {
  return Object.fromEntries(state.environments.map((e) => [e.key, environmentInsights(e.key)]));
}

/** 200 with the result, or 202 when the change is waiting for approval. */
function sendOutcome(res, outcome) {
  if (outcome.approval) sendJson(res, 202, { approval: outcome.approval });
  else sendJson(res, 200, outcome.result ?? { ok: true });
}

function ok(res) {
  sendJson(res, 200, { ok: true });
}

export const adminRoutes = [
  route(
    "GET",
    "/admin/stream",
    ({ req, res, member }) => {
      openEventStream(req, res);
      const sent = {};
      const sendState = () => {
        const current = state.members.find((m) => m.id === member.id);
        if (!current) return res.end();
        const changed = {};
        for (const [name, slice] of Object.entries(stateSlices(current))) {
          const json = JSON.stringify(slice);
          if (sent[name] !== json) changed[name] = slice;
          sent[name] = json;
        }
        if (Object.keys(changed).length > 0) sendEvent(res, "state", changed);
      };
      const sendInsights = () => sendEvent(res, "insights", allInsights());
      sendState();
      sendInsights();
      const timer = setInterval(sendInsights, 10_000);
      req.on("close", () => clearInterval(timer));
      listen(req, { admin: debounce(sendState, 50), insights: debounce(sendInsights, 1000) });
    },
    "reader",
  ),

  route("GET", "/admin/code-refs", async ({ res }) => {
    sendJson(res, 200, await findCodeReferences(config.root, config.codeRefDirs, Object.keys(state.flags)));
  }, "reader"),

  route("POST", "/admin/evaluate", async ({ res, body }) => {
    const { env, context } = await body();
    changes.getEnvironment(env);
    checkContext(context);
    sendJson(res, 200, evaluateAll(sdkStore(env), context));
  }, "reader"),

  route("POST", "/admin/flags", async ({ res, body, member }) => {
    sendJson(res, 201, changes.createFlag(await body(), actor(member)));
  }, "writer"),

  route("PATCH", "/admin/flags/:key", async ({ res, body, params, member }) => {
    const { comment, ...patch } = await body();
    // Variations and client-side availability change what SDKs are served; labels don't.
    if ("variations" in patch || "clientSide" in patch) {
      return sendOutcome(res, requestOrRun({ type: "settings", action: { flagKey: params.key, patch }, envs: allEnvironments(), actor: actor(member), comment }));
    }
    sendJson(res, 200, changes.applyFlagSettings({ flagKey: params.key, patch, actor: actor(member), comment }));
  }, "writer"),

  route("PATCH", "/admin/flags/:key/environments/:env", async ({ res, body, params, member }) => {
    const { patch, comment, baseVersion } = await body();
    const action = { flagKey: params.key, env: params.env, patch, baseVersion };
    sendOutcome(res, requestOrRun({ type: "targeting", action, envs: [params.env], actor: actor(member), comment }));
  }, "writer"),

  ...["archive", "restore"].map((verb) =>
    route("POST", `/admin/flags/:key/${verb}`, async ({ res, body, params, member }) => {
      const { comment } = await body();
      const action = { flagKey: params.key, archived: verb === "archive" };
      sendOutcome(res, requestOrRun({ type: "archive", action, envs: allEnvironments(), actor: actor(member), comment }));
    }, "writer"),
  ),

  route("DELETE", "/admin/flags/:key", ({ res, params, member }) => {
    changes.deleteFlag(params.key, actor(member));
    ok(res);
  }, "admin"),

  route("POST", "/admin/segments/:env", async ({ res, body, params, member }) => {
    sendJson(res, 201, changes.createSegment(params.env, await body(), actor(member)));
  }, "writer"),

  route("PATCH", "/admin/segments/:env/:key", async ({ res, body, params, member }) => {
    const { patch, comment, baseVersion } = await body();
    const action = { env: params.env, segmentKey: params.key, patch, baseVersion };
    sendOutcome(res, requestOrRun({ type: "segment", action, envs: [params.env], actor: actor(member), comment }));
  }, "writer"),

  route("DELETE", "/admin/segments/:env/:key", ({ res, params, member }) => {
    changes.deleteSegment(params.env, params.key, actor(member));
    ok(res);
  }, "writer"),

  route("POST", "/admin/approvals/:id/:decision", async ({ res, body, params, member }) => {
    if (params.decision !== "approve" && params.decision !== "decline") badRequest("approve or decline");
    sendJson(res, 200, reviewApproval(params.id, params.decision, actor(member), (await body()).comment ?? ""));
  }, "writer"),

  route("POST", "/admin/scheduled", async ({ res, body, member }) => {
    const { flagKey, env, at, patch, comment } = await body();
    sendOutcome(res, requestOrRun({ type: "schedule", action: { flagKey, env, at, patch, comment }, envs: [env], actor: actor(member), comment }));
  }, "writer"),

  route("DELETE", "/admin/scheduled/:id", ({ res, params, member }) => {
    sendJson(res, 200, cancelScheduled(params.id, actor(member)));
  }, "writer"),

  route("POST", "/admin/rollouts", async ({ res, body, member }) => {
    const { comment, ...action } = await body();
    sendOutcome(res, requestOrRun({ type: "rollout", action, envs: [action.env], actor: actor(member), comment }));
  }, "writer"),

  route("POST", "/admin/rollouts/:id/stop", ({ res, params, member }) => {
    sendJson(res, 200, stopRollout(params.id, actor(member)));
  }, "writer"),

  route("POST", "/admin/triggers", async ({ res, body, member }) => {
    const { trigger: { tokenHash, ...trigger }, token } = createTrigger(await body(), actor(member));
    sendJson(res, 201, { trigger, token });
  }, "writer"),

  route("POST", "/admin/triggers/:id/enable", ({ res, params, member }) => {
    const trigger = state.triggers.find((t) => t.id === params.id);
    if (!trigger) throw new HttpError(404, "unknown trigger");
    sendOutcome(res, requestOrRun({ type: "trigger-enable", action: { triggerId: params.id, enabled: true }, envs: [trigger.env], actor: actor(member) }));
  }, "writer"),

  route("POST", "/admin/triggers/:id/disable", ({ res, params, member }) => {
    setTriggerEnabled({ triggerId: params.id, enabled: false }, actor(member));
    ok(res);
  }, "writer"),

  route("DELETE", "/admin/triggers/:id", ({ res, params, member }) => {
    deleteTrigger(params.id, actor(member));
    ok(res);
  }, "writer"),

  route("POST", "/admin/experiments", async ({ res, body, member }) => {
    sendJson(res, 201, startExperiment(await body(), actor(member)));
  }, "writer"),

  route("POST", "/admin/experiments/:id/stop", ({ res, params, member }) => {
    sendJson(res, 200, stopExperiment(params.id, actor(member)));
  }, "writer"),

  route("POST", "/admin/metrics", async ({ res, body, member }) => {
    const { key, name } = await body();
    checkKey(key, "metric");
    if (name !== undefined && (typeof name !== "string" || name.length > 100)) badRequest("name must be at most 100 characters");
    if (state.metrics.some((m) => m.key === key)) throw new HttpError(409, `metric ${key} already exists`);
    if (state.metrics.length >= 100) badRequest("at most 100 metrics");
    const metric = { key, name: name || key };
    state.metrics.push(metric);
    changes.audit({ actor: actor(member), action: "metric-created", kind: "metric", key });
    sendJson(res, 201, metric);
  }, "writer"),

  route("PATCH", "/admin/environments/:env", async ({ res, body, params, member }) => {
    sendJson(res, 200, changes.updateEnvironment(params.env, await body(), actor(member)));
  }, "admin"),

  route("POST", "/admin/environments/:env/sdk-key/reveal", ({ res, params, member }) => {
    const env = changes.getEnvironment(params.env);
    changes.audit({ actor: actor(member), action: "sdk-key-revealed", kind: "environment", key: env.key, env: env.key });
    sendJson(res, 200, { sdkKey: sdkKeyFor(env) });
  }, "admin"),

  route("POST", "/admin/environments/:env/sdk-key/rotate", ({ res, params, member }) => {
    sendJson(res, 200, { sdkKey: changes.rotateSdkKey(params.env, actor(member)) });
  }, "admin"),

  route("POST", "/admin/webhooks", async ({ res, body, member }) => {
    const { secretEncrypted, ...hook } = createWebhook(await body(), actor(member));
    sendJson(res, 201, hook);
  }, "admin"),

  route("PATCH", "/admin/webhooks/:id", async ({ res, body, params, member }) => {
    const { secretEncrypted, ...hook } = updateWebhook(params.id, await body(), actor(member));
    sendJson(res, 200, hook);
  }, "admin"),

  route("DELETE", "/admin/webhooks/:id", ({ res, params, member }) => {
    deleteWebhook(params.id, actor(member));
    ok(res);
  }, "admin"),

  route("POST", "/admin/members", async ({ res, body, member }) => {
    const created = await members.createMember(await body(), actor(member));
    sendJson(res, 201, { member: members.publicMember(created.member, { withEmail: true }), password: created.password });
  }, "admin"),

  route("PATCH", "/admin/members/:id", async ({ res, body, params, member }) => {
    const updated = members.setRole(params.id, (await body()).role, actor(member));
    sendJson(res, 200, members.publicMember(updated, { withEmail: true }));
  }, "admin"),

  route("POST", "/admin/members/:id/reset-password", async ({ res, params, member }) => {
    sendJson(res, 200, { password: await members.resetPassword(params.id, actor(member)) });
  }, "admin"),

  route("DELETE", "/admin/members/:id", ({ res, params, member }) => {
    members.deleteMember(params.id, actor(member));
    ok(res);
  }, "admin"),
];
