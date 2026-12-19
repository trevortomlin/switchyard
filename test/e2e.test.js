import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "../server/app.js";
import { secureModeHash } from "../server/auth.js";
import { initDb, state } from "../server/db.js";
import { loadMasterKey } from "../server/secrets.js";
import { closeAllStreams } from "../server/sse.js";
import { createRelay } from "../relay/relay.js";
import { init } from "../sdk/node/index.js";
import { connectSSE } from "../sdk/node/sse.js";

let server;
let base;
const quiet = { log() {}, warn() {} };
const bob = { kind: "multi", user: { key: "bob", country: "CA" }, organization: { key: "acme", plan: "enterprise" } };
const cookies = {};

before(async () => {
  loadMasterKey();
  initDb({ demo: true });
  server = createApp().listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
  for (const name of ["ada", "wes", "rae"]) cookies[name] = await login(`${name}@switchyard.local`, "switchyard-demo");
});

after(() => {
  closeAllStreams();
  server.closeAllConnections();
  server.close();
});

async function login(email, password) {
  const res = await post("/auth/login", { email, password });
  assert.equal(res.status, 200);
  return res.headers.get("set-cookie").split(";")[0];
}

function post(path, body, headers = {}) {
  return fetch(`${base}${path}`, { method: "POST", headers: { Origin: base, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
}

function admin(method, path, body, who = "ada", headers = {}) {
  return fetch(`${base}${path}`, {
    method,
    headers: { Cookie: cookies[who], Origin: base, ...(body !== undefined && { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const encode = (context) => Buffer.from(JSON.stringify(context)).toString("base64url");

/** The first SSE message from `path`, read with the given headers. */
function firstMessage(path, headers) {
  return new Promise((resolve, reject) => {
    const conn = connectSSE(`${base}${path}`, {
      headers,
      onEvent: (event, data) => {
        conn.close();
        resolve({ event, data });
      },
      onError: (err) => {
        conn.close();
        reject(err);
      },
    });
  });
}

test("server SDK loads flags, evaluates locally and gets live updates", async () => {
  const client = init("sdk-test-demo", { baseUri: base, logger: quiet });
  await client.waitForInitialization({ timeout: 5 });
  assert.equal(client.variation("button-color", bob, "royalblue"), "seagreen");
  assert.equal(client.variation("api-rate-limit", bob, 100), 1000);

  const updated = once(client, "update:button-color");
  const res = await admin("PATCH", "/admin/flags/button-color/environments/test", { patch: { on: false } });
  assert.equal(res.status, 200);
  await updated;
  assert.equal(client.variation("button-color", bob, "x"), "royalblue");
  await client.close();
});

test("login sets a strict HttpOnly cookie, and bad credentials get 401", async () => {
  const res = await post("/auth/login", { email: "ada@switchyard.local", password: "switchyard-demo" });
  const cookie = res.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.equal((await post("/auth/login", { email: "ada@switchyard.local", password: "wrong" })).status, 401);
  assert.equal((await post("/auth/login", { email: "nobody@switchyard.local", password: "wrong" })).status, 401);
});

test("roles: readers can't write; no session gets 401", async () => {
  assert.equal((await admin("POST", "/admin/flags", { key: "x" }, "rae")).status, 403);
  assert.deepEqual(await (await fetch(`${base}/auth/me`)).json(), { member: null });
  assert.equal((await fetch(`${base}/admin/stream`)).status, 401);
  assert.equal((await admin("POST", "/admin/environments/test/sdk-key/reveal", {}, "wes")).status, 403);
});

test("state-changing admin requests need a same-site Origin and a JSON body", async () => {
  assert.equal((await admin("POST", "/admin/flags", { key: "csrf-1" }, "ada", { Origin: "https://evil.example" })).status, 403);
  const form = await fetch(`${base}/admin/flags`, { method: "POST", headers: { Cookie: cookies.ada, Origin: base, "Content-Type": "application/x-www-form-urlencoded" }, body: "key=csrf-2" });
  assert.equal(form.status, 415);
  assert.equal(state.flags["csrf-1"] ?? state.flags["csrf-2"], undefined);
});

test("the dashboard stream never contains secrets", async () => {
  const { event, data } = await firstMessage("/admin/stream", { Cookie: cookies.ada });
  assert.equal(event, "state");
  for (const field of ["passwordHash", "sdkKeyEncrypted", "sdkKeyHash", "secretEncrypted", "tokenHash", "sdk-test-demo"]) {
    assert.ok(!data.includes(field), `stream contains ${field}`);
  }
});

test("production changes return 202 and wait for another member's approval", async () => {
  const res = await admin("PATCH", "/admin/flags/maintenance-banner/environments/production", { patch: { on: true } }, "wes");
  assert.equal(res.status, 202);
  const { approval } = await res.json();
  assert.equal(state.flags["maintenance-banner"].environments.production.on, false);
  assert.equal((await admin("POST", `/admin/approvals/${approval.id}/approve`, {}, "wes")).status, 403);
  assert.equal((await admin("POST", `/admin/approvals/${approval.id}/approve`, {}, "ada")).status, 200);
  assert.equal(state.flags["maintenance-banner"].environments.production.on, true);
});

test("client endpoints: only client-side flags, secure mode, origins and context limits", async () => {
  const flags = await (await fetch(`${base}/sdk/evalx/client-test-demo?context=${encode(bob)}`)).json();
  assert.equal(flags["new-checkout"].value, true);
  assert.equal(flags["api-rate-limit"], undefined, "server-side flags never reach browsers");

  const prod = `${base}/sdk/evalx/client-production-demo?context=${encode(bob)}`;
  assert.equal((await fetch(prod)).status, 403);
  assert.equal((await fetch(`${prod}&h=${secureModeHash("sdk-production-demo", bob)}`)).status, 200);

  const evil = await fetch(`${base}/sdk/evalx/client-test-demo?context=${encode(bob)}`, { headers: { Origin: "https://evil.example" } });
  assert.equal(evil.status, 403);
  const shop = await fetch(`${base}/sdk/evalx/client-test-demo?context=${encode(bob)}`, { headers: { Origin: "http://localhost:4000" } });
  assert.equal(shop.headers.get("access-control-allow-origin"), "http://localhost:4000");

  const huge = { key: "x", blob: "y".repeat(5000) };
  assert.equal((await fetch(`${base}/sdk/evalx/client-test-demo?context=${encode(huge)}`)).status, 400);
});

test("client stream sends values once and only re-sends when they change", async () => {
  const messages = [];
  const conn = connectSSE(`${base}/sdk/eval/client-test-demo?context=${encode(bob)}`, { onEvent: (event, data) => messages.push(JSON.parse(data)) });
  await waitFor(() => messages.length === 1);
  await admin("PATCH", "/admin/flags/api-rate-limit/environments/test", { patch: { on: false } });
  await admin("PATCH", "/admin/flags/pricing-banner/environments/test", { patch: { on: false } });
  await waitFor(() => messages.length === 2);
  assert.equal(messages[1]["pricing-banner"].reason.kind, "OFF");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(messages.length, 2, "the server-side flag change produced no message");
  conn.close();
});

test("oversized bodies get 413", async () => {
  const res = await admin("POST", "/admin/metrics", { key: "big", name: "x".repeat(70 * 1024) });
  assert.equal(res.status, 413);
});

test("repeated failed logins are rate limited", async () => {
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await post("/auth/login", { email: "target@switchyard.local", password: `guess-${i}` })).status);
  assert.deepEqual(codes, [401, 401, 401, 401, 401, 429]);
});

test("events from the SDK show up in insights", async () => {
  const client = init("sdk-test-demo", { baseUri: base, logger: quiet });
  await client.waitForInitialization({ timeout: 5 });
  for (let i = 0; i < 10; i++) client.variation("beta-search", { key: `u${i}`, appVersion: "2.5.0" }, false);
  client.track("purchase", { key: "u1" });
  await client.flush();
  const { event, data } = await new Promise((resolve) => {
    const conn = connectSSE(`${base}/admin/stream`, {
      headers: { Cookie: cookies.rae },
      onEvent: (e, d) => {
        if (e !== "insights") return;
        conn.close();
        resolve({ event: e, data: d });
      },
    });
  });
  assert.equal(event, "insights");
  const insights = JSON.parse(data).test;
  assert.equal(insights.flags["beta-search"].last60[1], 10);
  assert.equal(insights.customEvents.purchase.count, 1);
  await client.close();
});

test("rotating the SDK key disconnects streams and the old key stops working", async () => {
  const before = await fetch(`${base}/sdk/latest-all`, { headers: { Authorization: "sdk-test-demo" } });
  assert.equal(before.status, 200);
  const closed = new Promise((resolve) => {
    const conn = connectSSE(`${base}/sdk/stream`, {
      headers: { Authorization: "sdk-test-demo" },
      onError: (err) => {
        conn.close();
        resolve(err);
      },
      onEvent: () => {},
    });
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const res = await admin("POST", "/admin/environments/test/sdk-key/rotate", {});
  const { sdkKey } = await res.json();
  await closed;
  assert.equal((await fetch(`${base}/sdk/latest-all`, { headers: { Authorization: "sdk-test-demo" } })).status, 401);
  assert.equal((await fetch(`${base}/sdk/latest-all`, { headers: { Authorization: sdkKey } })).status, 200);
  const revealed = await (await admin("POST", "/admin/environments/test/sdk-key/reveal", {})).json();
  assert.equal(revealed.sdkKey, sdkKey);
  assert.equal(state.audit.filter((e) => e.action === "sdk-key-revealed").length, 1);
});

test("relay passes flags and updates through", async () => {
  const sdkKey = await (await admin("POST", "/admin/environments/production/sdk-key/reveal", {})).json().then((r) => r.sdkKey);
  const relay = createRelay({ upstream: base, sdkKeys: [sdkKey], logger: quiet }).listen(0, "127.0.0.1");
  await once(relay, "listening");
  const relayUrl = `http://127.0.0.1:${relay.address().port}`;
  await waitFor(async () => (await fetch(`${relayUrl}/sdk/latest-all`, { headers: { Authorization: sdkKey } })).status === 200);

  const client = init(sdkKey, { baseUri: relayUrl, eventsUri: base, logger: quiet });
  await client.waitForInitialization({ timeout: 5 });
  assert.equal(client.variation("api-rate-limit", bob, 100), 1000);
  assert.equal((await fetch(`${relayUrl}/sdk/latest-all`, { headers: { Authorization: "sdk-wrong" } })).status, 401);

  const updated = once(client, "update:api-rate-limit");
  const res = await admin("PATCH", "/admin/flags/api-rate-limit/environments/production", { patch: { on: false } }, "wes");
  const { approval } = await res.json();
  await admin("POST", `/admin/approvals/${approval.id}/approve`, {}, "ada");
  await updated;
  assert.equal(client.variation("api-rate-limit", bob, 0), 100);

  await client.close();
  relay.closeUpstream();
  relay.closeAllConnections();
  relay.close();
});

test("triggers fire over HTTP with their one-time token", async () => {
  const created = await (await admin("POST", "/admin/triggers", { flagKey: "beta-search", env: "test", action: "off" }, "wes")).json();
  assert.equal(created.trigger.tokenHash, undefined);
  assert.equal((await fetch(`${base}/triggers/${created.token}`, { method: "POST" })).status, 409, "disabled until enabled");
  assert.equal((await admin("POST", `/admin/triggers/${created.trigger.id}/enable`, {}, "wes")).status, 200);
  const fired = await fetch(`${base}/triggers/${created.token}`, { method: "POST" });
  assert.equal(fired.status, 200);
  assert.equal(state.flags["beta-search"].environments.test.on, false);
});

test("security headers are set on every response", async () => {
  const res = await fetch(`${base}/does-not-exist.js`);
  assert.match(res.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
});

async function waitFor(check, timeoutMs = 3000) {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
