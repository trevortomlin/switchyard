import * as esbuild from "esbuild";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("..", import.meta.url));
const watch = process.argv.includes("--watch");

const apps = [
  { name: "dashboard", src: join(root, "dashboard"), out: join(root, "dist", "dashboard") },
  { name: "shop", src: join(root, "examples", "shop"), out: join(root, "dist", "shop") },
];

/** Write index.html with the hashed asset names, then precompress everything. */
function finish(app, metafile) {
  const outputs = Object.keys(metafile.outputs).map((file) => basename(file));
  const script = outputs.find((file) => file.endsWith(".js"));
  const style = outputs.find((file) => file.endsWith(".css"));
  const tags = [style && `<link rel="stylesheet" href="/${style}">`, `<script type="module" src="/${script}"></script>`].filter(Boolean).join("\n    ");
  const html = readFileSync(join(app.src, "index.html"), "utf8").replace("<!-- assets -->", tags);
  writeFileSync(join(app.out, "index.html"), html);

  for (const file of readdirSync(app.out)) {
    if (!/\.(js|css|html|svg)$/.test(file)) continue;
    const path = join(app.out, file);
    const body = readFileSync(path);
    writeFileSync(`${path}.gz`, gzipSync(body, { level: 9 }));
    writeFileSync(`${path}.br`, brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }));
  }
}

function options(app) {
  return {
    entryPoints: [join(app.src, "src", "main.jsx")],
    outdir: app.out,
    entryNames: "[name]-[hash]",
    bundle: true,
    format: "esm",
    target: "es2022",
    jsx: "automatic",
    minify: !watch,
    sourcemap: watch ? "inline" : false,
    metafile: true,
    legalComments: "none",
    define: { "process.env.NODE_ENV": JSON.stringify(watch ? "development" : "production") },
    logLevel: "warning",
    plugins: [
      {
        name: "html",
        setup(build) {
          build.onStart(() => {
            rmSync(app.out, { recursive: true, force: true });
            mkdirSync(app.out, { recursive: true });
          });
          build.onEnd((result) => {
            if (result.errors.length === 0) finish(app, result.metafile);
          });
        },
      },
    ],
  };
}

if (watch) {
  for (const app of apps) await (await esbuild.context(options(app))).watch();
  console.log("[build] watching for changes");
} else {
  await Promise.all(apps.map((app) => esbuild.build(options(app))));
  for (const app of apps) {
    const sizes = readdirSync(app.out)
      .filter((file) => file.endsWith(".js.br") || file.endsWith(".css.br"))
      .map((file) => `${file.replace(/\.br$/, "")} ${(readFileSync(join(app.out, file)).length / 1024).toFixed(1)} KB br`);
    console.log(`[build] ${app.name}: ${sizes.join(", ")}`);
  }
}
