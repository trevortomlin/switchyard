import { config } from "./config.js";
import { HttpError } from "./util.js";

export const BODY_LIMIT = 64 * 1024;
export const EVENTS_BODY_LIMIT = 512 * 1024;

export async function readBody(req, limit = BODY_LIMIT) {
  if (Number(req.headers["content-length"] ?? 0) > limit) throw new HttpError(413, "request body too large");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "request body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Parse a JSON body. Empty is `{}`; anything else that isn't JSON is a 400. */
export async function readJson(req, limit = BODY_LIMIT) {
  const body = await readBody(req, limit);
  if (body.trim() === "") return {};
  try {
    return JSON.parse(body);
  } catch {
    throw new HttpError(400, "body must be JSON");
  }
}

export function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

export function setSecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  if (config.tlsCert) res.setHeader("Strict-Transport-Security", "max-age=31536000");
}

export function clientIp(req) {
  if (config.trustProxy) {
    const forwarded = req.headers["x-forwarded-for"];
    if (forwarded) return forwarded.split(",")[0].trim();
  }
  return req.socket.remoteAddress ?? "unknown";
}

export function parseCookies(header = "") {
  const cookies = {};
  for (const pair of header.split(";")) {
    const index = pair.indexOf("=");
    if (index > 0) cookies[pair.slice(0, index).trim()] = decodeURIComponent(pair.slice(index + 1).trim());
  }
  return cookies;
}

/** The origin this server is reached at, as the browser sees it. */
export function ownOrigin(req) {
  const proto = config.trustProxy ? (req.headers["x-forwarded-proto"] ?? "http") : config.tlsCert ? "https" : "http";
  return `${proto}://${req.headers.host}`;
}
