const MAX_PATTERN_LENGTH = 200;
const MAX_REPEATS = 3;
export const MAX_REGEX_INPUT = 256;

const regexCache = new Map();

/**
 * Returns why `pattern` is not allowed in a `matches` clause, or null if it is.
 *
 * Contexts are untrusted input, so patterns are limited to shapes whose worst case is
 * bounded: no backreferences or lookarounds, no repetition of a group that itself contains
 * a repetition or an alternation, and at most three repetition operators. Combined with
 * MAX_REGEX_INPUT, this keeps every match fast.
 */
export function regexProblem(pattern) {
  if (typeof pattern !== "string") return "pattern must be a string";
  if (pattern.length > MAX_PATTERN_LENGTH) return `pattern is longer than ${MAX_PATTERN_LENGTH} characters`;
  try {
    new RegExp(pattern);
  } catch {
    return "invalid regular expression";
  }

  const groups = [{ repeats: false, alternation: false }];
  let repeats = 0;
  let lastAtom = null;

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];

    if (ch === "\\") {
      if (/[1-9k]/.test(pattern[i + 1])) return "backreferences are not allowed";
      i++;
      lastAtom = { group: false };
      continue;
    }

    if (ch === "[") {
      i++;
      if (pattern[i] === "^") i++;
      if (pattern[i] === "]") i++;
      while (i < pattern.length && pattern[i] !== "]") {
        if (pattern[i] === "\\") i++;
        i++;
      }
      lastAtom = { group: false };
      continue;
    }

    if (ch === "(") {
      if (/^\(\?(=|!|<=|<!)/.test(pattern.slice(i))) return "lookarounds are not allowed";
      groups.push({ repeats: false, alternation: false });
      if (pattern[i + 1] === "?") i = pattern[i + 2] === "<" ? pattern.indexOf(">", i) : i + 2;
      lastAtom = null;
      continue;
    }

    if (ch === ")") {
      const group = groups.pop();
      const parent = groups.at(-1);
      parent.repeats ||= group.repeats;
      parent.alternation ||= group.alternation;
      lastAtom = { group: true, ...group };
      continue;
    }

    if (ch === "|") {
      groups.at(-1).alternation = true;
      lastAtom = null;
      continue;
    }

    const quantifier = quantifierAt(pattern, i);
    if (quantifier) {
      if (quantifier.repeat) {
        if (++repeats > MAX_REPEATS) return `at most ${MAX_REPEATS} repetitions (*, +, {n,m}) are allowed`;
        if (lastAtom?.group && (lastAtom.repeats || lastAtom.alternation)) {
          return "a repeated group can't contain another repetition or |";
        }
        groups.at(-1).repeats = true;
      }
      i += quantifier.length - 1;
      if (pattern[i + 1] === "?") i++;
      lastAtom = null;
      continue;
    }

    lastAtom = { group: false };
  }
  return null;
}

function quantifierAt(pattern, i) {
  const ch = pattern[i];
  if (ch === "*" || ch === "+") return { length: 1, repeat: true };
  if (ch === "?") return { length: 1, repeat: false };
  if (ch === "{") {
    const match = /^\{(\d+)(,\d*)?\}/.exec(pattern.slice(i));
    if (match) return { length: match[0].length, repeat: Boolean(match[2]) || Number(match[1]) > 1 };
  }
  return null;
}

/** The compiled pattern, or null for a pattern that is invalid or not allowed. */
export function compileRegex(pattern) {
  if (!regexCache.has(pattern)) {
    if (regexCache.size > 1000) regexCache.clear();
    regexCache.set(pattern, regexProblem(pattern) ? null : new RegExp(pattern));
  }
  return regexCache.get(pattern);
}

function toNumber(value) {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return NaN;
}

function toTime(value) {
  if (typeof value === "number") return value;
  if (typeof value === "string") return Date.parse(value);
  return NaN;
}

/** "2.4.1" -> [2, 4, 1, null], "2.0.0-beta" -> [2, 0, 0, "beta"], "2" -> [2, 0, 0, null]. */
export function parseSemver(value) {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/.exec(String(value));
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0), match[4] ?? null];
}

function compareSemver(a, b) {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  if (x[3] === y[3]) return 0;
  if (x[3] === null) return 1;
  if (y[3] === null) return -1;
  return x[3] < y[3] ? -1 : 1;
}

const strings = (test) => (a, b) => typeof a === "string" && typeof b === "string" && test(a, b);

const numbers = (test) => (a, b) => {
  const x = toNumber(a);
  const y = toNumber(b);
  return !Number.isNaN(x) && !Number.isNaN(y) && test(x, y);
};

const times = (test) => (a, b) => {
  const x = toTime(a);
  const y = toTime(b);
  return !Number.isNaN(x) && !Number.isNaN(y) && test(x, y);
};

const versions = (test) => (a, b) => {
  const order = compareSemver(a, b);
  return order !== null && test(order);
};

/** Clause operators: `(contextValue, clauseValue) -> boolean`. Mismatched types never match. */
export const OPERATORS = {
  in: (a, b) => a === b,
  startsWith: strings((a, b) => a.startsWith(b)),
  endsWith: strings((a, b) => a.endsWith(b)),
  contains: strings((a, b) => a.includes(b)),
  matches: strings((a, b) => a.length <= MAX_REGEX_INPUT && (compileRegex(b)?.test(a) ?? false)),
  lessThan: numbers((a, b) => a < b),
  lessThanOrEqual: numbers((a, b) => a <= b),
  greaterThan: numbers((a, b) => a > b),
  greaterThanOrEqual: numbers((a, b) => a >= b),
  before: times((a, b) => a < b),
  after: times((a, b) => a > b),
  semVerEqual: versions((order) => order === 0),
  semVerLessThan: versions((order) => order < 0),
  semVerGreaterThan: versions((order) => order > 0),
};
