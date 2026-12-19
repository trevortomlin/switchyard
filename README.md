<div align="center">

# Switchyard

**A self-hosted feature flag platform: targeting rules, streaming SDKs, experiments and guarded rollouts.**

[![CI](https://github.com/trevortomlin/switchyard/actions/workflows/ci.yml/badge.svg)](https://github.com/trevortomlin/switchyard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)
![Runtime dependencies: 0](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)

[Features](#features) · [Quick start](#quick-start) · [SDKs](#using-the-sdks) · [How it works](#how-it-works) · [Deploying](#running-it-for-real) · [Security](#security)

<img src="docs/screenshots/flags.png" alt="Switchyard flag list" width="900">

</div>

Switchyard decides who sees which version of your product, and lets you change that decision
without a deploy. Turn a feature on for one customer, 10% of users, or everyone in Canada on app
version 2.1 or newer. Measure whether it helped. Roll it back automatically if it made things worse.

The whole thing is written from scratch in plain Node.js with no runtime dependencies. It has a
rules engine, server and browser SDKs that update live over server-sent events, a relay proxy, and
a React dashboard.

## Features

<table>
<tr>
<td width="50%" valign="top">

### Targeting
Serve variations to individual contexts, to rules built from 14 operators (string, number, date,
semver, regex), to reusable segments, or to a percentage. Flags can depend on other flags. Every
change is versioned, so two people editing at once get a conflict instead of a silent overwrite.

</td>
<td width="50%"><img src="docs/screenshots/flag-targeting.png" alt="Targeting rules editor"></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/experiments.png" alt="Experiment results"></td>
<td width="50%" valign="top">

### Experiments
Compare variations on any metric you track. Results show the conversion rate, the lift with a 95%
credible interval, and the Bayesian chance to beat control. A sample ratio mismatch check warns
when the traffic split looks wrong, so you don't trust broken data.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Guarded rollouts
Raise a percentage in steps on a schedule. Attach a guard metric, such as an error event, and the
rollout reverts itself as soon as the new variation is credibly worse than the old one. This
screenshot shows one that caught a 7% error rate and rolled back.

</td>
<td width="50%"><img src="docs/screenshots/flag-automation.png" alt="A guarded rollout that rolled back"></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/approvals.png" alt="Approval requests"></td>
<td width="50%" valign="top">

### Approvals and audit
Environments can require a second person to approve any change that affects what users get. Every
change lands in an audit log with who, when and why, and is delivered to signed webhooks.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Context debugger
Paste any context and see what it gets for every flag, and which rule decided it. Recently seen
contexts from your SDKs are one click away.

</td>
<td width="50%"><img src="docs/screenshots/contexts.png" alt="Context debugger"></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/shop.png" alt="Example shop using the SDKs"></td>
<td width="50%" valign="top">

### Live SDKs
The Node SDK keeps every rule in memory and evaluates locally, so a flag check is a function call
with no network round trip. The React SDK never sees rules, only its own values. Both update within
milliseconds of a change. The included example shop uses both.

</td>
</tr>
</table>

Also included:

- **Multi-contexts.** Target users, organizations, devices or any other kind, and roll out by
  organization so a whole company gets the same experience.
- **Insights.** Evaluation counts per variation, and flag status (new, active, launched, inactive)
  that tells you when a temporary flag is safe to delete.
- **Scheduled changes** and **trigger URLs** that turn a flag off from a monitoring alert.
- **Code references.** Find where each flag key is used in your code.
- **Relay proxy.** Many services share one upstream connection and keep working if the flag
  service goes down.
- **Roles.** Readers, writers and admins, with member management and password resets.

## Quick start

Requires Node.js 22 or newer.

```sh
git clone https://github.com/trevortomlin/switchyard.git
cd switchyard
npm install
npm start
```

`npm start` builds the frontends and starts three processes with demo data:

| Service | URL | |
| --- | --- | --- |
| Dashboard | http://localhost:3000 | log in as `ada@switchyard.local` / `switchyard-demo` |
| Example shop | http://localhost:4000 | a Node backend and a React page, both using the SDKs |
| Relay proxy | http://localhost:3030 | the shop's backend reads its flags through it |

`wes@switchyard.local` (writer) and `rae@switchyard.local` (reader) use the same password.

> [!NOTE]
> Demo mode uses fixed, published keys and passwords so everything works without setup. Use it on
> your own machine only. `npm run reset` deletes the demo data.

### A five-minute tour

1. **Live updates.** Open the shop and the dashboard side by side. In the Test environment, turn
   off `button-color`. The shop's button changes color without a reload.
2. **Targeting.** Switch users in the shop. Bob is in Canada at an enterprise company, so he gets
   the green button and the new checkout. Carol gets the new checkout from the beta testers segment.
3. **Approvals.** Turn on `maintenance-banner` in Production. It waits for review. Log in as Wes in
   a private window and approve it.
4. **Experiments.** Start an experiment on `pricing-banner` with the `purchase` metric, then press
   **Send traffic** in the shop a few times. Free shipping wins.
5. **Guarded rollouts.** On `new-checkout`, open **Automation** and start a rollout guarded by
   `checkout-error`. Send traffic with an error rate of 0.3 and watch it roll back.

## Using the SDKs

### Server side (Node)

Create one client per environment when the process starts. Evaluation is local and synchronous.

```js
import { init } from "./sdk/node/index.js";

const flags = init(process.env.SWITCHYARD_SDK_KEY, { baseUri: "https://flags.example.com" });
await flags.waitForInitialization({ timeout: 10 });

const context = {
  kind: "multi",
  user: { key: user.id, email: user.email, country: user.country },
  organization: { key: org.id, plan: org.plan },
};

if (flags.variation("new-checkout", context, false)) {
  // the new code path
}

flags.track("purchase", context);
```

`variationDetail()` also returns why a value was served. `allFlagsState()` and `secureModeHash()`
prepare a browser session, below.

### Browser (React)

Your backend builds the context, so users can't claim to be someone else. It sends the page a
signed hash and the precomputed values, so the first render is already correct.

```js
// backend
res.json({
  context,
  hash: flags.secureModeHash(context),
  bootstrap: flags.allFlagsState(context, { clientSideOnly: true }).toJSON(),
});
```

```jsx
// frontend
import { createFlagsProvider, useBoolVariation } from "./sdk/browser/react.js";

const FlagsProvider = createFlagsProvider(clientSideId, session.context, {
  baseUrl: "https://flags.example.com",
  hash: session.hash,
  bootstrap: session.bootstrap,
});

root.render(
  <FlagsProvider>
    <App />
  </FlagsProvider>,
);

function Checkout() {
  const newCheckout = useBoolVariation("new-checkout", false);
  return newCheckout ? <OneClickCheckout /> : <ClassicCheckout />;
}
```

There are hooks for every type: `useBoolVariation`, `useStringVariation`, `useNumberVariation`,
`useJsonVariation`, plus `useVariationDetail`, `useInitializationStatus` and `useFlagsClient`
(for `track()` and `identify()`). The complete example is in [`examples/shop`](examples/shop).

## How it works

```mermaid
flowchart LR
  D[Dashboard] -- REST --> S
  S -- SSE: state --> D
  S["Switchyard<br/>rules engine · approvals · insights"]
  S -- "SSE: rules" --> R[Relay proxy]
  R -- "SSE: rules" --> N["Your server<br/>Node SDK, local evaluation"]
  S -- "SSE: values for one context" --> B["Browser<br/>React SDK"]
  N -- "bootstrap + signed hash" --> B
  N -. analytics events .-> S
  B -. analytics events .-> S
```

A flag is evaluated in a fixed order: **off** → **prerequisites** → **individual targets** →
**rules** (the first match wins) → **default rule**. A percentage rollout hashes the flag key, a
per-flag salt and the context key into a stable bucket between 0 and 1. A context always lands in
the same bucket, so raising a rollout from 10% to 20% only adds people and never shuffles them.

Server SDKs receive the full rule set once and then a small patch per change. Browsers receive
only evaluated values, re-sent when they change. Both reconnect on their own, and apply versioned
updates in order even when messages arrive out of order.

[`docs/architecture.md`](docs/architecture.md) goes deeper: the data model, the stream protocol,
the analytics pipeline, the statistics behind experiments and guards, and the trade-offs.

## Running it for real

```sh
npm ci
npm run build
SWITCHYARD_SECRET_KEY="$(openssl rand -base64 32)" npm run serve
```

Outside demo mode, the first start generates random keys and one admin account, and prints its
password once.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST`, `PORT` | `127.0.0.1`, `3000` | listen address |
| `SWITCHYARD_DATA_DIR` | `./data` | where `db.json`, `insights.json` and `master.key` live |
| `SWITCHYARD_SECRET_KEY` | `data/master.key` | 32 bytes, base64; encrypts SDK keys and webhook secrets at rest |
| `TLS_CERT`, `TLS_KEY` | | serve HTTPS directly; enables HSTS and secure cookies |
| `TRUST_PROXY` | off | `1` behind a reverse proxy, to trust `X-Forwarded-For` and `-Proto` |
| `COOKIE_SECURE` | off | `1` when TLS ends at a proxy |
| `WEBHOOK_ALLOWED_HOSTS` | | `host:port` pairs webhooks may reach on private networks |
| `CODE_REFS_DIRS` | `examples` | folders scanned for flag keys |
| `MAX_STREAMS` | `5000` | open streams before new ones get 503 |

Run the relay with `SWITCHYARD_URL` and `RELAY_SDK_KEYS=key1,key2 npm run relay`.

Switchyard is designed for a single server. State is one JSON file written atomically, and
analytics stay in memory with periodic snapshots. This keeps it easy to run and easy to read.
Running several instances would need a shared database and a message bus.

## Security

| Area | Measures |
| --- | --- |
| Accounts | scrypt password hashes, constant-time login checks, rate limits per IP and per account |
| Sessions | random IDs in `HttpOnly`, `SameSite=Strict` cookies, stored hashed, ended on password change |
| CSRF | state-changing requests need a matching `Origin` header and a JSON body |
| Secrets | SDK keys and webhook secrets encrypted with AES-256-GCM; trigger tokens stored as hashes; files mode 0600 |
| Browsers | only client-side flag values leave the server; secure mode requires a signed context; per-environment origin allowlists |
| Input | size limits on every body, context and batch; config validation; regex rules checked for catastrophic backtracking |
| Webhooks | private, loopback and link-local addresses refused at connect time; no redirects; signed payloads |
| Headers | strict CSP, `nosniff`, `frame-ancestors 'none'`, `no-referrer`, HSTS under TLS |

Details and known limits are in [`SECURITY.md`](SECURITY.md).

## Project structure

```
engine/          rules engine and operators, shared by the server and the Node SDK
sdk/node/        server-side SDK: streaming, local evaluation, analytics
sdk/browser/     browser SDK and React hooks
sdk/shared/      context helpers and the event processor
server/          HTTP, auth, storage and validation; services/ holds the domain logic
relay/           relay proxy
dashboard/       React dashboard
examples/shop/   example backend and storefront
scripts/         build, dev runner, screenshots
test/            engine, service, SDK and end-to-end tests
```

## Development

```sh
npm run dev          # rebuild the frontends on every change
npm test             # the full test suite, about 3 seconds
npm run screenshots  # with npm start running: visit every page in headless Chromium,
                     # fail on any console error, and refresh docs/screenshots
```

The tests start real servers on random ports and cover the engine, the services, the SDKs and the
HTTP API, including the security controls above.

## License

[MIT](LICENSE)
