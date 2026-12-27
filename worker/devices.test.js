// Runs the Worker with `wrangler dev` and an empty store of its own: `bun test worker`.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

const store = mkdtempSync(`${tmpdir()}/hemocal-`);
const users = JSON.stringify([{ id: "me", password: "secret" }, { id: "you", password: "other" }]);
let wrangler, origin;

beforeAll(async () => {
  wrangler = Bun.spawn(["bunx", "wrangler", "dev", "--port", "0", "--persist-to", store, "--var", `CALDAV_USERS:${users}`, "--var", "JURISDICTION:"], { cwd: import.meta.dir, stdout: "pipe", stderr: "inherit", env: { ...process.env, NO_COLOR: "1", CI: "1" } });
  let output = "";
  for await (const chunk of wrangler.stdout) {
    output += new TextDecoder().decode(chunk);
    if ((origin = output.match(/Ready on (http:\S+)/)?.[1])) break;
  }
}, 120_000);
afterAll(async () => {
  wrangler.kill();
  await wrangler.exited;
  rmSync(store, { recursive: true });
});

const send = (method, path, login, body, type = "application/json") =>
  fetch(origin + path, { method, body, headers: { depth: "0", ...(login && { authorization: `Basic ${btoa(login)}` }), ...(body && { "content-type": type }) } });
const signIn = async (login) => (await send("PROPFIND", "/", login)).status;
const list = async (login) => (await send("GET", "/-/devices", login)).json();

test("a device gets its own password, which stops working when it's removed", async () => {
  const { token } = await (await send("POST", "/-/devices", "me:secret", '{"name":"Phone"}')).json();
  expect(await list("me:secret")).toEqual([]);

  const { baseRoot, basicAuth } = await (await send("GET", `/-/setup/${token}.json`)).json();
  expect({ baseRoot, user: basicAuth.username }).toEqual({ baseRoot: origin, user: "me" });
  // Asking twice gives the same password, and one device.
  const profile = await send("GET", `/-/setup/${token}.mobileconfig`);
  expect(profile.headers.get("content-type")).toBe("application/x-apple-aspen-config");
  expect(await profile.text()).toContain(`<string>${basicAuth.password}</string>`);
  const [phone, ...others] = await list("me:secret");
  expect(phone.name).toBe("Phone");
  expect(others).toEqual([]);

  const device = `me:${basicAuth.password}`;
  expect(await signIn(device)).toBe(207);
  expect(await signIn(`you:${basicAuth.password}`)).toBe(401);

  // It can't make itself another password, and nobody else can remove it.
  for (const [method, path, body] of [["GET", "/-/devices"], ["POST", "/-/devices", "{}"], ["DELETE", `/-/devices/${phone.id}`]]) expect((await send(method, path, device, body)).status).toBe(403);
  await send("DELETE", `/-/devices/${phone.id}`, "you:other");
  expect(await signIn(device)).toBe(207);

  expect((await send("DELETE", `/-/devices/${phone.id}`, "me:secret")).status).toBe(204);
  expect(await signIn(device)).toBe(401);
  expect((await send("GET", `/-/setup/${token}.json`)).status).toBe(410);
  expect(await signIn("me:secret")).toBe(207);
});

test("no login, a wrong one, and forms on other websites get nothing", async () => {
  expect((await send("GET", "/-/devices")).status).toBe(401);
  expect((await send("POST", "/-/devices", "me:wrong", "{}")).status).toBe(403);
  expect((await send("POST", "/-/devices", "me:secret", "{}", "text/plain")).status).toBe(404);
  expect((await send("GET", "/-/setup/none.json")).status).toBe(410);
});
