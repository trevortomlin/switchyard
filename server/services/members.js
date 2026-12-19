import { destroyMemberSessions } from "../auth.js";
import { state } from "../db.js";
import { hashPassword, randomToken, verifyPassword } from "../secrets.js";
import { HttpError, badRequest, notFound, shortId } from "../util.js";
import { audit } from "./changes.js";

const ROLES = ["reader", "writer", "admin"];
const MIN_PASSWORD_LENGTH = 12;
const EMAIL_PATTERN = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

let dummyHash;

/** Check credentials. Takes the same time whether or not the email exists. */
export async function verifyLogin(email, password) {
  if (typeof email !== "string" || typeof password !== "string" || password.length > 1024) return null;
  const member = state.members.find((m) => m.email.toLowerCase() === email.toLowerCase());
  dummyHash ??= await hashPassword(randomToken());
  const ok = await verifyPassword(password, member?.passwordHash ?? dummyHash);
  return ok && member ? member : null;
}

export function publicMember(member, { withEmail }) {
  return { id: member.id, name: member.name, role: member.role, ...(withEmail && { email: member.email }) };
}

/** Returns `{ member, password }`. The password is generated and shown once. */
export async function createMember({ name, email, role }, actor) {
  if (typeof name !== "string" || name.trim() === "" || name.length > 100) badRequest("name must be 1-100 characters");
  if (typeof email !== "string" || !EMAIL_PATTERN.test(email)) badRequest("enter a valid email");
  if (!ROLES.includes(role)) badRequest(`role must be one of ${ROLES.join(", ")}`);
  if (state.members.some((m) => m.email.toLowerCase() === email.toLowerCase())) throw new HttpError(409, "that email already has an account");
  const password = randomToken("", 18);
  const member = { id: shortId(), name: name.trim(), email, role, passwordHash: await hashPassword(password) };
  state.members.push(member);
  audit({ actor, action: "member-created", kind: "member", key: member.id, comment: `${member.name} as ${role}` });
  return { member, password };
}

export function setRole(id, role, actor) {
  const member = findMember(id);
  if (!ROLES.includes(role)) badRequest(`role must be one of ${ROLES.join(", ")}`);
  if (member.role === "admin" && role !== "admin") keepOneAdmin();
  member.role = role;
  audit({ actor, action: "member-role", kind: "member", key: id, comment: `${member.name} is now ${role}` });
  return member;
}

export function deleteMember(id, actor) {
  const member = findMember(id);
  if (member.id === actor.id) badRequest("you can't delete yourself");
  if (member.role === "admin") keepOneAdmin();
  state.members.splice(state.members.indexOf(member), 1);
  destroyMemberSessions(id);
  audit({ actor, action: "member-deleted", kind: "member", key: id, comment: member.name });
}

/** Returns the new generated password and logs the member out everywhere. */
export async function resetPassword(id, actor) {
  const member = findMember(id);
  const password = randomToken("", 18);
  member.passwordHash = await hashPassword(password);
  destroyMemberSessions(id);
  audit({ actor, action: "password-reset", kind: "member", key: id, comment: member.name });
  return password;
}

/** Change your own password. Other sessions of yours are logged out. */
export async function changePassword(member, current, next, keepSessionId) {
  if (typeof next !== "string" || next.length < MIN_PASSWORD_LENGTH || next.length > 1024) {
    badRequest(`the new password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (typeof current !== "string" || !(await verifyPassword(current, member.passwordHash))) {
    throw new HttpError(403, "current password is wrong");
  }
  member.passwordHash = await hashPassword(next);
  destroyMemberSessions(member.id, keepSessionId);
  audit({ actor: { id: member.id, name: member.name }, action: "password-changed", kind: "member", key: member.id });
}

function findMember(id) {
  const member = state.members.find((m) => m.id === id);
  if (!member) notFound("unknown member");
  return member;
}

function keepOneAdmin() {
  if (state.members.filter((m) => m.role === "admin").length <= 1) badRequest("there must be at least one admin");
}
