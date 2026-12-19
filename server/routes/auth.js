import { authenticate, clearedSessionCookie, createSession, destroySession, sessionCookie, sessionId } from "../auth.js";
import { clientIp, sendJson } from "../http.js";
import { limits } from "../rate-limit.js";
import { route } from "../router.js";
import { changePassword, publicMember, verifyLogin } from "../services/members.js";
import { HttpError } from "../util.js";

export const authRoutes = [
  route("POST", "/auth/login", async ({ req, res, body }) => {
    limits.loginPerIp(clientIp(req));
    const { email, password } = await body();
    if (typeof email === "string") limits.loginPerAccount(email.toLowerCase().slice(0, 320));
    const member = await verifyLogin(email, password);
    if (!member) throw new HttpError(401, "wrong email or password");
    destroySession(sessionId(req));
    sendJson(res, 200, publicMember(member, { withEmail: true }), { "Set-Cookie": sessionCookie(createSession(member.id)) });
  }),

  route("POST", "/auth/logout", ({ req, res }) => {
    destroySession(sessionId(req));
    sendJson(res, 200, { ok: true }, { "Set-Cookie": clearedSessionCookie() });
  }),

  route("GET", "/auth/me", ({ req, res }) => {
    const member = authenticate(req);
    sendJson(res, 200, { member: member && publicMember(member, { withEmail: true }) });
  }),

  route("POST", "/auth/password", async ({ req, res, body, member }) => {
    const { current, next } = await body();
    await changePassword(member, current, next, sessionId(req));
    sendJson(res, 200, { ok: true });
  }, "reader"),
];
