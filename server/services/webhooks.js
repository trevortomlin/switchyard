import { createHmac } from "node:crypto";
import { config } from "../config.js";
import { bus, state, touch } from "../db.js";
import { checkOutboundUrl, postJson } from "../outbound.js";
import { decrypt, encrypt } from "../secrets.js";
import { badRequest, notFound, shortId } from "../util.js";
import { audit } from "./changes.js";

const RETRY_DELAYS_MS = [1000, 5000, 25_000];
const MAX_DELIVERIES = 100;

export function startWebhooks() {
  bus.on("audit", (entry) => {
    for (const hook of state.webhooks) {
      if (hook.enabled) deliver(hook, entry);
    }
  });
}

/** Receivers verify X-Switchyard-Signature: hex HMAC-SHA256 of the raw body with the shared secret. */
export function sign(secret, body) {
  return createHmac("sha256", secret).update(body).digest("hex");
}

async function deliver(hook, entry, attempt = 1) {
  const body = JSON.stringify({
    id: entry.id,
    date: entry.date,
    kind: entry.kind,
    action: entry.action,
    key: entry.key,
    env: entry.env,
    actor: entry.actor?.name,
    comment: entry.comment,
    version: entry.after?.version,
  });
  const headers = { "X-Switchyard-Signature": sign(decrypt(hook.secretEncrypted), body), "X-Switchyard-Delivery": entry.id };
  const delivery = { id: shortId(), hookId: hook.id, entryId: entry.id, at: Date.now(), attempt, status: null, error: null };
  try {
    delivery.status = await postJson(hook.url, body, headers, { allowedHosts: config.webhookAllowedHosts });
  } catch (err) {
    delivery.error = err.message;
  }
  state.webhookDeliveries.unshift(delivery);
  if (state.webhookDeliveries.length > MAX_DELIVERIES) state.webhookDeliveries.length = MAX_DELIVERIES;
  touch();

  const failed = delivery.error || delivery.status >= 500 || delivery.status === 429;
  const delay = RETRY_DELAYS_MS[attempt - 1];
  if (failed && delay) setTimeout(() => deliver(hook, entry, attempt + 1), delay).unref();
}

export function createWebhook({ name, url, secret }, actor) {
  const problem = checkOutboundUrl(url);
  if (problem) badRequest(problem);
  if (typeof secret !== "string" || secret.length < 16 || secret.length > 256) badRequest("secret must be 16-256 characters");
  if (name !== undefined && (typeof name !== "string" || name.length > 100)) badRequest("name must be at most 100 characters");
  if (state.webhooks.length >= 20) badRequest("at most 20 webhooks");
  const hook = { id: shortId(), name: name || new URL(url).host, url, secretEncrypted: encrypt(secret), enabled: true };
  state.webhooks.push(hook);
  audit({ actor, action: "webhook-created", kind: "webhook", key: hook.id, comment: hook.name });
  return hook;
}

export function updateWebhook(id, { enabled }, actor) {
  const hook = state.webhooks.find((h) => h.id === id);
  if (!hook) notFound("unknown webhook");
  if (typeof enabled !== "boolean") badRequest("enabled must be true or false");
  hook.enabled = enabled;
  audit({ actor, action: enabled ? "webhook-enabled" : "webhook-disabled", kind: "webhook", key: id, comment: hook.name });
  return hook;
}

export function deleteWebhook(id, actor) {
  const index = state.webhooks.findIndex((h) => h.id === id);
  if (index === -1) notFound("unknown webhook");
  const [hook] = state.webhooks.splice(index, 1);
  audit({ actor, action: "webhook-deleted", kind: "webhook", key: id, comment: hook.name });
}
