// Builds the static GitHub Pages bundle in ./dist.
//
// The dev server (src/server.ts) bundles src/app.ts on every boot; Pages has
// no Bun runtime, so this script produces the same three files it serves:
// index.html, app.js, and intro.js's stylesheet.
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const out = join(root, "dist");

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const build = await Bun.build({
  entrypoints: [join(root, "src/app.ts")],
  target: "browser",
  outdir: out,
  naming: "app.js",
  minify: true,
});
if (!build.success) {
  for (const log of build.logs) console.error(log);
  process.exit(1);
}

// index.html references its assets with relative paths so the same file works
// at the dev server root (/) and under the Pages project subpath (/kitty/).
const html = await readFile(join(root, "public/index.html"), "utf8");
await writeFile(join(out, "index.html"), html);
await copyFile(join(root, "node_modules/intro.js/introjs.css"), join(out, "introjs.css"));
await writeFile(join(out, ".nojekyll"), "");

console.log(`pages build: ${out}`);
