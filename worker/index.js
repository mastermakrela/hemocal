import { DurableObject } from "cloudflare:workers";
import wasm from "./caldav.wasm";
import page from "./page.html";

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

/** Adds the account to an iPhone, iPad or Mac, with the login this request came with. */
function profile(request) {
  const { hostname, port } = new URL(request.url);
  const login = decoder.decode(Uint8Array.from(atob(request.headers.get("authorization").slice(6).trim()), (c) => c.charCodeAt(0)));
  const colon = login.indexOf(":");
  const xml = (text) => text.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`);
  const user = xml(login.slice(0, colon));
  // The same identifier every time, so that installing it again replaces the account.
  const id = `${hostname.split(".").reverse().join(".")}.caldav.${user}`;
  const common = (type, id) => `<key>PayloadType</key><string>${type}</string><key>PayloadVersion</key><integer>1</integer>
    <key>PayloadIdentifier</key><string>${id}</string><key>PayloadUUID</key><string>${crypto.randomUUID()}</string>
    <key>PayloadDisplayName</key><string>Calendar (${hostname})</string>`;
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  ${common("Configuration", id)}
  <key>PayloadContent</key><array><dict>
    ${common("com.apple.caldav.account", `${id}.account`)}
    <key>CalDAVAccountDescription</key><string>${hostname}</string>
    <key>CalDAVHostName</key><string>${hostname}</string>
    <key>CalDAVPort</key><integer>${port || 443}</integer>
    <key>CalDAVUseSSL</key><true/>
    <key>CalDAVUsername</key><string>${user}</string>
    <key>CalDAVPassword</key><string>${xml(login.slice(colon + 1))}</string>
  </dict></array>
</dict></plist>
`;
  return new Response(body, {
    headers: { "Content-Type": "application/x-apple-aspen-config", "Content-Disposition": 'attachment; filename="calendar.mobileconfig"', "Cache-Control": "no-store" },
  });
}

const PAGES = { "/": webPage, "/iphone.mobileconfig": profile };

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

  async fetch(request) {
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
      const extra = request.method === "GET" && status === 405 && PAGES[input.request.path];
      if (extra) return extra(request);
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
