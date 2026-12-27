import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { appleProfile, caldav, davx5Setup } from "./index.js";

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** A table of shifts, the way an app would have one. `pause` makes every answer take that long. */
function shifts(pause) {
  const table = new Map([["1", { id: 1, title: "Early; bar", start: "2026-12-28T06:00:00Z", end: new Date("2026-12-28T14:00:00Z"), location: null }]]);
  const slow = (fn) => (pause === undefined ? fn : async (...args) => (await wait(pause), fn(...args)));
  return {
    table,
    login: slow((user, password) => user === "me" && password === "secret"),
    calendars: slow(() => [{ id: "shifts", name: "Shifts", color: null }]),
    events: slow(() => [...table.values()]),
    save: slow((user, calendar, { id, ics, ...event }) => (event.repeats ? false : void table.set(id, { id, ...event }))),
    delete: slow((user, calendar, id) => void table.delete(id)),
  };
}

const send = (server, method, path, body, headers) =>
  server(new Request(`https://x.test${path}`, { method, body, headers: { authorization: `Basic ${btoa("me:secret")}`, depth: "1", ...headers } }));

const file = (id, extra = "") =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VEVENT\r\nUID:${id}\r\nDTSTAMP:20261226T120000Z\r\nDTSTART:20261229T060000Z\r\nDTEND:20261229T140000Z\r\nSUMMARY:Late\\, kitchen\r\n${extra}END:VEVENT\r\nEND:VCALENDAR\r\n`;

for (const [name, pause] of [["plain", undefined], ["async", 1]]) {
  test(`${name} functions: list, read, save and delete`, async () => {
    const data = shifts(pause);
    const server = caldav(data);
    expect((await server(new Request("https://x.test/", { method: "PROPFIND" }))).status).toBe(401);

    const listed = await send(server, "PROPFIND", "/me/shifts/");
    expect(listed.status).toBe(207);
    expect(await listed.text()).toContain("/me/shifts/1.ics");
    expect(await (await send(server, "GET", "/me/shifts/1.ics")).text()).toContain("SUMMARY:Early\\; bar\r\n");

    expect((await send(server, "PUT", "/me/shifts/2.ics", file("2"))).status).toBe(201);
    expect(data.table.get("2")).toEqual({
      id: "2",
      uid: "2",
      title: "Late, kitchen",
      start: new Date("2026-12-29T06:00:00Z"),
      end: new Date("2026-12-29T14:00:00Z"),
      allDay: false,
      location: "",
      notes: "",
      repeats: false,
    });

    expect((await send(server, "PUT", "/me/shifts/3.ics", file("3", "RRULE:FREQ=DAILY\r\n"))).status).toBe(403);
    expect((await send(server, "DELETE", "/me/shifts/1.ics")).status).toBe(204);
    expect([...data.table.keys()]).toEqual(["2"]);

    // Some apps name the file differently than the event in it. The second save is refused if that gets lost.
    expect((await send(server, "PUT", "/me/shifts/file.ics", file("event"))).status).toBe(201);
    expect((await send(server, "PUT", "/me/shifts/file.ics", file("event"))).status).toBe(204);
    expect(await (await send(server, "GET", "/me/shifts/file.ics")).text()).toContain("UID:event\r\n");
  });
}

test("one request asks for the same events once, and again after a change", async () => {
  const asked = [];
  const { events, ...rest } = shifts();
  const server = caldav({ ...rest, events: (...args) => (asked.push(args), events(...args)) });
  await send(server, "PROPFIND", "/me/shifts/");
  expect(asked).toEqual([["me", "shifts"]]);
  const put = await send(server, "PUT", "/me/shifts/1.ics", file("1"));
  // The table keeps fields, not the file, so the client has to be told to fetch it again.
  expect(put.headers.get("etag")).toBeNull();
});

test("requests that overlap don't mix", async () => {
  const servers = [caldav(shifts(5)), caldav({ ...shifts(3), calendars: async () => (await wait(9), [{ id: "other", name: "Other" }]) })];
  const answers = await Promise.all(Array.from({ length: 40 }, async (_, i) => (await send(servers[i % 2], "PROPFIND", "/me/", '<propfind xmlns="DAV:"><prop><displayname/></prop></propfind>')).text()));
  answers.forEach((text, i) => {
    expect(text.includes("Shifts")).toBe(i % 2 === 0);
    expect(text.includes("Other")).toBe(i % 2 === 1);
  });
});

test("leaving functions out makes the calendar read-only and private", async () => {
  const { login, calendars, events } = shifts();
  const server = caldav({ login, calendars, events });
  expect((await send(server, "PUT", "/me/shifts/2.ics", file("2"))).status).toBe(403);
  expect((await send(server, "DELETE", "/me/shifts/1.ics")).status).toBe(403);
  expect((await send(server, "MKCALENDAR", "/me/new/")).status).toBe(403);
  expect((await send(server, "OPTIONS", "/")).headers.get("dav")).not.toContain("sharing");
});

test("new calendars arrive with the names index.d.ts gives", async () => {
  let saved;
  const server = caldav({ ...shifts(), saveCalendar: (user, calendar) => void (saved = calendar) });
  expect((await send(server, "MKCALENDAR", "/me/new/")).status).toBe(201);
  expect(saved).toMatchObject({ id: "new", readOnly: false, components: expect.any(Array) });
});

test("your own errors come through, and wrong answers say where", async () => {
  const boom = new Error("database is down");
  const fails = (events) => send(caldav({ ...shifts(), events }), "PROPFIND", "/me/shifts/");
  await expect(fails(async () => { throw boom; })).rejects.toBe(boom);
  await expect(fails(() => { throw boom; })).rejects.toBe(boom);
  await expect(fails(() => [{ id: 7, title: "No start", end: 0 }])).rejects.toThrow("Event 7: undefined isn't a date");
  await expect(send(caldav({ ...shifts(), calendars: () => [{ name: "No id" }] }), "PROPFIND", "/me/")).rejects.toThrow("stopped after calendars");
});

test("under a path, and without support for pausing", async () => {
  const { Suspending } = WebAssembly;
  WebAssembly.Suspending = undefined;
  try {
    const server = caldav(shifts(), { base: "/caldav" });
    expect((await send(server, "PROPFIND", "/.well-known/caldav")).headers.get("location")).toBe("/caldav/");
    expect(await (await send(server, "PROPFIND", "/caldav/me/shifts/")).text()).toContain("/caldav/me/shifts/1.ics");
    await expect(send(caldav(shifts(1)), "PROPFIND", "/me/")).rejects.toThrow("login returned a promise");
  } finally {
    WebAssembly.Suspending = Suspending;
  }
});

test("setup files carry the account", async () => {
  const account = { url: "https://cal.example.com:8443/caldav", user: "a&b", password: "<key>" };
  const profile = await appleProfile({ ...account, name: "Shifts & more" });
  expect(profile.headers.get("content-type")).toBe("application/x-apple-aspen-config");
  const text = await profile.text();
  for (const [key, value] of [["HostName", "<string>cal.example.com"], ["Port", "<integer>8443"], ["Username", "<string>a&#38;b"], ["Password", "<string>&#60;key&#62;"], ["AccountDescription", "<string>Shifts &#38; more"]])
    expect(text).toContain(`<key>CalDAV${key}</key>${value}<`);
  expect(text).toContain("<string>com.example.cal.caldav.a&#38;b</string>");
  expect(await (await appleProfile({ ...account, url: "https://example.com" })).text()).toContain("<integer>443<");

  expect(await davx5Setup(account).json()).toEqual({ baseRoot: account.url, basicAuth: { username: "a&b", password: "<key>" } });
});

test("OpenSSL accepts a signed profile, and refuses it once it's changed", async () => {
  const dir = mkdtempSync(`${tmpdir()}/hemocal-`);
  const openssl = (...args) => Bun.spawnSync(["openssl", ...args], { cwd: dir, stderr: "pipe" });
  try {
    const make = (name, ...more) => openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-keyout", `${name}.key`, "-out", `${name}.pem`, "-subj", `/CN=${name}`, ...more);
    make("root");
    make("middle", "-CA", "root.pem", "-CAkey", "root.key", "-addext", "basicConstraints=critical,CA:TRUE");
    make("leaf", "-CA", "middle.pem", "-CAkey", "middle.key", "-addext", "basicConstraints=critical,CA:FALSE");
    const read = (name) => Bun.file(`${dir}/${name}`).text();
    const sign = { certificate: (await read("leaf.pem")) + (await read("middle.pem")), key: await read("leaf.key") };
    const bytes = new Uint8Array(await (await appleProfile({ url: "https://example.com", user: "me", password: "secret", sign })).arrayBuffer());
    const verify = async () => (await Bun.write(`${dir}/profile`, bytes), openssl("cms", "-verify", "-inform", "der", "-in", "profile", "-CAfile", "root.pem", "-purpose", "any"));

    const good = await verify();
    expect(good.stderr.toString()).toContain("successful");
    expect(good.stdout.toString()).toContain("<string>secret</string>");
    bytes[Buffer.from(bytes).indexOf("secret")] ^= 1;
    expect((await verify()).exitCode).not.toBe(0);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
