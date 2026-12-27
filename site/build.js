// Puts the page, the library and the fonts into one file: `bun site/build.js`, then open site/dist/index.html.
import { readFileSync } from "node:fs";

const NAME = "hemocal";
const here = (path) => new URL(path, import.meta.url).pathname;
const base64 = (bytes) => Buffer.from(bytes).toString("base64");
const wasm = Bun.gzipSync(readFileSync(here("../js/caldav.wasm")), { level: 9 });

const { outputs } = await Bun.build({
  entrypoints: [here("page.js")],
  target: "browser",
  minify: true,
  plugins: [{
    name: "inline-wasm",
    setup(build) {
      build.onResolve({ filter: /^#wasm$/ }, () => ({ path: "wasm", namespace: "inline" }));
      build.onLoad({ filter: /.*/, namespace: "inline" }, () => ({
        loader: "js",
        contents: `const zipped = Uint8Array.from(atob("${base64(wasm)}"), (c) => c.charCodeAt(0));
export default await WebAssembly.compile(await new Response(new Blob([zipped]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());`,
      }));
    },
  }],
});

const fonts = [["Sofia Sans Condensed", "sofia-sans-condensed-latin-wght-normal", "1 1000"], ["Sofia Sans", "sofia-sans-latin-wght-normal", "1 1000"], ["Sometype Mono", "sometype-mono-latin-400-normal", "400"], ["Sometype Mono", "sometype-mono-latin-700-normal", "700"]]
  .map(([family, file, weight]) => `@font-face { font-family: "${family}"; font-weight: ${weight}; font-display: swap; src: url(data:font/woff2;base64,${base64(readFileSync(here(`fonts/${file}.woff2`)))}) format("woff2"); }`).join("\n");

const script = (await outputs[0].text()).replaceAll("</script", "<\\/script");
const html = readFileSync(here("index.html"), "utf8")
  .replaceAll("NAME", NAME)
  .replace("SIZE", () => String(Math.round(wasm.length / 1024)))
  .replace("/* FONTS */", () => fonts)
  .replace("/* SCRIPT */", () => script);
await Bun.write(here("dist/index.html"), html);
await Bun.write(here("dist/preview.png"), Bun.file(here("preview.png")));
await Bun.write(here("dist/llms.txt"), Bun.file(here("llms.txt")));
await Bun.write(here("dist/index.md"), Bun.file(here("../js/README.md")));
// Cloudflare names no charset, and browsers then garble everything that isn't ASCII.
await Bun.write(here("dist/_headers"), "/llms.txt\n  Content-Type: text/plain; charset=utf-8\n/index.md\n  Content-Type: text/markdown; charset=utf-8\n");
console.log(`site/dist/index.html: ${Math.round(html.length / 1024)} KB`);
