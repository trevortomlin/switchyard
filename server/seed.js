import { randomBytes } from "node:crypto";
import { encrypt, hashPasswordSync, randomToken, sha256 } from "./secrets.js";

export const DEMO_PASSWORD = "switchyard-demo";
const DEMO_SHOP_ORIGIN = "http://localhost:4000";

function environment(key, name, color, settings, demo) {
  const sdkKey = demo ? `sdk-${key}-demo` : randomToken("sdk-");
  return {
    key,
    name,
    color,
    ...settings,
    clientSideId: demo ? `client-${key}-demo` : randomToken("cli-", 12),
    sdkKeyHash: sha256(sdkKey),
    sdkKeyEncrypted: encrypt(sdkKey),
    sdkKeyHint: sdkKey.slice(-4),
    allowedOrigins: demo ? [DEMO_SHOP_ORIGIN] : [],
  };
}

function flag(key, settings, config, environments) {
  const salt = randomBytes(4).toString("hex");
  const configs = {};
  for (const env of environments) {
    configs[env] = {
      on: false,
      offVariation: 0,
      fallthrough: { variation: 0 },
      targets: [],
      rules: [],
      prerequisites: [],
      trackEvents: false,
      salt,
      version: 1,
      ...structuredClone(config),
    };
  }
  return {
    key,
    description: "",
    tags: [],
    temporary: true,
    clientSide: true,
    archived: false,
    createdAt: Date.now(),
    createdBy: "seed",
    ...settings,
    environments: configs,
  };
}

function rollout(weights) {
  return { rollout: { contextKind: "user", bucketBy: "key", variations: weights.map(([variation, weight]) => ({ variation, weight })) } };
}

function segments() {
  return {
    "beta-testers": {
      key: "beta-testers",
      name: "Beta testers",
      description: "Carol by key, plus anyone with an @example.dev email.",
      contextKind: "user",
      included: ["carol"],
      excluded: [],
      rules: [{ id: "staff-email", clauses: [{ contextKind: "user", attribute: "email", op: "endsWith", values: ["@example.dev"] }] }],
      version: 1,
      createdAt: Date.now(),
    },
  };
}

/**
 * Sample data. In demo mode the keys and passwords are fixed and documented, so the example
 * shop works without setup. Otherwise every secret is random and one admin account is created;
 * its password is returned so the caller can print it once.
 */
export function seed({ demo }) {
  const environments = [
    environment("test", "Test", "#2f9e44", { secureMode: false, requireApproval: false }, demo),
    environment("production", "Production", "#c92a2a", { secureMode: true, requireApproval: true }, demo),
  ];
  const envKeys = environments.map((e) => e.key);
  const enterprise = { contextKind: "organization", attribute: "plan", op: "in", values: ["enterprise"] };

  let members;
  let initialPassword;
  if (demo) {
    const hash = hashPasswordSync(DEMO_PASSWORD);
    members = [
      { id: "ada", name: "Ada", email: "ada@switchyard.local", role: "admin", passwordHash: hash },
      { id: "wes", name: "Wes", email: "wes@switchyard.local", role: "writer", passwordHash: hash },
      { id: "rae", name: "Rae", email: "rae@switchyard.local", role: "reader", passwordHash: hash },
    ];
  } else {
    initialPassword = randomToken("", 18);
    members = [{ id: "admin", name: "Admin", email: "admin@localhost", role: "admin", passwordHash: hashPasswordSync(initialPassword) }];
  }

  const flags = [
    flag(
      "maintenance-banner",
      { name: "Maintenance banner", description: "Kill switch for the site-wide maintenance notice.", tags: ["ops"], temporary: false, variations: [false, true] },
      { fallthrough: { variation: 1 } },
      envKeys,
    ),
    flag(
      "button-color",
      { name: "Button color", description: "Call-to-action color. Canada gets green.", tags: ["ui"], temporary: false, variations: ["royalblue", "seagreen", "darkorange"] },
      { on: true, rules: [{ id: "canada", clauses: [{ contextKind: "user", attribute: "country", op: "in", values: ["CA"] }], variation: 1 }] },
      envKeys,
    ),
    flag(
      "new-checkout",
      { name: "New checkout", description: "One-click checkout. Alice, beta testers and enterprise orgs first, then 25% of everyone.", tags: ["checkout"], variations: [false, true] },
      {
        on: true,
        targets: [{ contextKind: "user", variation: 1, values: ["alice"] }],
        rules: [
          { id: "beta", clauses: [{ attribute: "segmentMatch", op: "segmentMatch", values: ["beta-testers"] }], variation: 1 },
          { id: "enterprise", clauses: [enterprise], variation: 1 },
        ],
        fallthrough: rollout([[1, 25], [0, 75]]),
      },
      envKeys,
    ),
    flag(
      "checkout-confetti",
      { name: "Checkout confetti", description: "Only for contexts that get the new checkout.", tags: ["checkout"], variations: [false, true] },
      { on: true, prerequisites: [{ key: "new-checkout", variation: 1 }], fallthrough: { variation: 1 } },
      envKeys,
    ),
    flag(
      "pricing-banner",
      { name: "Pricing banner", description: "Three offers split evenly, for experiments on purchases.", tags: ["growth"], variations: ["none", "10% off", "free shipping"] },
      { on: true, fallthrough: rollout([[0, 34], [1, 33], [2, 33]]) },
      envKeys,
    ),
    flag(
      "beta-search",
      { name: "Beta search", description: "Semantic search for app versions newer than 2.0.0.", tags: ["search"], variations: [false, true] },
      { on: true, rules: [{ id: "new-app", clauses: [{ contextKind: "user", attribute: "appVersion", op: "semVerGreaterThan", values: ["2.0.0"] }], variation: 1 }] },
      envKeys,
    ),
    flag(
      "api-rate-limit",
      { name: "API rate limit", description: "Requests per minute. Server-side only.", tags: ["backend"], temporary: false, clientSide: false, variations: [100, 500, 1000] },
      { on: true, rules: [{ id: "enterprise", clauses: [enterprise], variation: 2 }] },
      envKeys,
    ),
  ];

  const webhooks = demo
    ? [{ id: "wh-demo", name: "Example shop", url: `${DEMO_SHOP_ORIGIN}/webhooks/flags`, secretEncrypted: encrypt("whsec-demo-0001"), enabled: true }]
    : [];

  return {
    initialPassword,
    state: {
      demo,
      environments,
      members,
      flags: Object.fromEntries(flags.map((f) => [f.key, f])),
      segments: Object.fromEntries(envKeys.map((env) => [env, segments()])),
      metrics: [
        { key: "purchase", name: "Purchase" },
        { key: "checkout-error", name: "Checkout error" },
        { key: "add-to-cart", name: "Add to cart" },
      ],
      webhooks,
      webhookDeliveries: [],
      audit: [],
      approvals: [],
      scheduled: [],
      rollouts: [],
      triggers: [],
      experiments: [],
    },
  };
}
