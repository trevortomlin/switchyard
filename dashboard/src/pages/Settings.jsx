import { useState } from "react";
import { Badge, Field, Modal, Panel, Toggle, timeAgo, useAction, useApp } from "../ui.jsx";

export function Settings() {
  const { isAdmin } = useApp();
  return (
    <>
      <div className="topbar">
        <div>
          <h1>Settings</h1>
          <p className="subtitle">Environments, people, webhooks and metrics.</p>
        </div>
      </div>
      <Environments />
      {isAdmin && <Members />}
      {isAdmin && <Webhooks />}
      <div className="grid-2">
        <Metrics />
        <Password />
      </div>
    </>
  );
}

function Environments() {
  const { state, isAdmin } = useApp();
  const [run, busy] = useAction();
  const [secret, setSecret] = useState(null);

  const reveal = async (env, action) => {
    if (action === "rotate" && !confirm(`Rotate the ${env.name} SDK key? Servers using the old key are disconnected.`)) return;
    const result = await run("POST", `/admin/environments/${env.key}/sdk-key/${action}`, {});
    if (result) setSecret({ env: env.name, key: result.sdkKey, rotated: action === "rotate" });
  };

  return (
    <Panel title="Environments">
      <table>
        <thead>
          <tr>
            <th>Environment</th>
            <th>Keys</th>
            <th>Secure mode</th>
            <th>Approvals</th>
            <th>Browser origins</th>
          </tr>
        </thead>
        <tbody>
          {state.environments.map((env) => (
            <tr key={env.key}>
              <td>
                <span className="dot" style={{ background: env.color }} /> <strong>{env.name}</strong>
              </td>
              <td className="small">
                <div>
                  Client-side ID <code>{env.clientSideId}</code>
                </div>
                <div className="row">
                  SDK key <code>…{env.sdkKeyHint}</code>
                  {isAdmin && (
                    <>
                      <button type="button" className="small" disabled={busy} onClick={() => reveal(env, "reveal")}>
                        Reveal
                      </button>
                      <button type="button" className="small danger" disabled={busy} onClick={() => reveal(env, "rotate")}>
                        Rotate
                      </button>
                    </>
                  )}
                </div>
              </td>
              <td>
                <Toggle on={env.secureMode} disabled={!isAdmin || busy} label="Secure mode" onChange={(secureMode) => run("PATCH", `/admin/environments/${env.key}`, { secureMode }, "Saved")} />
              </td>
              <td>
                <Toggle on={env.requireApproval} disabled={!isAdmin || busy} label="Require approval" onChange={(requireApproval) => run("PATCH", `/admin/environments/${env.key}`, { requireApproval }, "Saved")} />
              </td>
              <td>
                <OriginsEditor env={env} disabled={!isAdmin || busy} onSave={(allowedOrigins) => run("PATCH", `/admin/environments/${env.key}`, { allowedOrigins }, "Saved")} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted" style={{ marginTop: 8 }}>
        Secure mode requires browsers to present an HMAC of their context, signed by your server with the SDK key, so one visitor can't read another's flags. An empty origin list allows any site to use the client-side ID.
      </p>
      {secret && (
        <Modal title={`${secret.env} SDK key`} onClose={() => setSecret(null)}>
          {secret.rotated && <p>The old key no longer works. Update your servers.</p>}
          <div className="secret">{secret.key}</div>
          <p className="small muted">This was recorded in the audit log.</p>
        </Modal>
      )}
    </Panel>
  );
}

function OriginsEditor({ env, disabled, onSave }) {
  const [text, setText] = useState(env.allowedOrigins.join(", "));
  const changed = text !== env.allowedOrigins.join(", ");
  return (
    <div className="row">
      <input aria-label={`Allowed origins for ${env.name}`} placeholder="any" value={text} disabled={disabled} onChange={(e) => setText(e.target.value)} />
      {changed && (
        <button type="button" className="small" onClick={() => onSave(text.split(",").map((s) => s.trim()).filter(Boolean))}>
          Save
        </button>
      )}
    </div>
  );
}

function Members() {
  const { state } = useApp();
  const [run, busy] = useAction();
  const [form, setForm] = useState({ name: "", email: "", role: "writer" });
  const [created, setCreated] = useState(null);

  const create = async (e) => {
    e.preventDefault();
    const result = await run("POST", "/admin/members", form);
    if (result) {
      setCreated({ email: result.member.email, password: result.password });
      setForm({ name: "", email: "", role: "writer" });
    }
  };

  const reset = async (member) => {
    if (!confirm(`Reset ${member.name}'s password? They are logged out everywhere.`)) return;
    const result = await run("POST", `/admin/members/${member.id}/reset-password`, {});
    if (result) setCreated({ email: member.email, password: result.password });
  };

  return (
    <Panel title="Members">
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>Role</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {state.members.map((m) => (
            <tr key={m.id}>
              <td>
                {m.name} {m.id === state.me.id && <Badge>you</Badge>}
              </td>
              <td>{m.email}</td>
              <td>
                <select aria-label={`Role for ${m.name}`} value={m.role} disabled={busy} onChange={(e) => run("PATCH", `/admin/members/${m.id}`, { role: e.target.value }, "Role changed")}>
                  <option value="reader">reader</option>
                  <option value="writer">writer</option>
                  <option value="admin">admin</option>
                </select>
              </td>
              <td>
                <div className="row">
                  <button type="button" className="small" disabled={busy} onClick={() => reset(m)}>
                    Reset password
                  </button>
                  {m.id !== state.me.id && (
                    <button type="button" className="small danger" disabled={busy} onClick={() => confirm(`Remove ${m.name}?`) && run("DELETE", `/admin/members/${m.id}`, undefined, "Removed")}>
                      Remove
                    </button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="row" onSubmit={create} style={{ marginTop: 12 }}>
        <input placeholder="Name" aria-label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
        <input placeholder="Email" aria-label="Email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
        <select aria-label="Role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
          <option value="reader">reader</option>
          <option value="writer">writer</option>
          <option value="admin">admin</option>
        </select>
        <button type="submit" disabled={busy}>
          Add member
        </button>
      </form>
      {created && (
        <Modal title="Password" onClose={() => setCreated(null)}>
          <p>
            Give this password to <strong>{created.email}</strong>. It is shown once.
          </p>
          <div className="secret">{created.password}</div>
        </Modal>
      )}
    </Panel>
  );
}

function Webhooks() {
  const { state } = useApp();
  const [run, busy] = useAction();
  const [form, setForm] = useState({ url: "", secret: "" });

  const create = async (e) => {
    e.preventDefault();
    if (await run("POST", "/admin/webhooks", form, "Webhook added")) setForm({ url: "", secret: "" });
  };

  return (
    <Panel title="Webhooks">
      <p className="small muted">
        Every audit log entry is POSTed to each webhook, signed with <code>X-Switchyard-Signature</code> (hex HMAC-SHA256 of the body). Private network addresses are refused unless allowed by <code>WEBHOOK_ALLOWED_HOSTS</code>.
      </p>
      <table>
        <tbody>
          {state.webhooks.map((hook) => {
            const last = state.webhookDeliveries.find((d) => d.hookId === hook.id);
            return (
              <tr key={hook.id}>
                <td>
                  <Toggle on={hook.enabled} label={`Enable ${hook.name}`} disabled={busy} onChange={(enabled) => run("PATCH", `/admin/webhooks/${hook.id}`, { enabled })} />
                </td>
                <td>
                  <strong>{hook.name}</strong>
                  <div className="small mono muted">{hook.url}</div>
                </td>
                <td className="small">
                  {last ? (
                    <>
                      <Badge kind={last.status >= 200 && last.status < 300 ? "good" : "bad"}>{last.status ?? "failed"}</Badge> {timeAgo(last.at)} {last.error && <span className="error-text">{last.error}</span>}
                    </>
                  ) : (
                    <span className="muted">no deliveries</span>
                  )}
                </td>
                <td>
                  <button type="button" className="small danger" disabled={busy} onClick={() => run("DELETE", `/admin/webhooks/${hook.id}`, undefined, "Deleted")}>
                    Delete
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <form className="row" onSubmit={create} style={{ marginTop: 12 }}>
        <input style={{ flex: 2 }} type="url" placeholder="https://example.com/hooks/flags" aria-label="Webhook URL" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} required />
        <input style={{ flex: 1 }} placeholder="Shared secret (16+ chars)" aria-label="Webhook secret" value={form.secret} minLength={16} onChange={(e) => setForm({ ...form, secret: e.target.value })} required />
        <button type="submit" disabled={busy}>
          Add webhook
        </button>
      </form>
    </Panel>
  );
}

function Metrics() {
  const { state, insights, canWrite } = useApp();
  const [run, busy] = useAction();
  const [key, setKey] = useState("");

  const create = async (e) => {
    e.preventDefault();
    if (await run("POST", "/admin/metrics", { key }, "Metric added")) setKey("");
  };

  return (
    <Panel title="Metrics">
      <p className="small muted">A metric counts a custom event sent with track(). Counts are for the selected environment.</p>
      <table>
        <tbody>
          {state.metrics.map((m) => (
            <tr key={m.key}>
              <td>{m.name}</td>
              <td>
                <code>{m.key}</code>
              </td>
              <td className="small muted">{insights?.customEvents[m.key]?.count ?? 0} events</td>
            </tr>
          ))}
        </tbody>
      </table>
      {canWrite && (
        <form className="row" onSubmit={create} style={{ marginTop: 12 }}>
          <input placeholder="event key" aria-label="Metric event key" value={key} onChange={(e) => setKey(e.target.value)} required />
          <button type="submit" disabled={busy}>
            Add metric
          </button>
        </form>
      )}
    </Panel>
  );
}

function Password() {
  const [run, busy] = useAction();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");

  const submit = async (e) => {
    e.preventDefault();
    if (await run("POST", "/auth/password", { current, next }, "Password changed. Other sessions were logged out.")) {
      setCurrent("");
      setNext("");
    }
  };

  return (
    <Panel title="Your password">
      <form className="stack" onSubmit={submit}>
        <Field label="Current password">
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
        </Field>
        <Field label="New password (12+ characters)">
          <input type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} required />
        </Field>
        <button type="submit" disabled={busy} style={{ justifySelf: "start" }}>
          Change password
        </button>
      </form>
    </Panel>
  );
}
