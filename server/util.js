import { randomUUID } from "node:crypto";

export class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

export function badRequest(message) {
  throw new HttpError(400, message);
}

export function notFound(message) {
  throw new HttpError(404, message);
}

export function shortId() {
  return randomUUID().slice(0, 8);
}

export function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export function pick(object, keys) {
  return Object.fromEntries(keys.filter((key) => key in (object ?? {})).map((key) => [key, object[key]]));
}

export const KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export function checkKey(key, what) {
  if (typeof key !== "string" || !KEY_PATTERN.test(key)) {
    badRequest(`${what} key must be 1-64 letters, numbers, dots, dashes or underscores`);
  }
}
