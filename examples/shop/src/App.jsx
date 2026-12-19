import { useEffect, useMemo, useState } from "react";
import {
  createFlagsProvider,
  useBoolVariation,
  useFlagsClient,
  useInitializationStatus,
  useStringVariation,
  useVariationDetail,
} from "../../../sdk/browser/react.js";

async function getJson(path, body) {
  const res = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

export function App() {
  const [users, setUsers] = useState([]);
  const [user, setUser] = useState("bob");
  const [env, setEnv] = useState("test");
  const [session, setSession] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    getJson("/api/users").then(setUsers, (err) => setError(err.message));
  }, []);

  useEffect(() => {
    setSession(null);
    getJson(`/api/session?env=${env}&user=${user}`).then(setSession, (err) => setError(err.message));
  }, [env, user]);

  // A new client per session: the backend's bootstrap makes the first render use real values.
  const Provider = useMemo(() => session && createFlagsProvider(session.clientSideId, session.context, { baseUrl: session.flagsUrl, hash: session.hash, bootstrap: session.bootstrap }), [session]);
  useEffect(() => () => Provider?.client.close(), [Provider]);

  return (
    <div className="page">
      <header className="top">
        <strong>Switchyard example shop</strong>
        <span className="spacer" />
        <label>
          Signed in as{" "}
          <select value={user} onChange={(e) => setUser(e.target.value)}>
            {users.map((u) => (
              <option key={u.key} value={u.key}>
                {u.name} ({u.org})
              </option>
            ))}
          </select>
        </label>
        <label>
          Environment{" "}
          <select value={env} onChange={(e) => setEnv(e.target.value)}>
            <option value="test">Test</option>
            <option value="production">Production</option>
          </select>
        </label>
      </header>
      {error && <div className="notice bad">{error}</div>}
      {Provider && (
        <Provider>
          <Shop session={session} />
        </Provider>
      )}
    </div>
  );
}

function Shop({ session }) {
  const { status, error } = useInitializationStatus();
  const maintenance = useBoolVariation("maintenance-banner", false);
  const color = useStringVariation("button-color", "royalblue");
  const banner = useStringVariation("pricing-banner", "none");
  const betaSearch = useBoolVariation("beta-search", false);
  const client = useFlagsClient();
  const [result, setResult] = useState(null);
  const [errorRate, setErrorRate] = useState(0);

  const buy = async () => {
    client.track("add-to-cart");
    setResult(await getJson("/api/checkout", { env: session.env, user: session.context.user.key, errorRate }).catch((err) => ({ ok: false, error: err.message })));
  };

  return (
    <main className="grid">
      <section className="card wide">
        {maintenance && <div className="notice warn">Scheduled maintenance tonight from 02:00 to 03:00 UTC.</div>}
        {banner !== "none" && <div className="notice promo">Today only: {banner}</div>}
        {status === "failed" && <div className="notice bad">Flags unavailable: {error?.message}. Showing defaults.</div>}
        <div className="product">
          <div className="product-image" aria-hidden="true" />
          <div>
            <h1>Trail runner</h1>
            <p className="muted">Lightweight shoe for long days on rough ground.</p>
            <p className="price">$129</p>
            <input className="search" placeholder={betaSearch ? "Search with natural language (beta)" : "Search"} aria-label="Search" />
            <Checkout color={color} onBuy={buy} result={result} />
            <label className="small muted">
              Simulated error rate for the new checkout{" "}
              <input type="number" min="0" max="1" step="0.05" value={errorRate} onChange={(e) => setErrorRate(Number(e.target.value))} />
            </label>
          </div>
        </div>
        <p className="small muted">
          API rate limit from a server-only flag: <strong>{session.apiRateLimit}</strong> requests per minute.
        </p>
      </section>
      <FlagTable />
      <Traffic env={session.env} />
      <Webhooks />
    </main>
  );
}

function Checkout({ color, onBuy, result }) {
  const newCheckout = useBoolVariation("new-checkout", false);
  const confetti = useBoolVariation("checkout-confetti", false);
  return (
    <div className="checkout">
      <button type="button" className="buy" style={{ background: color }} onClick={onBuy}>
        {newCheckout ? "Buy now with one click" : "Add to cart"}
      </button>
      {result && (
        <div className={`notice ${result.ok ? "good" : "bad"}`}>
          {result.ok ? `Order placed with the ${result.flow} checkout.` : result.error}
          {result.ok && confetti && <strong className="confetti"> Confetti!</strong>}
        </div>
      )}
    </div>
  );
}

const FLAGS = ["maintenance-banner", "button-color", "new-checkout", "checkout-confetti", "pricing-banner", "beta-search"];

function FlagTable() {
  return (
    <section className="card">
      <h2>What this browser was served</h2>
      <p className="small muted">Values stream in from the flag service. Change a flag in the dashboard and watch this update.</p>
      <table>
        <tbody>
          {FLAGS.map((key) => (
            <FlagRow key={key} flagKey={key} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

function FlagRow({ flagKey }) {
  const { value, reason } = useVariationDetail(flagKey, null);
  return (
    <tr>
      <td>
        <code>{flagKey}</code>
      </td>
      <td>
        <code>{JSON.stringify(value)}</code>
      </td>
      <td className="small muted">{reason.kind === "RULE_MATCH" ? `rule ${reason.ruleIndex + 1}` : reason.kind.toLowerCase().replace("_", " ")}</td>
    </tr>
  );
}

function Traffic({ env }) {
  const [visitors, setVisitors] = useState(1000);
  const [errorRate, setErrorRate] = useState(0);
  const [tally, setTally] = useState(null);
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setBusy(true);
    try {
      setTally(await getJson("/api/simulate", { env, visitors, errorRate }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h2>Synthetic traffic</h2>
      <p className="small muted">Evaluates flags for random visitors on the server and tracks purchases and errors, so experiments and guarded rollouts have data.</p>
      <div className="row">
        <label>
          Visitors <input type="number" min="1" max="5000" value={visitors} onChange={(e) => setVisitors(Number(e.target.value))} />
        </label>
        <label>
          New checkout error rate <input type="number" min="0" max="1" step="0.05" value={errorRate} onChange={(e) => setErrorRate(Number(e.target.value))} />
        </label>
        <button type="button" onClick={send} disabled={busy}>
          Send traffic
        </button>
      </div>
      {tally && (
        <p className="small">
          {tally.visitors} visitors, {tally.newCheckout} saw the new checkout, {tally.purchases} purchases, {tally.errors} errors.
        </p>
      )}
    </section>
  );
}

function Webhooks() {
  const [events, setEvents] = useState([]);
  useEffect(() => {
    const load = () => getJson("/api/webhooks").then(setEvents, () => {});
    load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, []);
  return (
    <section className="card">
      <h2>Webhooks received</h2>
      <p className="small muted">The shop's backend verifies each signature before accepting it.</p>
      {events.length === 0 && <p className="muted small">None yet. Change something in the dashboard.</p>}
      <ul className="events">
        {events.slice(0, 8).map((e) => (
          <li key={e.id}>
            <strong>{e.actor}</strong> {e.action} {e.kind} <code>{e.key}</code> {e.env && <span className="muted">in {e.env}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
