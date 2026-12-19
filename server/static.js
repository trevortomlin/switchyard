import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

const HASHED = /-[A-Z0-9]{8}\.(js|css)$/;

/**
 * Serve a file from `rootDir`. Paths without an extension get index.html, so client-side
 * routes work. Hashed build assets are cached forever; HTML is revalidated every time.
 * A precompressed .br or .gz sibling is sent when the client accepts it.
 */
export async function serveStatic(req, res, rootDir, pathname) {
  let relative = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, "");
  if (relative === "" || !extname(relative)) relative = "index.html";
  const file = join(rootDir, relative);
  if (!file.startsWith(rootDir + sep) && file !== rootDir) return false;

  const type = TYPES[extname(file)];
  if (!type || !(await isFile(file))) return false;

  const accepts = req.headers["accept-encoding"] ?? "";
  let body;
  let encoding;
  for (const [name, suffix] of [["br", ".br"], ["gzip", ".gz"]]) {
    if (accepts.includes(name) && (await isFile(file + suffix))) {
      body = await readFile(file + suffix);
      encoding = name;
      break;
    }
  }
  body ??= await readFile(file);

  res.writeHead(200, {
    "Content-Type": type,
    "Content-Length": body.length,
    "Cache-Control": HASHED.test(file) ? "public, max-age=31536000, immutable" : "no-cache",
    Vary: "Accept-Encoding",
    ...(encoding && { "Content-Encoding": encoding }),
  });
  res.end(req.method === "HEAD" ? undefined : body);
  return true;
}

async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}
