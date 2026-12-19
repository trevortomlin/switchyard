import http from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { init } from "../../sdk/node/index.js";
import { readBody, readJson, sendJson, setSecurityHeaders } from "../../server/http.js";
import { serveStatic } from "../../server/static.js";

const PORT = Number(process.env.PORT ?? 4000);
const HOST = process.env.HOST ?? "127.0.0.1";
const FLAGS_URL = process.env.SWITCHYARD_URL ?? "http://localhost:3000";
const STREAM_URL = process.env.SWITCHYARD_STREAM_URL ?? FLAGS_URL;
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET ?? "whsec-demo-0001";
const STATIC_DIR = fileURLToPath(new URL("../../dist/shop", import.meta.url));

const ENVIRONMENTS = {
  test: { sdkKey: process.env.SDK_KEY_TEST ?? "sdk-test-demo", clientSideId: process.env.CLIENT_ID_TEST ?? "client-test-demo" },
  production: { sdkKey: process.env.SDK_KEY_PRODUCTION ?? "sdk-production-demo", clientSideId: process.env.CLIENT_ID_PRODUCTION ?? "client-production-demo" },
};

const flagClients = Object.fromEntries(
  Object.entries(ENVIRONMENTS).map(([env, { sdkKey }]) => [env, init(sdkKey, { baseUri: STREAM_URL, eventsUri: FLAGS_URL })]),
);

const ORGS = {
  acme: { key: "acme", name: "Acme Corp", plan: "enterprise" },
  smallco: { key: "smallco", name: "SmallCo", plan: "startup" },
  freelancers: { key: "freelancers", name: "Freelancers", plan: "free" },
};

const USERS = {
  alice: { key: "alice", name: "Alice", email: "alice@mail.test", country: "US", appVersion: "1.9.0", org: "smallco" },
  bob: { key: "bob", name: "Bob", email: "bob@acme.test", country: "CA", appVersion: "2.4.1", org: "acme" },
  carol: { key: "carol", name: "Carol", email: "carol@mail.test", country: "US", appVersion: "2.0.0", org: "smallco" },
  dave: { key: "dave", name: "Dave", email: "dave@example.dev", country: "GB", appVersion: "2.1.0", org: "freelancers" },
};

/** The user plus their organization, so rules can target either. */
function contextFor({ org, ...user }) {
  return { kind: "multi", user, organization: ORGS[org] };
}

const receivedWebhooks = [];

const routes = {
  "GET /api/users": () => Object.values(USERS).map(({ key, name, org }) => ({ key, name, org: ORGS[org].name })),

  "GET /api/session": ({ query }) => {
    const { env, client, context } = lookup(query.get("env"), query.get("user"));
    return {
      env,
      context,
      clientSideId: ENVIRONMENTS[env].clientSideId,
      flagsUrl: FLAGS_URL,
      hash: client.secureModeHash(context),
      bootstrap: client.allFlagsState(context, { clientSideOnly: true }).toJSON(),
      apiRateLimit: client.variation("api-rate-limit", context, 100),
    };
  },

  "POST /api/checkout": ({ body }) => {
    const { client, context } = lookup(body.env, body.user);
    const newCheckout = client.variation("new-checkout", context, false);
    const errorRate = Math.min(Math.max(Number(body.errorRate) || 0, 0), 1);
    if (newCheckout && Math.random() < errorRate) {
      client.track("checkout-error", context);
      return { ok: false, flow: "new", error: "the new checkout failed (simulated)" };
    }
    client.track("purchase", context);
    return { ok: true, flow: newCheckout ? "new" : "classic" };
  },

  // Synthetic traffic, so experiments and guarded rollouts have data. Purchase odds depend on
  // what each visitor is served; errors only happen in the new checkout.
  "POST /api/simulate": async ({ body }) => {
    const { client } = lookup(body.env, "alice");
    const visitors = Math.min(Math.max(Number(body.visitors) || 200, 1), 5000);
    const errorRate = Math.min(Math.max(Number(body.errorRate) || 0, 0), 1);
    const tally = { visitors, newCheckout: 0, purchases: 0, errors: 0 };
    const pick = (list) => list[Math.floor(Math.random() * list.length)];

    for (let i = 0; i < visitors; i++) {
      const id = Math.random().toString(36).slice(2, 10);
      const context = contextFor({
        key: `visitor-${id}`,
        name: `Visitor ${id}`,
        country: pick(["US", "US", "US", "CA", "GB", "DE"]),
        appVersion: pick(["1.9.0", "2.0.0", "2.1.0", "2.4.1"]),
        org: pick(["smallco", "freelancers", "freelancers"]),
      });
      const newCheckout = client.variation("new-checkout", context, false);
      const banner = client.variation("pricing-banner", context, "none");
      client.variation("button-color", context, "royalblue");
      if (newCheckout) tally.newCheckout++;

      if (newCheckout && Math.random() < errorRate) {
        client.track("checkout-error", context);
        tally.errors++;
        continue;
      }
      const odds = 0.08 + (newCheckout ? 0.03 : 0) + ({ "10% off": 0.02, "free shipping": 0.05 }[banner] ?? 0);
      if (Math.random() < odds) {
        client.track("purchase", context);
        tally.purchases++;
      }
    }
    await client.flush();
    return tally;
  },

  "GET /api/webhooks": () => receivedWebhooks,
};

function lookup(envName, userKey) {
  const env = Object.hasOwn(ENVIRONMENTS, envName) ? envName : "test";
  if (!Object.hasOwn(USERS, userKey)) throw Object.assign(new Error("unknown user"), { status: 400 });
  return { env, client: flagClients[env], context: contextFor(USERS[userKey]) };
}

async function receiveWebhook(req, res) {
  const raw = await readBody(req);
  const expected = Buffer.from(createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex"));
  const actual = Buffer.from(String(req.headers["x-switchyard-signature"] ?? ""));
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return sendJson(res, 401, { error: "bad signature" });
  const event = JSON.parse(raw);
  receivedWebhooks.unshift(event);
  receivedWebhooks.length = Math.min(receivedWebhooks.length, 20);
  sendJson(res, 200, { ok: true });
}

const server = http.createServer(async (req, res) => {
  setSecurityHeaders(res);
  res.setHeader("Content-Security-Policy", `default-src 'self'; connect-src 'self' ${FLAGS_URL}; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`);
  const url = new URL(req.url, "http://localhost");
  try {
    if (req.method === "POST" && url.pathname === "/webhooks/flags") return await receiveWebhook(req, res);
    const handler = routes[`${req.method} ${url.pathname}`];
    if (handler) {
      const body = req.method === "POST" ? await readJson(req) : {};
      return sendJson(res, 200, await handler({ query: url.searchParams, body }));
    }
    if (req.method === "GET" && (await serveStatic(req, res, STATIC_DIR, url.pathname))) return;
    sendJson(res, 404, { error: "not found" });
  } catch (err) {
    sendJson(res, err.status ?? 500, { error: err.status ? err.message : "internal error" });
  }
});

server.listen(PORT, HOST, () => console.log(`[shop] http://localhost:${PORT}`));

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    await Promise.all(Object.values(flagClients).map((client) => client.close()));
    process.exit(0);
  });
}
