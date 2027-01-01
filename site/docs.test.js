// Runs the code in docs.md as it's printed there, against SQLite.
import { SQL } from "bun";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as hemocal from "../js/index.js";

const text = readFileSync(new URL("docs.md", import.meta.url), "utf8");
const blocks = [...text.matchAll(/^```(\w+)[^\n]*\n([\s\S]*?)^```$/gm)].map(([, language, code]) => ({ language, code }));
const used = new Set();

/** The one code block with `part` in it. */
function block(part) {
  const found = blocks.filter((b) => b.code.includes(part));
  expect(found.length, part).toBe(1);
  used.add(found[0]);
  return found[0].code;
}

const AsyncFunction = (async () => {}).constructor;
/** Runs a block. `names` is what it uses without defining it, `result` what to return. */
const run = (code, names, result = "") =>
  new AsyncFunction(...Object.keys(names), code.replace(/^import .*$/gm, "").replace("export default", "return").replace(/^export /gm, "") + result)(...Object.values(names));
/** A block that is a few of the functions for caldav(). */
const members = (part, names) => run(`return {${block(part)}}`, names);

const sql = new SQL("sqlite://:memory:");
for (const { language, code } of blocks) if (language === "sql") for (const statement of code.split(/;\n/)) if (statement.trim()) await sql.unsafe(statement);
const names = { ...hemocal, sql };

const FILES = "save: async (user, calendar, { id, ics,";
const login = () => true;
const calendars = () => [{ id: "shifts", name: "Shifts" }];
const send = (server, method, path, body, headers) =>
  server(new Request(`https://x.test${path}`, { method, body, headers: { authorization: `Basic ${btoa(`${path.split("/")[1]}:espresso`)}`, depth: "1", ...headers } }));
const put = async (server, path, title, extra = "") =>
  (await send(server, "PUT", path, `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VEVENT\r\nUID:${path.match(/([^/]+)\.ics/)[1]}\r\nDTSTAMP:20270101T000000Z\r\nDTSTART:20270104T090000Z\r\nDTEND:20270104T100000Z\r\nSUMMARY:${title}\r\n${extra}END:VEVENT\r\nEND:VCALENDAR\r\n`)).status;
const get = async (server, path) => (await send(server, "GET", path)).text();

test("a first calendar", async () => {
  const { fetch } = await run(block('from "hemocal";\n\nconst shifts'), names);
  expect((await get(fetch, "/cafe/shifts/1.ics")).replaceAll("\r", "")).toBe(block("BEGIN:VCALENDAR"));
  expect(await put(fetch, "/cafe/shifts/2.ics", "Ada")).toBe(201);
  expect((await send(fetch, "DELETE", "/cafe/shifts/1.ics")).status).toBe(204);
});

test("in a database, where nobody can overwrite somebody else's row", async () => {
  const server = await run(block("login, //"), { ...names, login }, "return server");
  expect(await put(server, "/ann/shifts/a.ics", "Mira")).toBe(201);
  expect(await put(server, "/ann/shifts/a.ics", "Ada")).toBe(204);
  expect(await put(server, "/bob/shifts/a.ics", "Bob")).toBe(201);
  expect((await send(server, "DELETE", "/bob/shifts/a.ics")).status).toBe(204);
  expect(await get(server, "/ann/shifts/a.ics")).toContain("SUMMARY:Ada");
  expect((await send(server, "DELETE", "/ann/shifts/a.ics")).status).toBe(204);
  expect(await sql`SELECT * FROM shifts`).toHaveLength(0);
});

test("events as columns, and as files", async () => {
  const columns = hemocal.caldav({ login, calendars, ...(await members('title: "Closed"', names)) });
  expect(await get(columns, "/ann/shifts/2.ics")).toContain("DTSTART;VALUE=DATE:20270106\r\nDTEND;VALUE=DATE:20270108");

  const files = hemocal.caldav({ login, calendars, ...(await members(FILES, names)) });
  expect(await put(files, "/ann/shifts/b.ics", "Mira", "RRULE:FREQ=WEEKLY\r\n")).toBe(201);
  expect(await get(files, "/ann/shifts/b.ics")).toContain("RRULE:FREQ=WEEKLY");
  await sql`UPDATE shifts SET ics = NULL, title = 'Teo' WHERE id = 'b'`;
  expect(await get(files, "/ann/shifts/b.ics")).toContain("SUMMARY:Teo");
});

test("saying no", async () => {
  const { events } = await members(FILES, names);
  const server = hemocal.caldav({ login, calendars, events, ...(await members("People may move shifts", names)) });
  expect(await put(server, "/ann/shifts/b.ics", "Mira")).toBe(204);
  expect(await put(server, "/ann/shifts/b.ics", "Mira", "RRULE:FREQ=DAILY\r\n")).toBe(403);
  expect(await put(server, "/ann/shifts/c.ics", "New")).toBe(403);
  expect((await send(server, "DELETE", "/ann/shifts/b.ics")).status).toBe(403);
});

const inSync = async () => {
  const change = await run(block("const change ="), names, "return change");
  return { change, functions: await members("SELECT id, deleted FROM shifts", { ...names, change }) };
};

test("only what changed", async () => {
  await run(block("const settings = JSON"), { ...names, user: "ann" });
  const { change, functions } = await inSync();
  const server = hemocal.caldav({ login, ...functions });
  const news = async (token) => {
    const answer = await (await send(server, "REPORT", "/ann/shifts/", `<sync-collection xmlns="DAV:"><sync-token>${token}</sync-token><sync-level>1</sync-level><prop><getetag/></prop></sync-collection>`)).text();
    return { token: answer.match(/sync-token>([^<]+)</)[1], answer };
  };
  const first = await news("");
  expect(first.answer).toContain("b.ics");
  expect((await news(first.token)).answer).not.toContain("b.ics");
  await change("ann", "shifts", (tx, version) => tx`UPDATE shifts SET title = 'Ada', version = ${version} WHERE id = 'b'`);
  const second = await news(first.token);
  expect(second.answer).toContain("getetag");
  expect((await send(server, "DELETE", "/ann/shifts/b.ics")).status).toBe(204);
  const third = await news(second.token);
  expect(third.answer).toMatch(/b\.ics<.*404/s);
  expect(await put(server, "/ann/shifts/b.ics", "Back")).toBe(201);
  expect((await news(third.token)).answer).toMatch(/b\.ics<.*getetag/s);
  expect(await get(server, "/ann/shifts/b.ics")).toContain("SUMMARY:Back");
});

test("calendars people make, sharing and invitations", async () => {
  const sent = [];
  const server = hemocal.caldav({
    login,
    ...(await inSync()).functions,
    ...(await members("...settings }) => {", names)),
    ...(await members("Mira Vogel", names)),
    ...(await members("METHOD:", { ...names, mail: (message) => sent.push(message) })),
  });
  const calendarsOf = async (user) => (await send(server, "PROPFIND", `/${user}/`, '<propfind xmlns="DAV:"><prop><displayname/></prop></propfind>')).text();
  expect(await calendarsOf("ann")).toContain("Shifts");
  for (const user of ["mira", "teo"])
    expect((await send(server, "MKCALENDAR", `/${user}/late/`, '<C:mkcalendar xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><set><prop><displayname>Late</displayname></prop></set></C:mkcalendar>')).status).toBe(201);
  expect(await calendarsOf("mira")).toContain("Late");
  expect(await put(server, "/mira/late/party.ics", "Party", "ORGANIZER:mailto:mira@example.com\r\nATTENDEE:mailto:mira@example.com\r\nATTENDEE:mailto:teo@example.com\r\nATTENDEE:mailto:guest@elsewhere.test\r\n")).toBe(201);
  expect(sent).toMatchObject([{ replyTo: "mira@example.com", attachments: [{ contentType: "text/calendar; method=REQUEST; charset=utf-8" }] }]);
  expect(sent[0].to).toContain("guest@elsewhere.test");
  expect([...(await sql`SELECT title FROM shifts WHERE user_id = 'teo' AND calendar = 'late'`)]).toMatchObject([{ title: "Party" }]);
  expect((await send(server, "DELETE", "/mira/late/")).status).toBe(403); // her last one
  await send(server, "MKCALENDAR", "/mira/early/");
  expect((await send(server, "DELETE", "/mira/late/")).status).toBe(204);
});

test("devices", async () => {
  const devices = await run(block("export async function addDevice"), names, "return { login, addDevice, setup }");
  const token = await devices.addDevice("ann", "iPhone");
  const { baseRoot, basicAuth } = await (await devices.setup(token, "json")).json();
  expect(baseRoot).toBe("https://example.com/caldav");
  expect(await devices.login("ann", basicAuth.password)).toBe(true);
  expect(await devices.login("bob", basicAuth.password)).toBe(false);
  expect(await (await devices.setup(token, "mobileconfig")).text()).toContain("Shifts");
  await sql`UPDATE links SET expires = 1`;
  expect((await devices.setup(token, "json")).status).toBe(410);
});

test("a Worker with D1", async () => {
  await sql`INSERT INTO shifts (user_id, calendar, id, title, starts_at, ends_at) VALUES ('cafe', 'shifts', 'd', 'Mira', '2027-01-04T07:00:00Z', '2027-01-04T13:00:00Z')`;
  await sql`INSERT INTO calendars (user_id, id, settings, version) VALUES ('cafe', 'shifts', '{}', 6)`;
  const DB = {
    prepare: (query) => ({ bind: (...values) => ({ all: async () => ({ results: await sql.unsafe(query, values) }) }) }),
    batch: async (statements) => { for (const statement of statements) await statement.all(); },
  };
  const worker = await run(block("env.DB.prepare(text"), names);
  expect(await get((request) => worker.fetch(request, { DB, PASSWORD: "espresso" }), "/cafe/shifts/d.ics")).toContain("SUMMARY:Mira");
  await (await members("env.DB.batch", { env: { DB } })).delete("cafe", "shifts", "d");
  expect([...(await sql`SELECT version FROM shifts WHERE id = 'd' AND deleted`)]).toMatchObject([{ version: 7 }]);
});

// These need a runtime, a framework or a certificate of their own. Check them by hand when they change.
test("no other code is untested", () => {
  ["Bun.serve(", "// Hono", "trailingSlash", "env.PROFILE_CERTIFICATE"].forEach(block);
  expect(blocks.filter((b) => b.language === "js" && !used.has(b)).map((b) => b.code)).toEqual([]);
});
