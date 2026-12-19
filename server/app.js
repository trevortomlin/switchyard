import http from "node:http";
import https from "node:https";
import { readFileSync } from "node:fs";
import { authenticate, checkCsrf, requireRole } from "./auth.js";
import { config } from "./config.js";
import { readJson, sendJson, setSecurityHeaders } from "./http.js";
import { limits } from "./rate-limit.js";
import { matchRoute } from "./router.js";
import { adminRoutes } from "./routes/admin.js";
import { authRoutes } from "./routes/auth.js";
import { sdkRoutes } from "./routes/sdk.js";
import { serveStatic } from "./static.js";

const routes = [...sdkRoutes, ...authRoutes, ...adminRoutes];

async function handle(req, res) {
  setSecurityHeaders(res);
  let url;
  try {
    url = new URL(req.url, "http://localhost");
  } catch {
    return sendJson(res, 400, { error: "bad request" });
  }

  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Max-Age": "600" });
      return res.end();
    }

    const found = matchRoute(routes, req.method, url.pathname);
    if (found) {
      const { route } = found;
      const ctx = { req, res, url, params: found.params, body: () => readJson(req) };
      if (!url.pathname.startsWith("/sdk/") && !url.pathname.startsWith("/events/") && !url.pathname.startsWith("/triggers/")) {
        checkCsrf(req);
      }
      if (route.access !== "public") {
        ctx.member = authenticate(req);
        requireRole(ctx.member, route.access);
        limits.admin(ctx.member.id);
      }
      return await route.handler(ctx);
    }

    if ((req.method === "GET" || req.method === "HEAD") && (await serveStatic(req, res, config.dashboardDir, url.pathname))) return;
    sendJson(res, 404, { error: "not found" });
  } catch (err) {
    const status = err.status ?? 500;
    if (status === 500) console.error(err);
    if (res.headersSent) return res.destroy();
    sendJson(res, status, { error: status === 500 ? "internal error" : err.message }, err.headers);
  }
}

/** The flag service: SDK endpoints, auth, admin API and the dashboard. */
export function createApp() {
  const options = config.tlsCert ? { cert: readFileSync(config.tlsCert), key: readFileSync(config.tlsKey) } : {};
  const server = config.tlsCert ? https.createServer(options, handle) : http.createServer(handle);
  server.headersTimeout = 10_000;
  // SSE responses stay open; this limits only how long the request itself may take to arrive.
  server.requestTimeout = 30_000;
  server.maxHeadersCount = 100;
  return server;
}
