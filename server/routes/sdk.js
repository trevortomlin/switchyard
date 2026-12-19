import { evaluateAll } from "../../engine/evaluate.js";
import { applyCors, checkSecureMode, environmentFromClientId, environmentFromSdkKey } from "../auth.js";
import { bus, state } from "../db.js";
import { EVENTS_BODY_LIMIT, clientIp, readJson, sendJson } from "../http.js";
import { decodeContextParam, sanitizeEvents } from "../limits.js";
import { sdkFlag, sdkStore } from "../payload.js";
import { limits } from "../rate-limit.js";
import { route } from "../router.js";
import { ingest } from "../services/insights.js";
import { fireTrigger } from "../services/triggers.js";
import { openEventStream, sendEvent } from "../sse.js";

export const sdkRoutes = [
  route("GET", "/sdk/stream", ({ req, res }) => {
    limits.streamsPerIp(clientIp(req));
    const env = environmentFromSdkKey(req);
    openEventStream(req, res);
    sendEvent(res, "put", { path: "/", data: sdkStore(env.key) });

    listen(req, {
      flag: ({ env: changed, key }) => {
        if (changed !== env.key) return;
        const flag = sdkFlag(env.key, key);
        if (flag.deleted) sendEvent(res, "delete", { path: `/flags/${key}`, version: flag.version });
        else sendEvent(res, "patch", { path: `/flags/${key}`, data: flag });
      },
      segment: ({ env: changed, key, version }) => {
        if (changed !== env.key) return;
        const segment = state.segments[env.key][key];
        if (segment) sendEvent(res, "patch", { path: `/segments/${key}`, data: segment });
        else sendEvent(res, "delete", { path: `/segments/${key}`, version });
      },
      "sdk-key-rotated": ({ env: changed }) => changed === env.key && res.end(),
    });
  }),

  route("GET", "/sdk/latest-all", ({ req, res }) => {
    sendJson(res, 200, sdkStore(environmentFromSdkKey(req).key));
  }),

  route("GET", "/sdk/eval/:clientSideId", ({ req, res, url, params }) => {
    limits.streamsPerIp(clientIp(req));
    const { env, context } = clientRequest(req, res, url, params);
    openEventStream(req, res);

    // Any flag or segment change can change this context's values, so re-evaluate. Bursts of
    // changes are coalesced, and nothing is sent when the values didn't change.
    let last = null;
    let pending = false;
    const push = () => {
      pending = false;
      const payload = JSON.stringify(evaluateAll(sdkStore(env.key), context, { clientSideOnly: true }));
      if (payload !== last) sendEvent(res, "put", payload);
      last = payload;
    };
    const schedule = ({ env: changed }) => {
      if (changed !== env.key || pending) return;
      pending = true;
      setImmediate(push);
    };
    push();
    listen(req, { flag: schedule, segment: schedule });
  }),

  route("GET", "/sdk/evalx/:clientSideId", ({ req, res, url, params }) => {
    const { env, context } = clientRequest(req, res, url, params);
    sendJson(res, 200, evaluateAll(sdkStore(env.key), context, { clientSideOnly: true }));
  }),

  route("POST", "/events/bulk", async ({ req, res }) => {
    limits.eventsPerIp(clientIp(req));
    const env = environmentFromSdkKey(req);
    ingest(env.key, sanitizeEvents(await readJson(req, EVENTS_BODY_LIMIT)));
    sendJson(res, 202, { ok: true });
  }),

  route("POST", "/events/bulk/:clientSideId", async ({ req, res, params }) => {
    limits.eventsPerIp(clientIp(req));
    const env = environmentFromClientId(params.clientSideId);
    applyCors(req, res, env);
    ingest(env.key, sanitizeEvents(await readJson(req, EVENTS_BODY_LIMIT)));
    sendJson(res, 202, { ok: true });
  }),

  route("POST", "/triggers/:token", ({ req, res, params }) => {
    limits.triggersPerIp(clientIp(req));
    const trigger = fireTrigger(params.token);
    sendJson(res, 200, { ok: true, flag: trigger.flagKey, env: trigger.env, on: trigger.action === "on" });
  }),
];

/** EventSource can only send GET, so browsers put the context in the URL as base64url JSON. */
function clientRequest(req, res, url, params) {
  const env = environmentFromClientId(params.clientSideId);
  applyCors(req, res, env);
  const context = decodeContextParam(url.searchParams.get("context"));
  checkSecureMode(env, context, url.searchParams.get("h"));
  return { env, context };
}

/** Subscribe to bus events for as long as the request stays open. */
export function listen(req, handlers) {
  for (const [event, handler] of Object.entries(handlers)) bus.on(event, handler);
  req.on("close", () => {
    for (const [event, handler] of Object.entries(handlers)) bus.off(event, handler);
  });
}
