import { DurableObject } from "cloudflare:workers";
import wasm from "./caldav.wasm";
import page from "./page.html";
import { appleProfile, davx5Setup } from "../js/setup.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The web page, which reads the calendars over CalDAV itself. */
function webPage() {
  const nonce = crypto.randomUUID();
  return new Response(page.replaceAll("NONCE", nonce), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": `default-src 'none'; connect-src 'self'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}

const sha256 = async (text) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text))), (b) => b.toString(16).padStart(2, "0")).join("");

/** How long the link that sets up a device works. */
const LINK_MS = 10 * 60_000;

/** All calendars of one server, next to the Blood code that serves them. */
export class CalendarStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // [{ "id", "password", "name", "emails" }]. A typo must not end in an empty server that looks fine.
    this.users = JSON.parse(env.CALDAV_USERS || "[]");
    this.start();
    ctx.storage.transactionSync(() => this.call("setup", this.users));
  }

  start() {
    let rows, blood;
    const bytes = (at, length) => new Uint8Array(blood.memory.buffer, at >>> 0, length >>> 0);
    const imports = {
      host_sql: (at, length) => {
        const { sql, args } = JSON.parse(decoder.decode(bytes(at, length)));
        const found = this.ctx.storage.sql.exec(sql, ...args).raw().toArray();
        rows = encoder.encode(JSON.stringify(found.map((row) => row.map(String))));
        return rows.length;
      },
      host_rows: (at, length) => bytes(at, length).set(rows),
      host_respond: (at, length) => {
        this.response = JSON.parse(decoder.decode(bytes(at, length)));
      },
    };
    blood = this.blood = new WebAssembly.Instance(wasm, { env: imports }).exports;
    blood.__wasm_call_ctors?.();
  }

  /** Calls an export with `input` as JSON and returns what it hands to `host_respond`. */
  call(name, input) {
    const data = encoder.encode(JSON.stringify(input));
    const at = this.blood.blood_alloc(data.length, 16) >>> 0;
    new Uint8Array(this.blood.memory.buffer, at, data.length).set(data);
    this.response = undefined;
    this.blood[name](at, data.length);
    this.blood.blood_free(at, data.length);
    return this.response;
  }

  /** The user whose own password this request came with. A device's password isn't enough to add or remove devices. */
  async owner(request) {
    const login = decoder.decode(Uint8Array.from(atob(request.headers.get("authorization")?.match(/^Basic +(\S+)/i)?.[1] ?? ""), (c) => c.charCodeAt(0)));
    const colon = login.indexOf(":");
    const user = this.users.find((u) => u.id === login.slice(0, colon));
    if (user?.password && (await sha256(user.password)) === (await sha256(login.slice(colon + 1)))) return user.id;
  }

  /** Each device signs in with a password of its own, so that one can be removed without touching the others. */
  async devices(request) {
    const { sql } = this.ctx.storage;
    const { origin, pathname } = new URL(request.url);
    const route = `${request.method} ${pathname}`;

    // Without a login, because DAVx⁵ has none yet. Safari may ask twice, so the link works until it expires.
    const [, token, type] = route.match(/^GET \/-\/setup\/([\w-]+)\.(mobileconfig|json)$/) ?? [];
    if (token) {
      const [link] = sql.exec("SELECT user, name, password FROM links WHERE token = ? AND expires > ?", token, Date.now()).toArray();
      if (!link) return new Response("This link has expired. Go back to the calendar and add the device again.\n", { status: 410 });
      const { user, name, password } = link;
      sql.exec("INSERT OR IGNORE INTO devices (user, name, hash, added) VALUES (?, ?, ?, ?)", user, name, await sha256(password), Date.now());
      if (type === "json") return davx5Setup({ url: origin, user, password });
      const { PROFILE_CERTIFICATE: certificate, PROFILE_KEY: key } = this.env;
      return appleProfile({ url: origin, user, password, sign: certificate && key && { certificate, key } });
    }

    if (!request.headers.has("authorization")) return new Response("Sign in\n", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="CalDAV", charset="UTF-8"' } });
    const user = await this.owner(request);
    if (!user) return new Response("Sign in with your own password\n", { status: 403 });

    if (route === "GET /-/devices") return Response.json(sql.exec("SELECT id, name, added FROM devices WHERE user = ? ORDER BY added", user).toArray(), { headers: { "Cache-Control": "no-store" } });
    // The browser adds the login to requests from other websites too, but lets only this one send JSON.
    if (route === "POST /-/devices" && request.headers.get("content-type") === "application/json") {
      const { name } = await request.json();
      const token = crypto.randomUUID(), expires = Date.now() + LINK_MS;
      sql.exec("INSERT INTO links (token, user, name, password, expires) VALUES (?, ?, ?, ?, ?)", token, user, String(name).slice(0, 40), crypto.randomUUID(), expires);
      await this.ctx.storage.setAlarm(expires);
      return Response.json({ token });
    }
    const [, id] = route.match(/^DELETE \/-\/devices\/(\d+)$/) ?? [];
    if (id) {
      sql.exec("DELETE FROM devices WHERE id = ? AND user = ?", id, user);
      sql.exec("DELETE FROM links WHERE user = ?", user); // One that still works would add it again.
      return new Response(null, { status: 204 });
    }
    return new Response("Not found\n", { status: 404 });
  }

  /** Links hold a password, so they go as soon as they stop working. */
  alarm() {
    this.ctx.storage.sql.exec("DELETE FROM links WHERE expires <= ?", Date.now());
  }

  async fetch(request) {
    // Calendar apps never ask for this path.
    if (new URL(request.url).pathname.startsWith("/-/")) return this.devices(request);
    const body = await request.text();
    const input = {
      request: {
        method: request.method,
        path: new URL(request.url).pathname,
        headers: Array.from(request.headers, ([name, value]) => ({ name, value })),
        body,
      },
      users: this.users,
      now: Math.floor(Date.now() / 1000),
    };
    try {
      const { status, headers, body } = this.ctx.storage.transactionSync(() => this.call("handle", input));
      // The library has nothing to GET here, but it has checked the login: without one this is a 401.
      if (request.method === "GET" && status === 405 && input.request.path === "/") return webPage();
      return new Response(body || null, { status, headers: headers.map((h) => [h.name, h.value]) });
    } catch (error) {
      // A trap leaves the instance in an unknown state. An error makes clients retry; an empty
      // calendar would make them delete their events.
      console.error(error);
      this.start();
      return new Response("Internal error\n", { status: 500 });
    }
  }
}

export default {
  fetch(request, env) {
    if (Number(request.headers.get("content-length")) > 11_000_000) return new Response("Too large\n", { status: 413 });
    // Fixed for good once the store exists. `wrangler dev` has no jurisdictions, so .dev.vars blanks it.
    const store = env.JURISDICTION ? env.CALENDARS.jurisdiction(env.JURISDICTION) : env.CALENDARS;
    return store.getByName("calendars").fetch(request);
  },
};
