# Security

Switchyard is a portfolio project, not a supported product. If you find a vulnerability, please
open a private security advisory on GitHub rather than a public issue.

## What is protected, and how

### Dashboard and admin API

- Passwords are hashed with scrypt (N=2^15, r=8, p=1) and a random salt. Logins take the same time
  whether or not the email exists.
- Logins are limited to 20 per minute per IP and 5 per minute per account.
- Sessions are 256-bit random IDs in an `HttpOnly`, `SameSite=Strict` cookie (`Secure` under TLS),
  valid for 12 hours. Only their SHA-256 is kept, in memory. Logging in replaces the old session.
  Changing or resetting a password ends the member's other sessions.
- Requests that change state must carry an `Origin` header matching the server and a JSON content
  type. Together with the SameSite cookie, this blocks cross-site request forgery.
- Roles: readers can look, writers can change flags and segments, admins manage environments,
  keys, members and webhooks. There is always at least one admin.
- The dashboard state never includes password hashes, key material, webhook secrets or trigger
  token hashes.

### SDK keys and other secrets

- SDK keys and webhook secrets are encrypted at rest with AES-256-GCM. The key comes from
  `SWITCHYARD_SECRET_KEY`, or from `data/master.key`, created with mode 0600 on first run.
- SDK keys are looked up by SHA-256 hash. Revealing one in the dashboard is admin only and
  audited. Rotating one disconnects every stream using the old key.
- Trigger URLs contain a random token that is shown once; only its hash is stored. New triggers
  start disabled.
- `db.json`, `insights.json` and `master.key` are written with mode 0600.

### Browser endpoints

- Browsers only receive values of flags marked client-side, for the context they present. Rules,
  segments and server-side flags never leave the server.
- Secure mode requires an HMAC of the context, signed by your backend with the SDK key. Production
  has it on in the seed data.
- Each environment can restrict which origins may use its client-side ID.
- Contexts are limited in size: 10 kinds, 50 attributes each, 1 KB per string, 8 KB encoded.

### Input limits

- Request bodies: 64 KB for the admin API, 512 KB and 1000 events per analytics batch.
- Flag and segment configs are validated before saving: variation indexes, rollout weights,
  operators, prerequisite cycles, and limits on rules, clauses and targets.
- Regex clauses are refused if they could backtrack catastrophically, and never run on inputs over
  256 characters. See [architecture.md](docs/architecture.md#regex-safety).
- Keys are restricted to letters, numbers, dots, dashes and underscores, and lookups use own
  properties only, so `__proto__` and friends are never treated as flags or segments.
- Analytics memory is capped: unknown flags are ignored, and distinct event keys, tracked
  contexts and experiment units are limited.
- Streams are rate limited per IP and capped in total. Slow readers are dropped once 1 MB is
  buffered for them.
- Request headers must arrive within 10 seconds, and the whole request within 30.

### Webhooks

- Outgoing requests refuse private, loopback, link-local, CGNAT, multicast and IPv6 local
  addresses. The check runs in the socket's DNS lookup, on the address actually connected to.
  `WEBHOOK_ALLOWED_HOSTS` allows specific `host:port` pairs, which demo mode uses for the shop.
- Redirects aren't followed, and requests time out after 5 seconds.
- Each delivery is signed with HMAC-SHA256 over the raw body.

### Headers

Every response has a strict Content Security Policy (`default-src 'self'`, no inline script),
`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and
`Cross-Origin-Opener-Policy: same-origin`. HSTS is added when serving TLS.

## Known limits

- **Demo mode is public.** `npm start` uses documented passwords and keys. The server warns when
  it serves demo data without demo mode. Run `npm run reset` before exposing it anywhere.
- **One process.** Sessions and rate limit counters live in memory and reset on restart.
- **Context in the URL.** Browser streams carry the context in the query string, as EventSource
  requires. It can end up in proxy logs. Keep personal data out of client-side contexts, or turn
  on secure mode and send only keys.
- **No host allowlist.** Behind a reverse proxy, set the proxy to forward only your domain.
- **The master key sits next to the data** unless you set `SWITCHYARD_SECRET_KEY`. Anyone who can
  read both can decrypt the SDK keys.
