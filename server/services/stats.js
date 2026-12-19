/** Standard normal CDF (Abramowitz and Stegun 7.1.26, error below 1.5e-7). */
export function normalCdf(x) {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-z * z);
  return 0.5 * (1 + (x >= 0 ? erf : -erf));
}

/** Posterior of a conversion rate under a uniform Beta(1, 1) prior, approximated as normal. */
function posterior({ exposed, converted }) {
  const mean = (converted + 1) / (exposed + 2);
  return { mean, variance: (mean * (1 - mean)) / (exposed + 3) };
}

/**
 * Compare each variation with `control`. For each non-control variation:
 *   lift                 relative difference in observed rate
 *   liftLow, liftHigh    95% credible interval of the relative difference
 *   chanceToBeatControl  posterior probability that its true rate is higher
 */
export function compareToControl(byVariation, control) {
  const base = byVariation?.[control];
  const out = {};
  for (const [variation, row] of Object.entries(byVariation ?? {})) {
    const result = { ...row, lift: null, liftLow: null, liftHigh: null, chanceToBeatControl: null };
    if (Number(variation) !== control && base?.exposed > 0 && row.exposed > 0) {
      const a = posterior(row);
      const b = posterior(base);
      const diff = a.mean - b.mean;
      const sd = Math.sqrt(a.variance + b.variance);
      result.chanceToBeatControl = normalCdf(diff / sd);
      if (base.rate > 0) result.lift = (row.rate - base.rate) / base.rate;
      result.liftLow = (diff - 1.96 * sd) / b.mean;
      result.liftHigh = (diff + 1.96 * sd) / b.mean;
    }
    out[variation] = result;
  }
  return out;
}

/** Posterior probability that `treatment`'s rate exceeds `control`'s by more than `margin`. */
export function chanceWorseBy(treatment, control, margin) {
  const a = posterior(treatment);
  const b = posterior(control);
  return normalCdf((a.mean - b.mean - margin) / Math.sqrt(a.variance + b.variance));
}

/**
 * Sample ratio mismatch: a chi-square test of the observed split against the configured
 * weights. A tiny p-value means assignment or tracking is broken and results can't be trusted.
 */
export function sampleRatioMismatch(observed, expectedWeights) {
  const variations = Object.keys(expectedWeights).filter((v) => expectedWeights[v] > 0);
  const total = variations.reduce((sum, v) => sum + (observed[v] ?? 0), 0);
  if (variations.length < 2 || total < 100) return { pValue: null, mismatch: false };
  const weightSum = variations.reduce((sum, v) => sum + expectedWeights[v], 0);
  let chiSquare = 0;
  for (const v of variations) {
    const expected = (total * expectedWeights[v]) / weightSum;
    chiSquare += ((observed[v] ?? 0) - expected) ** 2 / expected;
  }
  const pValue = gammaQ((variations.length - 1) / 2, chiSquare / 2);
  return { pValue, mismatch: pValue < 0.001 };
}

function logGamma(x) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let series = 1.000000000190015;
  for (const coefficient of c) series += coefficient / ++y;
  return -tmp + Math.log((2.5066282746310005 * series) / x);
}

/** Regularized upper incomplete gamma function Q(a, x), as in Numerical Recipes. */
export function gammaQ(a, x) {
  if (x <= 0) return 1;
  const front = Math.exp(-x + a * Math.log(x) - logGamma(a));
  if (x < a + 1) {
    let term = 1 / a;
    let sum = term;
    for (let n = 1; n < 500; n++) {
      term *= x / (a + n);
      sum += term;
      if (Math.abs(term) < Math.abs(sum) * 1e-14) break;
    }
    return 1 - sum * front;
  }
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 1e-14) break;
  }
  return front * h;
}
