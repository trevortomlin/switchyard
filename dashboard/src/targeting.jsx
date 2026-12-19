import { VariationName, variationColor } from "./ui.jsx";

export const OPERATORS = [
  ["in", "is one of"],
  ["startsWith", "starts with"],
  ["endsWith", "ends with"],
  ["contains", "contains"],
  ["matches", "matches regex"],
  ["lessThan", "<"],
  ["lessThanOrEqual", "≤"],
  ["greaterThan", ">"],
  ["greaterThanOrEqual", "≥"],
  ["before", "before (date)"],
  ["after", "after (date)"],
  ["semVerEqual", "version ="],
  ["semVerLessThan", "version <"],
  ["semVerGreaterThan", "version >"],
  ["segmentMatch", "in segment"],
];
const NUMERIC = new Set(["lessThan", "lessThanOrEqual", "greaterThan", "greaterThanOrEqual"]);
const OP_LABEL = Object.fromEntries(OPERATORS);

export function parseValues(text, op) {
  const values = text.split(",").map((v) => v.trim()).filter(Boolean);
  return NUMERIC.has(op) ? values.map(Number) : values;
}

export function describeClause(clause) {
  if (clause.op === "segmentMatch") return `${clause.negate ? "not in" : "in"} segment ${clause.values.join(" or ")}`;
  const kind = clause.contextKind && clause.contextKind !== "user" ? `${clause.contextKind}.` : "";
  return `${kind}${clause.attribute} ${clause.negate ? "not " : ""}${OP_LABEL[clause.op] ?? clause.op} ${clause.values.join(", ")}`;
}

export function ClauseEditor({ clause, onChange, onRemove, segments, disabled }) {
  const set = (patch) => onChange({ ...clause, ...patch });
  const isSegment = clause.op === "segmentMatch";
  return (
    <div className="clause">
      <input aria-label="Context kind" value={clause.contextKind ?? "user"} disabled={disabled || isSegment} onChange={(e) => set({ contextKind: e.target.value })} />
      <input aria-label="Attribute" value={isSegment ? "" : clause.attribute} placeholder={isSegment ? "" : "attribute"} disabled={disabled || isSegment} onChange={(e) => set({ attribute: e.target.value })} />
      <select
        aria-label="Operator"
        value={clause.op}
        disabled={disabled}
        onChange={(e) => {
          const op = e.target.value;
          set(op === "segmentMatch" ? { op, attribute: "segmentMatch", contextKind: undefined, values: [] } : { op, attribute: clause.attribute === "segmentMatch" ? "key" : clause.attribute, values: parseValues(clause.values.join(","), op) });
        }}
      >
        {OPERATORS.map(([op, label]) => (
          <option key={op} value={op}>
            {label}
          </option>
        ))}
      </select>
      {isSegment ? (
        <select aria-label="Segment" value={clause.values[0] ?? ""} disabled={disabled} onChange={(e) => set({ values: [e.target.value] })}>
          <option value="" disabled>
            Pick a segment
          </option>
          {segments.map((s) => (
            <option key={s.key} value={s.key}>
              {s.name}
            </option>
          ))}
        </select>
      ) : (
        <ValuesInput values={clause.values} op={clause.op} disabled={disabled} onChange={(values) => set({ values })} />
      )}
      <label className="check small">
        <input type="checkbox" checked={Boolean(clause.negate)} disabled={disabled} onChange={(e) => set({ negate: e.target.checked })} /> not
      </label>
      <button type="button" className="small danger" disabled={disabled} onClick={onRemove} aria-label="Remove condition">
        ×
      </button>
    </div>
  );
}

function ValuesInput({ values, op, onChange, disabled }) {
  return <input aria-label="Values" placeholder="comma separated" defaultValue={values.join(", ")} key={`${op}:${values.join(",")}`} disabled={disabled} onBlur={(e) => onChange(parseValues(e.target.value, op))} />;
}

/** Pick a single variation or a percentage rollout. */
export function ServeEditor({ flag, serve, onChange, disabled }) {
  const isRollout = serve.rollout !== undefined;
  const mode = isRollout ? "rollout" : String(serve.variation);

  const setMode = (value) => {
    if (value !== "rollout") return onChange({ variation: Number(value) });
    const even = Math.floor(100 / flag.variations.length);
    const variations = flag.variations.map((_, i) => ({ variation: i, weight: i === 0 ? 100 - even * (flag.variations.length - 1) : even }));
    onChange({ rollout: { contextKind: "user", bucketBy: "key", variations } });
  };

  const setWeight = (variation, weight) => {
    const variations = flag.variations.map((_, i) => ({ variation: i, weight: i === variation ? weight : (serve.rollout.variations.find((v) => v.variation === i)?.weight ?? 0) }));
    onChange({ rollout: { ...serve.rollout, variations } });
  };

  const total = isRollout ? serve.rollout.variations.reduce((sum, v) => sum + v.weight, 0) : 100;

  return (
    <div className="serve">
      <span className="muted">serve</span>
      <select aria-label="Serve" value={mode} disabled={disabled} onChange={(e) => setMode(e.target.value)}>
        {flag.variations.map((v, i) => (
          <option key={i} value={i}>
            {JSON.stringify(v)}
          </option>
        ))}
        <option value="rollout">a percentage rollout</option>
      </select>
      {isRollout && (
        <>
          <div className="weights">
            {flag.variations.map((v, i) => (
              <label key={i}>
                <span className="dot" style={{ background: variationColor(i) }} />
                <input type="number" min="0" max="100" step="0.1" aria-label={`Weight for ${JSON.stringify(v)}`} value={serve.rollout.variations.find((x) => x.variation === i)?.weight ?? 0} disabled={disabled} onChange={(e) => setWeight(i, Number(e.target.value))} />%
              </label>
            ))}
          </div>
          <label className="small muted">
            by{" "}
            <input style={{ width: 110 }} aria-label="Context kind to bucket by" value={serve.rollout.contextKind ?? "user"} disabled={disabled} onChange={(e) => onChange({ rollout: { ...serve.rollout, contextKind: e.target.value } })} />.
            <input style={{ width: 90 }} aria-label="Attribute to bucket by" value={serve.rollout.bucketBy ?? "key"} disabled={disabled} onChange={(e) => onChange({ rollout: { ...serve.rollout, bucketBy: e.target.value } })} />
          </label>
          {Math.abs(total - 100) > 0.001 && <span className="error-text small">adds up to {total}%</span>}
        </>
      )}
    </div>
  );
}

export function describeServe(flag, serve) {
  if (serve.rollout === undefined) return <VariationName flag={flag} index={serve.variation} />;
  return (
    <span>
      {serve.rollout.variations
        .filter((v) => v.weight > 0)
        .map((v) => `${v.weight}% ${JSON.stringify(flag.variations[v.variation])}`)
        .join(" / ")}
    </span>
  );
}
