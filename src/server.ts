import { readFile } from "node:fs/promises";

const PORT = 3000;
const here = new URL(".", import.meta.url);

const build = await Bun.build({
  entrypoints: [new URL("app.ts", here).pathname],
  target: "browser",
  minify: false,
});
if (!build.success) {
  console.error(build.logs);
  process.exit(1);
}
const appJs = await build.outputs[0].text();

const indexHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const introCss = await readFile(new URL("../node_modules/intro.js/introjs.css", import.meta.url), "utf8");

Bun.serve({
  port: PORT,
  routes: {
    "/": () => new Response(indexHtml, { headers: { "content-type": "text/html; charset=utf-8" } }),
    "/app.js": () => new Response(appJs, { headers: { "content-type": "text/javascript; charset=utf-8" } }),
    "/introjs.css": () => new Response(introCss, { headers: { "content-type": "text/css; charset=utf-8" } }),
  },
  fetch: () => new Response("not found", { status: 404 }),
});

console.log(`vet-bill serving http://localhost:${PORT}/`);
