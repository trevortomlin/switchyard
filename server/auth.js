import { createHmac } from "node:crypto";
import { canonicalKey } from "../sdk/shared/context.js";
import { config } from "./config.js";
import { state } from "./db.js";
import { ownOrigin, parseCookies } from "./http.js";
import { decrypt, randomToken, safeEqual, sha256 } from "./secrets.js";
import { HttpError } from "./util.js";

const SESSION_COOKIE = "sy_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const RANK = { reader: 0, writer: 1, admin: 2 };

const sessions = new Map();
const sdkKeys = new Map();

export function createSession(memberId) {
  const id = randomToken("", 32);
  sessions.set(sha256(id), { memberId, expiresAt: Date.now() + SESSION_TTL_MS });
  return id;
}

export function destroySession(id) {
  if (id) sessions.delete(sha256(id));
}

/** End every session of a member, except `keepId` if given. */
export function destroyMemberSessions(memberId, keepId) {
  const keep = keepId && sha256(keepId);
  for (const [hash, session] of sessions) {
    if (session.memberId === memberId && hash !== keep) sessions.delete(hash);
  }
}

export function sessionCookie(id) {
  return `${SESSION_COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${config.cookieSecure ? "; Secure" : ""}`;
}

export function clearedSessionCookie() {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${config.cookieSecure ? "; Secure" : ""}`;
}

export function sessionId(req) {
  return parseCookies(req.headers.cookie)[SESSION_COOKIE];
}

/** The logged-in member for a request, or null. */
export function authenticate(req) {
  const id = sessionId(req);
  if (!id) return null;
  const hash = sha256(id);
  const session = sessions.get(hash);
  if (!session) return null;
  if (session.expiresAt < Date.now()) {
    sessions.delete(hash);
    return null;
  }
  return state.members.find((m) => m.id === session.memberId) ?? null;
}

/**
 * Cookie sessions are only sent same-site (SameSite=Strict), and state-changing requests must
 * also carry a matching Origin header and a JSON content type, which a cross-site form can't send.
 */
export function checkCsrf(req) {
  if (req.method === "GET" || req.method === "HEAD") return;
  if (req.headers.origin !== ownOrigin(req)) throw new HttpError(403, "cross-origin request refused");
  if (req.method !== "DELETE" && !(req.headers["content-type"] ?? "").startsWith("application/json")) {
    throw new HttpError(415, "send JSON");
  }
}

export function requireRole(member, role) {
  if (!member) throw new HttpError(401, "log in first");
  if (RANK[member.role] < RANK[role]) throw new HttpError(403, `this needs the ${role} role`);
}

export function hasRole(member, role) {
  return RANK[member.role] >= RANK[role];
}

/** Server-side SDKs send the SDK key as the whole Authorization header. */
export function environmentFromSdkKey(req) {
  const hash = sha256(req.headers.authorization ?? "");
  const env = state.environments.find((e) => e.sdkKeyHash === hash);
  if (!env) throw new HttpError(401, "unknown SDK key");
  return env;
}

export function environmentFromClientId(clientSideId) {
  const env = state.environments.find((e) => e.clientSideId === clientSideId);
  if (!env) throw new HttpError(404, "unknown client-side ID");
  return env;
}

export function sdkKeyFor(env) {
  const cached = sdkKeys.get(env.key);
  if (cached?.hash === env.sdkKeyHash) return cached.key;
  const key = decrypt(env.sdkKeyEncrypted);
  sdkKeys.set(env.key, { hash: env.sdkKeyHash, key });
  return key;
}

export function secureModeHash(sdkKey, context) {
  return createHmac("sha256", sdkKey).update(canonicalKey(context)).digest("hex");
}

export function checkSecureMode(env, context, hash) {
  if (env.secureMode && !safeEqual(hash, secureModeHash(sdkKeyFor(env), context))) {
    throw new HttpError(403, "secure mode: missing or wrong hash for this context");
  }
}

/** Browsers may only use a client-side ID from origins the environment allows (any, when the list is empty). */
export function applyCors(req, res, env) {
  const origin = req.headers.origin;
  if (!origin) return;
  if (env.allowedOrigins.length > 0 && !env.allowedOrigins.includes(origin)) {
    throw new HttpError(403, "origin not allowed for this environment");
  }
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
}
