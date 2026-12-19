import http from "node:http";
import { connectSSE } from "../sdk/node/sse.js";
import { applyStreamMessage, emptyStore } from "../sdk/node/store.js";

const EVENTS_BODY_LIMIT = 512 * 1024;
const MAX_BUFFERED_BYTES = 1024 * 1024;

/**
 * A relay proxy keeps one upstream stream per SDK key and serves the same SDK endpoints to
 * services in your network, so many instances share one connection and keep their flags when
 * the flag service is unreachable. Returns an http.Server; `closeUpstream()` stops the streams.
 */
export function createRelay({ upstream, sdkKeys, logger = console }) {
  const environments = new Map();

  for (const [index, sdkKey] of sdkKeys.entries()) {
    const env = { store: emptyStore(), ready: false, clients: new Set() };
    environments.set(sdkKey, env);
    env.connection = connectSSE(`${upstream}/sdk/stream`, {
      headers: { Authorization: sdkKey },
      onOpen: () => logger.log(`[relay] connected upstream for key #${index + 1}`),
      onError: (err) => logger.warn(`[relay] upstream error for key #${index + 1}: ${err.message}`),
      onEvent: (event, data) => {
        applyStreamMessage(env.store, event, JSON.parse(data));
        env.ready = true;
        for (const res of env.clients) write(res, `event: ${event}\ndata: ${data}\n\n`);
      },
    });
  }

  const server = http.createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const env = environments.get(req.headers.authorization);
    if (!env) return reply(401, { error: "this relay does not serve that SDK key" });

    if (req.method === "GET" && req.url === "/sdk/stream") {
      if (!env.ready) return reply(503, { error: "relay has not loaded flags yet" });
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      write(res, `event: put\ndata: ${JSON.stringify({ path: "/", data: liveItems(env.store) })}\n\n`);
      env.clients.add(res);
      const heartbeat = setInterval(() => write(res, ": ping\n\n"), 15_000);
      req.on("close", () => {
        env.clients.delete(res);
        clearInterval(heartbeat);
      });
      return;
    }

    if (req.method === "GET" && req.url === "/sdk/latest-all") {
      if (!env.ready) return reply(503, { error: "relay has not loaded flags yet" });
      return reply(200, liveItems(env.store));
    }

    if (req.method === "POST" && req.url === "/events/bulk") {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > EVENTS_BODY_LIMIT) return reply(413, { error: "request body too large" });
        chunks.push(chunk);
      }
      try {
        const upstreamRes = await fetch(`${upstream}/events/bulk`, {
          method: "POST",
          headers: { Authorization: req.headers.authorization, "Content-Type": "application/json" },
          body: Buffer.concat(chunks),
          signal: AbortSignal.timeout(10_000),
        });
        return reply(upstreamRes.status, { forwarded: upstreamRes.ok });
      } catch (err) {
        return reply(502, { error: `could not reach the flag service: ${err.message}` });
      }
    }

    reply(404, { error: "not found" });
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;

  server.closeUpstream = () => {
    for (const env of environments.values()) {
      env.connection.close();
      for (const res of env.clients) res.end();
    }
  };
  return server;
}

function write(res, chunk) {
  if (res.writableLength > MAX_BUFFERED_BYTES) return res.destroy();
  res.write(chunk);
}

function liveItems(store) {
  const live = (items) => Object.fromEntries(Object.entries(items).filter(([, item]) => !item.deleted));
  return { flags: live(store.flags), segments: live(store.segments) };
}
