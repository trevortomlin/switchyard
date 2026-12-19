import { createContext, useCallback, useContext, useState } from "react";
import { api } from "./api.js";

const PALETTE = ["#4263eb", "#2f9e44", "#e67700", "#ae3ec9", "#1098ad", "#f03e3e", "#74b816", "#d6336c"];
export const variationColor = (i) => PALETTE[i % PALETTE.length];

export const AppContext = createContext(null);
export const useApp = () => useContext(AppContext);

/**
 * Wraps an API call for a button or form: tracks `busy`, shows errors as toasts, and reports
 * changes that were stored for approval instead of applied.
 */
export function useAction() {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async (method, path, body, success) => {
      setBusy(true);
      try {
        const result = await api(method, path, body);
        if (result.status === 202) toast("Sent for approval. It applies once another member approves it.");
        else if (success) toast(success);
        return result.data;
      } catch (err) {
        toast(err.message, "error");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return [run, busy];
}

export function Toasts({ toasts }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function Toggle({ on, onChange, disabled, label }) {
  return <button type="button" className={`toggle ${on ? "on" : ""}`} role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} />;
}

export function Badge({ kind = "", children }) {
  return <span className={`badge ${kind}`}>{children}</span>;
}

export function Panel({ title, actions, children }) {
  return (
    <section className="panel">
      {(title || actions) && (
        <div className="panel-head">
          {title && <h2>{title}</h2>}
          {actions && <div className="row">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Modal({ title, onClose, children }) {
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="panel-head">
          <h2>{title}</h2>
          <button type="button" className="link" onClick={onClose} aria-label="Close">
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, children }) {
  return (
    <label className="field">
      {label}
      {children}
    </label>
  );
}

export function EnvTabs({ environments, value, onChange }) {
  return (
    <div className="env-tabs" role="tablist">
      {environments.map((env) => (
        <button key={env.key} type="button" role="tab" aria-selected={env.key === value} className={`env-tab ${env.key === value ? "active" : ""}`} onClick={() => onChange(env.key)}>
          <span className="dot" style={{ background: env.color }} />
          {env.name}
        </button>
      ))}
    </div>
  );
}

export function VariationName({ flag, index }) {
  if (index === null || index === undefined) return <span className="muted">fallback</span>;
  return (
    <span className="row" style={{ gap: 6, display: "inline-flex" }}>
      <span className="dot" style={{ background: variationColor(index) }} />
      <code>{JSON.stringify(flag.variations[index])}</code>
    </span>
  );
}

export function SplitBar({ parts }) {
  const total = parts.reduce((sum, p) => sum + p.value, 0) || 1;
  return (
    <div className="bar" aria-hidden="true">
      {parts.map((p, i) => (
        <span key={i} style={{ width: `${(p.value / total) * 100}%`, background: p.color }} />
      ))}
    </div>
  );
}

export function Sparkline({ values }) {
  const max = Math.max(1, ...values);
  return (
    <div className="spark" aria-hidden="true">
      {values.map((v, i) => (
        <span key={i} style={{ height: `${(v / max) * 100}%` }} />
      ))}
    </div>
  );
}

export function timeAgo(ms) {
  if (!ms) return "never";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return `${Math.max(s, 0)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return new Date(ms).toLocaleDateString();
}

export const STATUS_KIND = { new: "accent", active: "good", launched: "warn", inactive: "", archived: "" };

export function pct(x, digits = 1) {
  return x === null || x === undefined ? "n/a" : `${(x * 100).toFixed(digits)}%`;
}
