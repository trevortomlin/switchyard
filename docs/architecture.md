# Architecture

This is how Switchyard works and why it is built this way.

## Data model

Everything lives in one state object, saved to `data/db.json`:

- **environments**: `test` and `production` in the seed. Each has a client-side ID (public), an SDK
  key (secret: stored as a SHA-256 hash for lookup and AES-256-GCM ciphertext for display), and
  settings: secure mode, required approvals, allowed browser origins.
- **flags**: settings shared by all environments (key, name, variations, tags, whether browsers
  may see it), plus one targeting config per environment. A targeting config has `on`,
  `offVariation`, `targets`, `rules`, `prerequisites`, `fallthrough` (the default rule), `salt`,
  `trackEvents` and a `version`.
- **segments**, per environment: keys always included, keys always excluded, and rules.
- **members**, **approvals**, **scheduled** changes, **rollouts**, **triggers**, **experiments**,
  **metrics**, **webhooks** and the **audit** log.

Variations are referenced by index everywhere, so targeting stays valid when a variation's value
changes.

Every targeting change bumps the version for that flag in that environment. The dashboard sends
the version it edited as `baseVersion`, and a stale one gets 409 instead of overwriting someone
else's change. SDKs use the same version to ignore out-of-order stream messages.

Saving writes a temp file, calls fsync, then renames it, so a crash leaves the old file or the new
one, never half of one. The write is synchronous: the state is small, and it means a change is on
disk before the response goes out.

## Evaluation

[`engine/evaluate.js`](../engine/evaluate.js) is shared by the server and the Node SDK. For one
flag and one context:

1. **Off**: serve the off variation.
2. **Prerequisites**: each prerequisite flag must be on and serve the required variation for this
   context, else serve the off variation. A set of the flags on the current path catches cycles,
   so a loop fails instead of recursing, while diamond-shaped dependencies still work.
3. **Individual targets**: context keys listed per variation, per context kind.
4. **Rules**, in order, first match wins. A rule matches when all its clauses match. A clause
   reads one attribute of one context kind. If the context has no part of that kind, or no such
   attribute, the clause doesn't match, even when negated. Array attributes match if any element
   does.
5. **Default rule.**

Rules and the default rule serve either one variation or a rollout. For a rollout, the bucket is
`sha1(flagKey + "." + salt + "." + value)`: the first 15 hex digits divided by 16^15, a number in
[0, 1). `value` is the `bucketBy` attribute (default `key`) of the rollout's context kind. Weights
are walked in order until the bucket falls inside one. The hash doesn't depend on the weights, so
moving from 10% to 20% keeps everyone who already had the new variation.

Segment rules can use `segmentMatch` too, with the same cycle protection.

The result carries a reason (`OFF`, `TARGET_MATCH`, `RULE_MATCH` with the rule index,
`PREREQUISITE_FAILED`, `FALLTHROUGH`, or `ERROR` with a kind), which the dashboard, the SDKs and the
shop all show.

### Regex safety

A `matches` clause runs a pattern from the dashboard against attributes from untrusted clients.
Patterns are checked when saved, and again when compiled. Backreferences, lookarounds, more than
three repetition operators, and any repeated group that contains another repetition or an
alternation (the shapes behind catastrophic backtracking, like `(a+)+`) are refused. Inputs longer
than 256 characters never match. Together these bound the cost of every match.

## Streams

All streams are server-sent events: one long HTTP response, plain text, which browsers reconnect
automatically. There are three:

**`GET /sdk/stream`** (server-side SDKs, with the SDK key). A `put` with every flag and segment,
then a `patch` or `delete` per change, with paths like `/flags/new-checkout`. The SDK applies each
message only if its version is newer. Deletes leave a tombstone so a late patch can't bring a flag
back. If the stream drops, the SDK polls once and reconnects with exponential backoff and jitter.
It gives up on 401, which is what happens after a key rotation.

**`GET /sdk/eval/:clientSideId?context=...&h=...`** (browsers). The context is base64url JSON in
the URL because EventSource can only send GET. The server evaluates every client-side flag for
that context and sends the values with their reasons; browsers never see rules, segments or other
contexts' values. On a change, the server re-evaluates. Bursts of changes are merged into one
evaluation, and nothing is sent if the values didn't change. With secure mode on, `h` must be the
HMAC-SHA256 of the context's canonical key using the SDK key. Only your backend can compute it, so
one visitor can't ask for another's values.

**`GET /admin/stream`** (the dashboard). Sends the state in slices (flags, segments, audit, and so
on) and after each change only the slices that changed, plus analytics every 10 seconds.

The server-side payload for an environment is built once and shared by every stream until the
next change. A client that stops reading is dropped once 1 MB is buffered for it, instead of
holding memory; it reconnects and gets a fresh `put`.

## Relay proxy

The relay holds one stream per SDK key to the flag service, keeps the same store the SDK does,
and serves `/sdk/stream` and `/sdk/latest-all` to your services. A hundred instances make one
upstream connection, and they keep starting up with the last known flags if the flag service is
down. Analytics events are forwarded as they are.

## Analytics

SDKs batch events and send them every 5 seconds, in requests of at most 1000 events:

- **index**: a context the SDK hasn't reported recently. Feeds the context list.
- **summary**: evaluation counts per flag, variation and version. Cheap enough to always send.
  Feeds the flag list sparklines, the insights tab and the flag status.
- **feature**: one per evaluation, only while `trackEvents` is on. Experiments and rollout guards
  turn it on and off as they start and stop.
- **custom**: from `track()`. Metrics count these.

The server checks the shape of every event and drops ones it doesn't understand. Summaries for
unknown flags are ignored, and the number of distinct event keys and tracked contexts is capped,
so a client can't grow server memory without limit.

### Experiments and guards

A measurement records, per unit (the user key by default), the first variation it was exposed to,
and whether it later sent the metric event. Only exposures from the default rule count. Contexts
matched by a targeting rule weren't randomly assigned, and including them would bias the result.

For each variation, the conversion rate has a Beta(1, 1) posterior, approximated as normal. The
dashboard shows:

- **chance to beat control**: P(rate > control rate) under the two posteriors
- **lift** with a 95% credible interval
- **sample ratio mismatch**: a chi-square test of the observed split against the configured
  weights. A p-value under 0.001 means assignment or event delivery is broken, and the results
  shouldn't be trusted.

A guarded rollout rolls back when, with at least `minSample` units on each side,
P(treatment rate - control rate > maxRegression) > 0.95. Waiting for 95% credibility avoids
reverting on noise from a handful of errors.

## Approvals

Every action that changes what an environment serves goes through one function,
`requestOrRun`: targeting, flag variations, archiving, segment edits, scheduled changes, rollouts
and enabling triggers. When an affected environment requires approval, the action is stored
instead of run. It runs when someone other than the requester approves it, and it is validated
again at that point, so a request that no longer makes sense fails instead of applying.

Some actions skip approval on purpose:

- **firing an enabled trigger**, which exists to turn a flag off fast during an incident
- **automatic rollback** by a guard
- **starting or stopping an experiment**, which only toggles event tracking
- **stopping a rollout or cancelling a schedule**, which only prevents future changes

## Webhooks

Every audit entry is POSTed to each enabled webhook with `X-Switchyard-Signature`, the hex
HMAC-SHA256 of the raw body. Failed deliveries are retried after 1, 5 and 25 seconds.

The URL is fetched with a DNS lookup hook that refuses private, loopback, link-local, CGNAT,
multicast and IPv6 local addresses. The check runs on the address the socket actually connects
to, so DNS rebinding can't get around it. Redirects aren't followed.

## Frontends

The dashboard and the shop are React apps bundled by esbuild into `dist/`. File names contain a
content hash, so they're served with a one-year immutable cache; `index.html` is revalidated on
every load. Brotli and gzip versions are written at build time and picked by `Accept-Encoding`.
The dashboard is about 75 KB over the wire.

The React hooks use `useSyncExternalStore` on the browser client, so a component re-renders when
a value it reads changes and doesn't tear during concurrent rendering. The client caches the last
values for each context in localStorage, so a returning visitor's first render has values even
without a server bootstrap.

## What it doesn't do

- **Multiple instances.** State and the change bus live in one process. Running several would
  need a shared database and a pub/sub channel, and the analytics would need a real store.
- **Long-term analytics.** Evaluation counts are kept for an hour and experiment data lives in a
  snapshot file. A real deployment would write events to a column store.
- **SSO, SCIM, custom roles, data export, mobile SDKs.** These matter to companies more than to
  understanding how flags work.
