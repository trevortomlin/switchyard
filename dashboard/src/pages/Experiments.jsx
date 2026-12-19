import { useState } from "react";
import { href } from "../api.js";
import { Badge, EnvTabs, Field, Modal, Panel, VariationName, pct, timeAgo, useAction, useApp } from "../ui.jsx";

export function Experiments() {
  const { state, insights, env, setEnv, canWrite } = useApp();
  const [creating, setCreating] = useState(false);
  const experiments = state.experiments.filter((e) => e.env === env);

  return (
    <>
      <div className="topbar">
        <div>
          <h1>Experiments</h1>
          <p className="subtitle">Compare variations of a flag on a metric. Only contexts in the default rule's random split count.</p>
        </div>
        <div className="row">
          <EnvTabs environments={state.environments} value={env} onChange={setEnv} />
          {canWrite && (
            <button type="button" className="primary" onClick={() => setCreating(true)}>
              New experiment
            </button>
          )}
        </div>
      </div>
      {experiments.length === 0 && (
        <Panel>
          <div className="empty">No experiments in this environment. Try one on pricing-banner with the purchase metric, then send traffic from the shop.</div>
        </Panel>
      )}
      {experiments.map((exp) => (
        <ExperimentCard key={exp.id} exp={exp} results={insights?.experiments[exp.id]} />
      ))}
      {creating && <CreateExperiment onClose={() => setCreating(false)} />}
    </>
  );
}

function ExperimentCard({ exp, results }) {
  const { state, canWrite } = useApp();
  const [run, busy] = useAction();
  const flag = state.flags[exp.flagKey];
  const rows = results ? Object.entries(results.variations).sort(([a], [b]) => a - b) : [];
  const best = rows.filter(([v]) => Number(v) !== exp.controlVariation).sort(([, a], [, b]) => (b.chanceToBeatControl ?? 0) - (a.chanceToBeatControl ?? 0))[0];

  return (
    <Panel
      title={
        <span className="row">
          {exp.name} <Badge kind={exp.status === "running" ? "accent" : ""}>{exp.status}</Badge>
        </span>
      }
      actions={
        exp.status === "running" &&
        canWrite && (
          <button type="button" className="small" disabled={busy} onClick={() => run("POST", `/admin/experiments/${exp.id}/stop`, {}, "Experiment stopped")}>
            Stop
          </button>
        )
      }
    >
      <p className="small muted">
        Flag <a href={href("flags", exp.flagKey)}>{exp.flagKey}</a> · metric <code>{exp.metricKey}</code> · started {timeAgo(exp.startedAt)} by {exp.startedBy.name}
      </p>
      {results?.srm.mismatch && (
        <div className="banner bad">
          Sample ratio mismatch (p = {results.srm.pValue.toExponential(1)}): the observed split doesn't match the configured weights. Assignment or tracking is likely broken, so don't trust these results.
        </div>
      )}
      {rows.length === 0 ? (
        <p className="muted">No exposures yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Variation</th>
              <th>Contexts</th>
              <th>Converted</th>
              <th>Rate</th>
              <th>Lift (95% interval)</th>
              <th>Chance to beat control</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([variation, row]) => {
              const isControl = Number(variation) === exp.controlVariation;
              return (
                <tr key={variation}>
                  <td>
                    <VariationName flag={flag} index={Number(variation)} /> {isControl && <Badge>control</Badge>}
                  </td>
                  <td>{row.exposed}</td>
                  <td>{row.converted}</td>
                  <td>{pct(row.rate)}</td>
                  <td>
                    {isControl ? (
                      <span className="muted">baseline</span>
                    ) : (
                      <>
                        {pct(row.lift)} <span className="small muted">({pct(row.liftLow, 0)} to {pct(row.liftHigh, 0)})</span>
                      </>
                    )}
                  </td>
                  <td>{isControl ? "" : <Badge kind={row.chanceToBeatControl > 0.95 ? "good" : row.chanceToBeatControl < 0.05 ? "bad" : ""}>{pct(row.chanceToBeatControl)}</Badge>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {best && best[1].chanceToBeatControl > 0.95 && !results?.srm.mismatch && (
        <p className="small" style={{ marginTop: 8 }}>
          <strong>{JSON.stringify(flag.variations[best[0]])}</strong> is very likely better than control on {exp.metricKey}.
        </p>
      )}
    </Panel>
  );
}

function CreateExperiment({ onClose }) {
  const { state, env } = useApp();
  const [run, busy] = useAction();
  const candidates = Object.values(state.flags).filter((f) => !f.archived && f.environments[env].fallthrough.rollout);
  const [flagKey, setFlagKey] = useState(candidates.find((f) => f.key === "pricing-banner")?.key ?? candidates[0]?.key ?? "");
  const [metricKey, setMetricKey] = useState(state.metrics[0]?.key ?? "");
  const [controlVariation, setControl] = useState(0);
  const flag = state.flags[flagKey];

  const submit = async (e) => {
    e.preventDefault();
    if (await run("POST", "/admin/experiments", { flagKey, env, metricKey, controlVariation: Number(controlVariation) }, "Experiment started")) onClose();
  };

  return (
    <Modal title="New experiment" onClose={onClose}>
      {candidates.length === 0 ? (
        <p>No flag in this environment has a percentage rollout in its default rule. Add one first.</p>
      ) : (
        <form className="stack" onSubmit={submit}>
          <Field label="Flag (default rule must be a percentage rollout)">
            <select value={flagKey} onChange={(e) => setFlagKey(e.target.value)}>
              {candidates.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.key}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Control variation">
            <select value={controlVariation} onChange={(e) => setControl(e.target.value)}>
              {flag?.variations.map((v, i) => (
                <option key={i} value={i}>
                  {JSON.stringify(v)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Metric">
            <select value={metricKey} onChange={(e) => setMetricKey(e.target.value)}>
              {state.metrics.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="row">
            <span className="spacer" />
            <button type="submit" className="primary" disabled={busy}>
              Start
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
