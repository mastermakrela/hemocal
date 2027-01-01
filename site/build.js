// Puts each page into one file, with the library and the fonts: `bun site/build.js`, then open site/dist/index.html.
import { readFileSync } from "node:fs";

const NAME = "hemocal";
const here = (path) => new URL(path, import.meta.url).pathname;
const read = (path) => readFileSync(here(path), "utf8");
const base64 = (bytes) => Buffer.from(bytes).toString("base64");
const wasm = Bun.gzipSync(readFileSync(here("../js/caldav.wasm")), { level: 9 });

async function bundle(entry) {
  const { outputs } = await Bun.build({
    entrypoints: [here(entry)],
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
  return (await outputs[0].text()).replaceAll("</script", "<\\/script");
}

const fonts = [["Sofia Sans Condensed", "sofia-sans-condensed-latin-wght-normal", "1 1000"], ["Sofia Sans", "sofia-sans-latin-wght-normal", "1 1000"], ["Sometype Mono", "sometype-mono-latin-400-normal", "400"], ["Sometype Mono", "sometype-mono-latin-700-normal", "700"]]
  .map(([family, file, weight]) => `@font-face { font-family: "${family}"; font-weight: ${weight}; font-display: swap; src: url(data:font/woff2;base64,${base64(readFileSync(here(`fonts/${file}.woff2`)))}) format("woff2"); }`).join("\n");

async function page(name, script, parts = {}) {
  let html = read(name).replaceAll("NAME", NAME);
  for (const [mark, text] of Object.entries({ SIZE: String(Math.round(wasm.length / 1024)), "/* BASE */": `${fonts}\n${read("base.css")}`, ...parts, "/* SCRIPT */": await bundle(script) })) html = html.replace(mark, () => text);
  await Bun.write(here(`dist/${name}`), html);
  console.log(`site/dist/${name}: ${Math.round(html.length / 1024)} KB`);
}

/* ---------- The docs: docs.md, with tables from index.d.ts ---------- */

/** The members of an interface in index.d.ts, as a Markdown table. */
function api(name) {
  const body = read("../js/index.d.ts").match(new RegExp(`^export interface ${name} \\{\\n([\\s\\S]*?)^\\}`, "m"))[1];
  const rows = [...body.matchAll(/(?: {2}\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\n)? {2}(\w+)(\??)(\(.*?\))?: ((?:\{[^}]*\}|[^;{])+);/g)].map(([, comment = "", key, optional, args, type]) => {
    const text = comment.replace(/^\s*\* ?/gm, " ").replace(/\s+/g, " ").trim();
    const params = args?.replace(/: [^,)]+/g, "");
    return `| \`${key}${params ?? ""}\`${optional ? " optional" : ""} | \`${type.replace(/^Awaitable<(.*)>$/, "$1").replaceAll("(string | number)[]", "id[]").replaceAll("|", "\\|")}\` | ${text.replaceAll("|", "\\|")} |`;
  });
  return `| ${name === "Calendars" ? "Function | Returns | What it does" : "Name | Type | What it is"} |\n|---|---|---|\n${rows.join("\n")}`;
}

const COLORED = "login|calendars|events|event|save|delete|changes";
const escape = (text) => Bun.escapeHTML(text).replaceAll("&quot;", '"').replaceAll("&#x27;", "'");
const COMMENT = { js: "\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/", sql: "--[^\\n]*", sh: "(?<=^|\\s)#[^\\n]*" };

/** Comments, strings, and the functions that have a color. */
function highlight(code, language) {
  if (!COMMENT[language]) return escape(code);
  const pattern = new RegExp(`(?<string>"(?:[^"\\\\\\n]|\\\\.)*"|'[^'\\n]*'|\`[^\`]*\`)|(?<comment>${COMMENT[language]})|(?<=^ *)(?<name>${COLORED})(?=:|, //)`, "gm");
  let out = "", last = 0;
  for (const { 0: text, index, groups } of code.matchAll(pattern)) {
    out += escape(code.slice(last, index));
    last = index + text.length;
    if (groups.comment) out += `<i>${escape(text)}</i>`;
    else if (groups.name) out += language === "js" ? `<b class="f-${text}">${text}</b>` : text;
    else out += text.split(/(\$\{[^}]*\})/).map((part, i) => (part && (i % 2 ? escape(part) : `<s>${escape(part)}</s>`))).join("");
  }
  return out + escape(code.slice(last));
}

/** Curly quotes and apostrophes, as on the landing page, outside tags and code. */
const curly = (html) => html.replace(/<code[\s\S]*?<\/code>|<[^>]+>|(?:&quot;|")([^"<&]*)(?:&quot;|")|(?:'|&#39;)/g, (found, quoted) => (quoted !== undefined ? `“${quoted}”` : found[0] === "<" ? found : "’"));

const source = read("docs.md").replace(/^<!-- api (\w+) -->$/gm, (_, name) => api(name));
const LANGUAGES = { js: "JavaScript", sql: "SQL", sh: "Terminal", html: "HTML" };
const codes = [];
const text = curly(Bun.markdown.html(source.replace(/^```(\w+) ?([^\n]*)\n([\s\S]*?)\n```$/gm, (_, language, file, code) => `<div data-code="${codes.push({ language, file, code }) - 1}"></div>`), { headings: { ids: true } }))
  .replace(/<div data-code="(\d+)"><\/div>/g, (_, i) => {
    const { language, file, code } = codes[i];
    const block = `<pre tabindex="0"><code id="code-${i}">${highlight(code, language)}</code></pre>`;
    if (language === "txt") return `<figure class="code output">${block}</figure>`;
    return `<figure class="code"><figcaption>${file || LANGUAGES[language]}</figcaption>${block}<button type="button" command="--copy" commandfor="code-${i}">Copy<span class="hidden"> ${file || `example ${Number(i) + 1}`}</span></button></figure>`;
  })
  .replace(new RegExp(`<code>(${COLORED})(?=[<(])`, "g"), '<code class="f-$1">$1')
  .replace(/<td>(<code.*?<\/code>) optional<\/td>/g, "<td>$1<span>optional</span></td>")
  .replace(/<table>([\s\S]*?)<\/table>/g, (table, rows) => `<div class="wide${/<th>Name</.test(rows) ? " api" : /<th>Function</.test(rows) ? " api functions" : ""}">${table}</div>`)
  .replace(/<h2 id="([^"]+)">/g, '</section>\n<section id="$1" tabindex="-1"><h2>')
  .replace("</section>", "") + "</section>";

const contents = [...source.matchAll(/^<!-- (.+) -->$|^## (.+)$/gm)].map(([, group, title]) =>
  group ? `</ul><h2>${group}</h2><ul>` : `<li><a href="#${title.toLowerCase().replace(/[^\w ]/g, "").replaceAll(" ", "-")}">${curly(title)}</a></li>`).join("\n").replace("</ul>", "") + "</ul>";
for (const [, id] of `${contents}${text}`.matchAll(/href="#([^"]+)"/g)) if (!text.includes(`<section id="${id}"`)) throw new Error(`docs.md has no heading for #${id}`);

await page("index.html", "page.js");
await page("docs.html", "docs.js", { CONTENTS: contents, TEXT: text });
await Bun.write(here("dist/docs.md"), source.replace(/^<div class="demo".*$/gm, "(On https://hemocal.mastermakrela.com/docs there's a server to try here.)"));
for (const file of ["preview.png", "icon.svg", "favicon.ico", "llms.txt"]) await Bun.write(here(`dist/${file}`), Bun.file(here(file)));
// Cloudflare names no charset, and browsers then garble everything that isn't ASCII.
await Bun.write(here("dist/_headers"), "/llms.txt\n  Content-Type: text/plain; charset=utf-8\n/docs.md\n  Content-Type: text/markdown; charset=utf-8\n");
await Bun.write(here("dist/_redirects"), "/index.md /docs.md 301\n");
