import { useState } from "react";
import { Badge, Field, Modal, Panel, pct, timeAgo, useAction, useApp } from "../ui.jsx";

export function Automation({ flag }) {
  return (
    <>
      <Rollouts flag={flag} />
      <div className="grid-2">
        <Scheduled flag={flag} />
        <Triggers flag={flag} />
      </div>
    </>
  );
}

const ROLLOUT_KIND = { running: "accent", completed: "good", rolled_back: "bad", stopped: "", failed: "bad" };

function Rollouts({ flag }) {
  const { state, insights, env, canWrite } = useApp();
  const [run, busy] = useAction();
  const [open, setOpen] = useState(false);
  const rollouts = state.rollouts.filter((r) => r.flagKey === flag.key && r.env === env);

  return (
    <Panel
      title="Progressive rollouts"
      actions={
        canWrite && (
          <button type="button" className="small" onClick={() => setOpen(true)} disabled={flag.archived}>
            Start rollout
          </button>
        )
      }
    >
      <p className="small muted">Raise the default rule's percentage in steps. With a guard metric, the rollout reverts when the new variation is credibly worse.</p>
      {rollouts.length === 0 && <p className="muted">No rollouts in this environment.</p>}
      {rollouts.map((r) => {
        const step = r.steps[r.stepIndex];
        const stats = insights?.rollouts[r.id];
        return (
          <div key={r.id} className="rule">
            <div className="rule-head">
              <Badge kind={ROLLOUT_KIND[r.status]}>{r.status.replace("_", " ")}</Badge>
              <span>
                {JSON.stringify(flag.variations[r.treatmentVariation])} replacing {JSON.stringify(flag.variations[r.controlVariation])}
              </span>
              <span className="spacer" />
              {r.status === "running" && canWrite && (
                <button type="button" className="small" disabled={busy} onClick={() => run("POST", `/admin/rollouts/${r.id}/stop`, {}, "Rollout stopped")}>
                  Stop here
                </button>
              )}
            </div>
            <div className="row small">
              {r.steps.map((s, i) => (
                <span key={i} className={`badge ${i === r.stepIndex && r.status === "running" ? "accent" : i < r.stepIndex || r.status === "completed" ? "good" : ""}`}>
                  {s.weight}% · {s.durationSec}s
                </span>
              ))}
            </div>
            {r.status === "running" && (
              <span className="small muted">
                Step {r.stepIndex + 1} of {r.steps.length} at {step.weight}%, started {timeAgo(r.stepStartedAt)}
              </span>
            )}
            {r.guard && (
              <span className="small">
                Guard: <code>{r.guard.metricKey}</code> may not get worse by more than {pct(r.guard.maxRegression)} (min {r.guard.minSample} per variation).{" "}
                {stats && (
                  <span className="muted">
                    New {pct(stats[r.treatmentVariation]?.rate)} of {stats[r.treatmentVariation]?.exposed ?? 0}, old {pct(stats[r.controlVariation]?.rate)} of {stats[r.controlVariation]?.exposed ?? 0}.
                  </span>
                )}
              </span>
            )}
            {r.reason && <span className="small">{r.reason}</span>}
            {r.error && <span className="small error-text">{r.error}</span>}
          </div>
        );
      })}
      {open && <StartRollout flag={flag} onClose={() => setOpen(false)} />}
    </Panel>
  );
}

function StartRollout({ flag, onClose }) {
  const { state, env } = useApp();
  const [run, busy] = useAction();
  const isBoolean = typeof flag.variations[0] === "boolean";
  const [form, setForm] = useState({
    treatmentVariation: isBoolean ? flag.variations.indexOf(true) : 1,
    controlVariation: isBoolean ? flag.variations.indexOf(false) : 0,
    steps: "10:30, 25:30, 50:30, 100:30",
    guard: true,
    metricKey: state.metrics.find((m) => m.key === "checkout-error")?.key ?? state.metrics[0]?.key ?? "",
    maxRegression: 5,
    minSample: 50,
  });
  const set = (field, value) => setForm({ ...form, [field]: value });

  const submit = async (e) => {
    e.preventDefault();
    const steps = form.steps.split(",").map((s) => {
      const [weight, durationSec] = s.split(":").map((x) => Number(x.trim()));
      return { weight, durationSec };
    });
    const body = {
      flagKey: flag.key,
      env,
      treatmentVariation: Number(form.treatmentVariation),
      controlVariation: Number(form.controlVariation),
      steps,
      guard: form.guard ? { metricKey: form.metricKey, maxRegression: form.maxRegression / 100, minSample: Number(form.minSample) } : undefined,
    };
    if (await run("POST", "/admin/rollouts", body, "Rollout started")) onClose();
  };

  const variationOptions = flag.variations.map((v, i) => (
    <option key={i} value={i}>
      {JSON.stringify(v)}
    </option>
  ));

  return (
    <Modal title="Start a progressive rollout" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="grid-2">
          <Field label="Roll out">
            <select value={form.treatmentVariation} onChange={(e) => set("treatmentVariation", e.target.value)}>
              {variationOptions}
            </select>
          </Field>
          <Field label="Replacing">
            <select value={form.controlVariation} onChange={(e) => set("controlVariation", e.target.value)}>
              {variationOptions}
            </select>
          </Field>
        </div>
        <Field label="Steps as percent:seconds">
          <input value={form.steps} onChange={(e) => set("steps", e.target.value)} />
        </Field>
        <label className="check">
          <input type="checkbox" checked={form.guard} onChange={(e) => set("guard", e.target.checked)} /> Guard with a metric (roll back on regression)
        </label>
        {form.guard && (
          <div className="grid-2">
            <Field label="Metric (an error event, lower is better)">
              <select value={form.metricKey} onChange={(e) => set("metricKey", e.target.value)}>
                {state.metrics.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Allowed regression (percentage points)">
              <input type="number" min="0" max="99" step="0.5" value={form.maxRegression} onChange={(e) => set("maxRegression", Number(e.target.value))} />
            </Field>
            <Field label="Minimum contexts per variation">
              <input type="number" min="1" value={form.minSample} onChange={(e) => set("minSample", e.target.value)} />
            </Field>
          </div>
        )}
        <p className="small muted">The flag must be on. The rollout replaces the default rule in this environment.</p>
        <div className="row">
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy}>
            Start
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Scheduled({ flag }) {
  const { state, env, canWrite } = useApp();
  const [run, busy] = useAction();
  const [when, setWhen] = useState("");
  const [on, setOn] = useState("true");
  const items = state.scheduled.filter((s) => s.flagKey === flag.key && s.env === env);

  const schedule = async (e) => {
    e.preventDefault();
    const at = new Date(when).getTime();
    if (await run("POST", "/admin/scheduled", { flagKey: flag.key, env, at, patch: { on: on === "true" } }, "Scheduled")) setWhen("");
  };

  return (
    <Panel title="Scheduled changes">
      {canWrite && !flag.archived && (
        <form className="row" onSubmit={schedule} style={{ marginBottom: 12 }}>
          <select aria-label="Action" value={on} onChange={(e) => setOn(e.target.value)}>
            <option value="true">Turn on</option>
            <option value="false">Turn off</option>
          </select>
          <input type="datetime-local" aria-label="When" value={when} onChange={(e) => setWhen(e.target.value)} required />
          <button type="submit" disabled={busy}>
            Schedule
          </button>
        </form>
      )}
      {items.length === 0 && <p className="muted small">Nothing scheduled.</p>}
      <table>
        <tbody>
          {items.map((s) => (
            <tr key={s.id}>
              <td className="small">{new Date(s.at).toLocaleString()}</td>
              <td>{"on" in s.patch ? (s.patch.on ? "turn on" : "turn off") : "change targeting"}</td>
              <td>
                <Badge kind={s.status === "done" ? "good" : s.status === "failed" ? "bad" : ""}>{s.status}</Badge>
              </td>
              <td>
                {s.status === "pending" && canWrite && (
                  <button type="button" className="small" disabled={busy} onClick={() => run("DELETE", `/admin/scheduled/${s.id}`, undefined, "Cancelled")}>
                    Cancel
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

function Triggers({ flag }) {
  const { state, env, canWrite } = useApp();
  const [run, busy] = useAction();
  const [action, setAction] = useState("off");
  const [revealed, setRevealed] = useState(null);
  const triggers = state.triggers.filter((t) => t.flagKey === flag.key && t.env === env);

  const create = async () => {
    const result = await run("POST", "/admin/triggers", { flagKey: flag.key, env, action });
    if (result) setRevealed(result.token);
  };

  return (
    <Panel title="Triggers">
      <p className="small muted">A secret URL that turns the flag on or off, for monitoring alerts. New triggers start disabled.</p>
      {canWrite && (
        <div className="row" style={{ marginBottom: 12 }}>
          <select aria-label="Trigger action" value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="off">Turn off</option>
            <option value="on">Turn on</option>
          </select>
          <button type="button" disabled={busy} onClick={create}>
            Create trigger
          </button>
        </div>
      )}
      {triggers.length === 0 && <p className="muted small">No triggers.</p>}
      <table>
        <tbody>
          {triggers.map((t) => (
            <tr key={t.id}>
              <td>
                {t.name} <span className="muted small mono">…{t.tokenHint}</span>
              </td>
              <td className="small muted">
                fired {t.count}× {t.lastFiredAt && `· ${timeAgo(t.lastFiredAt)}`}
              </td>
              <td>
                {canWrite && (
                  <div className="row">
                    <button type="button" className="small" disabled={busy} onClick={() => run("POST", `/admin/triggers/${t.id}/${t.enabled ? "disable" : "enable"}`, {}, t.enabled ? "Disabled" : "Enabled")}>
                      {t.enabled ? "Disable" : "Enable"}
                    </button>
                    <button type="button" className="small danger" disabled={busy} onClick={() => run("DELETE", `/admin/triggers/${t.id}`, undefined, "Deleted")}>
                      Delete
                    </button>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {revealed && (
        <Modal title="Trigger created" onClose={() => setRevealed(null)}>
          <p>Copy this URL now. Only a hash is stored, so it can't be shown again.</p>
          <div className="secret">
            POST {location.origin}/triggers/{revealed}
          </div>
          <p className="small muted">Enable the trigger before using it.</p>
        </Modal>
      )}
    </Panel>
  );
}
