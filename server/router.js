/**
 * `access` is one of:
 *   "public"  no credentials (SDK routes check their own keys)
 *   a role    "reader" | "writer" | "admin": needs a session with at least that role
 */
export function route(method, path, handler, access = "public") {
  const names = [];
  const pattern = path.replace(/:(\w+)/g, (_, name) => {
    names.push(name);
    return "([^/]+)";
  });
  return { method, regex: new RegExp(`^${pattern}$`), names, handler, access };
}

export function matchRoute(routes, method, pathname) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const match = r.regex.exec(pathname);
    if (match) {
      try {
        const params = Object.fromEntries(r.names.map((name, i) => [name, decodeURIComponent(match[i + 1])]));
        return { route: r, params };
      } catch {
        return null;
      }
    }
  }
  return null;
}
