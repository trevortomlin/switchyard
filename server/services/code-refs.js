import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative } from "node:path";

const EXTENSIONS = new Set([".js", ".jsx", ".ts", ".tsx", ".html"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "data", "dist"]);
const CACHE_MS = 30_000;

let cache = null;

/** `{ [flagKey]: [{ file, line, text }] }`: quoted occurrences of each key under `dirs`. */
export async function findCodeReferences(rootDir, dirs, flagKeys) {
  const cacheKey = flagKeys.join(",");
  if (cache?.key === cacheKey && Date.now() - cache.at < CACHE_MS) return cache.refs;

  const refs = Object.fromEntries(flagKeys.map((key) => [key, []]));
  const quoted = new Map(flagKeys.map((key) => [key, [`"${key}"`, `'${key}'`, `\`${key}\``]]));
  for (const dir of dirs) {
    for await (const file of walk(join(rootDir, dir))) {
      const lines = (await readFile(file, "utf8")).split("\n");
      lines.forEach((text, i) => {
        for (const [key, forms] of quoted) {
          if (forms.some((form) => text.includes(form))) {
            refs[key].push({ file: relative(rootDir, file), line: i + 1, text: text.trim().slice(0, 120) });
          }
        }
      });
    }
  }
  cache = { key: cacheKey, at: Date.now(), refs };
  return refs;
}

async function* walk(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) yield* walk(path);
    else if (entry.isFile() && EXTENSIONS.has(extname(entry.name))) yield path;
  }
}
