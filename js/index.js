import wasm from "#wasm";

export { appleProfile, davx5Setup } from "./setup.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Goes on with `value` at once if it's there, so that plain functions work in engines that can't pause Wasm. */
const then = (value, next) => (typeof value?.then === "function" ? value.then(next) : next(value));

const seconds = (date, id) => {
  const ms = date == null ? NaN : new Date(date).getTime();
  if (Number.isNaN(ms)) throw new TypeError(`Event ${id}: ${date} isn't a date`);
  return Math.floor(ms / 1000);
};

/** An event as js.blood reads it. Events are called `<id>.ics` on the wire. */
const toRow = ({ id, ics, uid, title, start, end, allDay, location, notes }) =>
  ics
    ? { name: `${id}.ics`, ics }
    : {
        name: `${id}.ics`,
        entry: [{ uid: String(uid ?? id), title: title ?? "", start: seconds(start, id), end: seconds(end, id), all_day: Boolean(allDay), location: location ?? "", notes: notes ?? "" }],
      };

const fromRow = ({ name, ics, entry: [entry], repeats }) => ({
  id: name.slice(0, -4),
  ics,
  repeats,
  ...(entry && { uid: entry.uid, title: entry.title, start: new Date(entry.start * 1000), end: new Date(entry.end * 1000), allDay: entry.all_day, location: entry.location, notes: entry.notes }),
});

/** What js.blood calls, with an answer for everything `calendars` leaves out. */
function operations(calendars) {
  const change = (name, ...args) => (calendars[name] ? then(calendars[name](...args), (answer) => answer !== false) : false);
  return {
    login: (user, password) => then(calendars.login(user, password), Boolean),
    people: () => calendars.people?.() ?? [],
    calendars: (user) =>
      then(calendars.calendars(user), (list) =>
        list.map(({ readOnly = !calendars.save, version, ...rest }) => ({ ...rest, read_only: readOnly, version: String(version ?? "") })),
      ),
    events: (user, calendar) => then(calendars.events(user, calendar), (list) => list.map(toRow)),
    event: (user, calendar, name) => {
      const id = name.slice(0, -4);
      const found = calendars.event
        ? calendars.event(user, calendar, id)
        : then(calendars.events(user, calendar), (list) => list.find((event) => String(event.id) === id));
      return then(found, (event) => (event ? [toRow(event)] : []));
    },
    changes: (user, calendar, version) =>
      then(calendars.changes?.(user, calendar, version), (found) =>
        found ? [{ changed: found.changed.map((id) => `${id}.ics`), removed: found.removed.map((id) => `${id}.ics`) }] : [],
      ),
    // Every client ends its names in .ics. Another name couldn't be told from the one with .ics added.
    save: (user, calendar, saved) => {
      const row = JSON.parse(saved);
      return row.name.endsWith(".ics") && change("save", user, calendar, fromRow(row));
    },
    delete: (user, calendar, name) => change("delete", user, calendar, name.slice(0, -4)),
    saveCalendar: (user, calendar) => {
      const { read_only: readOnly, ...rest } = JSON.parse(calendar);
      return change("saveCalendar", user, { ...rest, readOnly });
    },
    deleteCalendar: (user, calendar) => change("deleteCalendar", user, calendar),
    send: (from, to, ics) => then(calendars.send?.(JSON.parse(from), to, ics), Boolean),
  };
}

const READS = ["people", "calendars", "events", "event"];

/** Runs one request. Each gets its own instance, because the Wasm may pause in the middle of it. */
async function run(ops, input) {
  let answer, response, op;
  const known = new Map();
  const bytes = (at, length) => new Uint8Array(blood.memory.buffer, at >>> 0, length >>> 0);
  // Databases give null for an empty column; the library wants the field left out.
  const keep = (value) => (answer = encoder.encode(JSON.stringify(value, (_, v) => v ?? undefined))).length;
  const call = (at, length) => {
    const text = decoder.decode(bytes(at, length));
    // One request reads the same events several times. Ask for them once, until something changes.
    if ((answer = known.get(text))) return answer.length;
    const request = JSON.parse(text);
    if (request.op === "respond") {
      response = JSON.parse(request.args[0]);
      return keep(true);
    }
    op = request.op;
    if (!READS.includes(op)) known.clear();
    return then(ops[op](...request.args), (value) => {
      const size = keep(value);
      if (READS.includes(op)) known.set(text, answer);
      return size;
    });
  };
  const pauses = typeof WebAssembly.Suspending === "function";
  const host_call = pauses
    ? new WebAssembly.Suspending(call)
    : (at, length) => {
        const size = call(at, length);
        if (typeof size !== "number") throw new TypeError(`${op} returned a promise, and this JavaScript engine can't pause WebAssembly to wait for it`);
        return size;
      };
  const host_take = (at, length) => bytes(at, length).set(answer);
  const blood = new WebAssembly.Instance(wasm, { env: { host_call, host_take } }).exports;
  blood.__wasm_call_ctors?.();
  const data = encoder.encode(JSON.stringify(input));
  const at = blood.blood_alloc(data.length, 16);
  bytes(at, data.length).set(data);
  try {
    await (pauses ? WebAssembly.promising(blood.handle) : blood.handle)(at, data.length);
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) throw new Error(`The calendar server stopped after ${op}. Does it return what index.d.ts says?`, { cause: error });
    throw error;
  }
  return response;
}

/** Makes a CalDAV server out of `calendars`. Returns a function from `Request` to `Promise<Response>`. */
export function caldav(calendars, { base = "", realm = "CalDAV" } = {}) {
  const ops = operations(calendars);
  return async (request) => {
    if (Number(request.headers.get("content-length")) > 11_000_000) return new Response("Too large\n", { status: 413 });
    const { status, headers, body } = await run(ops, {
      request: {
        method: request.method,
        path: new URL(request.url).pathname,
        headers: Array.from(request.headers, ([name, value]) => ({ name, value })),
        body: await request.text(),
      },
      base,
      realm,
      now: Math.floor(Date.now() / 1000),
    });
    return new Response(body || null, { status, headers: headers.map((h) => [h.name, h.value]) });
  };
}
