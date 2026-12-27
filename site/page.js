import { caldav } from "../js/index.js";

const $ = (id) => document.getElementById(id);
const DAY = 864e5, HOUR = 36e5, FIRST = 6, LAST = 20, MOST = 7;
const NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri"], LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const narrow = matchMedia("(max-width: 74rem)");
const pad = (n) => String(n).padStart(2, "0");
const clock = (h) => `${pad(h)}:00`;

// Next Monday. The page keeps its times in UTC, so that a day has the same hours for everybody.
const today = new Date();
const monday = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate() + ((8 - today.getDay()) % 7 || 7));
const at = (day, hour) => new Date(monday + day * DAY + hour * HOUR);
const place = (date) => ({ day: Math.floor((date - monday) / DAY), hour: ((date - monday) % DAY) / HOUR });

/* ---------- Your side: a table, and the five functions ---------- */

const rows = new Map([["1", "Mira", 0, 7, 13], ["2", "Lena", 4, 7, 12], ["3", "Ada", 1, 9, 16], ["4", "Teo", 3, 12, 19], ["5", "Jonas", 0, 14, 19]]
  .map(([id, who, day, from, to]) => [id, { id, who, starts_at: at(day, from), ends_at: at(day, to) }]));
const heard = [];
const hear = (name, fn) => (...args) => {
  const answer = fn(...args);
  heard.push({ name, args, answer });
  return answer;
};
const server = caldav({
  login: hear("login", (user, password) => user === "cafe" && password === "espresso"),
  calendars: hear("calendars", () => [{ id: "shifts", name: "Shifts" }]),
  events: hear("events", () => [...rows.values()].map(({ id, who, starts_at, ends_at }) => ({ id, title: who, start: starts_at, end: ends_at }))),
  save: hear("save", (user, calendar, { id, title, start, end }) => void rows.set(id, { id, who: title, starts_at: start, ends_at: end })),
  delete: hear("delete", (user, calendar, id) => void rows.delete(id)),
});

/* ---------- Their side: a small calendar app that only speaks CalDAV ---------- */

const HOME = "/cafe/shifts/";
const XML = 'xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:S="http://calendarserver.org/ns/"';
let seen, raw;

async function dav(method, path, body, headers = {}) {
  const response = await server(new Request(`https://cafe.example${path}`, { method, body, headers: { authorization: `Basic ${btoa("cafe:espresso")}`, ...headers } }));
  const text = await response.text();
  const shown = Object.entries(headers).map(([k, v]) => `${k}: ${v}\n`).join("");
  raw = `${method} ${path}\n${shown}\n${body ? `${body.trim()}\n\n` : ""}${response.status}\n${text.replaceAll("><", ">\n<").trim()}`;
  return { status: response.status, text };
}

const field = (ics, name) => ics.match(new RegExp(`^${name}[^:\r\n]*:(.*)$`, "m"))?.[1].trim() ?? "";
const time = (s) => new Date(s.replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/, "$1-$2-$3T$4:$5:$6Z"));

/** Asks whether anything changed, and for everything in the calendar if so. */
async function sync() {
  const version = (await dav("PROPFIND", HOME, `<propfind ${XML}><prop><S:getctag/></prop></propfind>`, { Depth: "0" })).text.match(/getctag>([^<]+)</)[1];
  if (version === seen) return;
  seen = version;
  const { text } = await dav("REPORT", HOME, `<C:calendar-query ${XML}><prop><getetag/><C:calendar-data/></prop><C:filter><C:comp-filter name="VCALENDAR"/></C:filter></C:calendar-query>`, { Depth: "1" });
  const found = [...new DOMParser().parseFromString(text, "text/xml").getElementsByTagNameNS("DAV:", "response")].map((r) => {
    const ics = r.getElementsByTagNameNS("urn:ietf:params:xml:ns:caldav", "calendar-data")[0].textContent;
    return { href: r.getElementsByTagNameNS("DAV:", "href")[0].textContent, etag: r.getElementsByTagNameNS("DAV:", "getetag")[0].textContent, title: field(ics, "SUMMARY"), start: time(field(ics, "DTSTART")), end: time(field(ics, "DTEND")) };
  });
  for (const e of events.values()) if (!found.some((f) => f.href === e.href)) forget(e);
  for (const f of found) Object.assign(events.get(f.href) ?? appear(f.href), f);
  arrange();
}

const stamp = (date) => date.toISOString().replace(/[-:]|\.\d+/g, "");
const file = (uid, e) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//a small calendar app//EN\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:${stamp(new Date())}\r\nDTSTART:${stamp(e.start)}\r\nDTEND:${stamp(e.end)}\r\nSUMMARY:${e.title}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

/* ---------- What each side just said ---------- */

const when = (date) => `${LONG[place(date).day]} at ${clock(place(date).hour)}`;
const show = (value) =>
  value instanceof Date ? `${NAMES[place(value).day]} ${clock(place(value).hour)}` : typeof value === "string" ? `"${value}"` : `{ ${["id", "title", "start", "end"].map((k) => `${k}: ${show(value[k])}`).join(", ")} }`;

function say(sentence, name) {
  const call = heard.findLast((h) => h.name === name);
  heard.length = 0;
  const count = Array.isArray(call.answer) ? `\n// ${call.answer.length} rows` : "";
  for (const [id, text] of [["said", sentence], ["heard", `${name}(${call.args.map(show).join(", ")})${count}`]]) {
    const old = $(id), fresh = old.cloneNode();
    fresh.textContent = text;
    // A new element replays the fade; the live region has to stay for screen readers.
    if (id === "said") { old.textContent = text; if (!calm.matches) old.animate({ opacity: [0, 1] }, 300); } else old.replaceWith(fresh);
  }
  $("raw").textContent = raw;
}

/** One change from the calendar app, then a look at what the server made of it. */
let queue = Promise.resolve();
const turn = (work) => (queue = queue.then(work).catch((error) => { console.error(error); $("said").textContent = "Something went wrong here. Reload the page to start over."; }));

const change = (e, method, sentence) => turn(async () => {
  const { status } = await dav(method, e.href, method === "PUT" ? file(e.uid, e) : undefined, { ...(e.etag ? { "If-Match": e.etag } : { "If-None-Match": "*" }), ...(method === "PUT" && { "Content-Type": "text/calendar" }) });
  const sent = raw;
  if (status === 412) {
    await sync();
    raw = sent;
    return tell(`Oh, somebody changed ${e.title}’s shift first. I’ll take theirs.`, "events");
  }
  tell(sentence, method === "PUT" ? "save" : "delete");
  await sync();
  heard.length = 0;
});

function tell(sentence, name) {
  say(sentence, name);
  table();
}

/* ---------- The table ---------- */

const COLORS = ["--c0", "--c1", "--c2", "--c3", "--c4", "--c5", "--c6"], colors = new Map();
const color = (id) => {
  if (!colors.has(id)) colors.set(id, COLORS.find((c) => ![...colors.values()].includes(c)) ?? COLORS[0]);
  return `--c:var(${colors.get(id)});--on:${colors.get(id) === "--c0" ? "#241a00" : "#fff"}`;
};
const picker = (label, options, value, change) => {
  const select = document.createElement("select");
  select.setAttribute("aria-label", label);
  options.forEach(([v, text]) => select.add(new Option(text, v, false, v === value)));
  select.addEventListener("change", () => change(Number(select.value)));
  return select;
};
const hours = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => [from + i, clock(from + i)]);

/** Somebody else changes the database; the calendar app finds out the next time it asks. */
function edit(row, day, from, to) {
  row.starts_at = at(day, Math.min(from, LAST - 1));
  row.ends_at = at(day, Math.max(to, Math.min(from, LAST - 1) + 1));
  table();
  setTimeout(() => turn(async () => {
    await sync();
    tell(`Anything new? Ah, ${row.who} is on ${when(row.starts_at)}.`, "events");
  }), 450);
}

function table() {
  const focus = document.activeElement?.closest?.(".row") && [document.activeElement.closest(".row").dataset.id, document.activeElement.getAttribute("aria-label")];
  $("table").querySelectorAll(".row").forEach((r) => r.remove());
  for (const row of rows.values()) {
    const from = place(row.starts_at), to = place(row.ends_at).hour;
    const line = document.createElement("div");
    line.className = "row";
    line.dataset.id = row.id;
    line.style.cssText = color(row.id);
    const id = document.createElement("span"), who = document.createElement("b"), start = document.createElement("span"), end = document.createElement("span");
    id.className = "id";
    id.textContent = row.id.slice(0, 4);
    who.textContent = row.who;
    start.append(picker(`${row.who}: day`, NAMES.map((n, i) => [i, n]), from.day, (d) => edit(row, d, from.hour, to)), picker(`${row.who}: from`, hours(FIRST, LAST - 1), from.hour, (h) => edit(row, from.day, h, Math.min(LAST, h + to - from.hour))));
    end.append(picker(`${row.who}: until`, hours(from.hour + 1, LAST), to, (h) => edit(row, from.day, from.hour, h)));
    line.append(id, who, start, end);
    $("add").before(line);
  }
  $("add").disabled = rows.size >= MOST;
  if (focus) $("table").querySelector(`[data-id="${focus[0]}"] [aria-label="${focus[1]}"]`)?.focus();
  measure();
}

const PEOPLE = ["Noor", "Emil", "Zofia", "Pia", "Sam"];
const someone = () => PEOPLE.find((p) => ![...rows.values()].some((r) => r.who === p) && ![...events.values()].some((e) => e.title === p)) ?? "Kim";

$("add").addEventListener("click", () => {
  const id = String(Math.max(0, ...[...rows.keys()].map(Number).filter(Number.isFinite)) + 1);
  const row = { id, who: someone(), starts_at: at(2, 10), ends_at: at(2, 15) };
  rows.set(id, row);
  edit(row, 2, 10, 15);
});

/* ---------- The calendar ---------- */

const events = new Map();
const grid = $("grid");
$("days").innerHTML = NAMES.map((n, i) => `<span>${n} <b>${at(i, 0).getUTCDate()}</b></span>`).join("");

function appear(href) {
  const id = decodeURIComponent(href.slice(HOME.length, -4));
  const el = document.createElement("div"), grip = document.createElement("button"), drop = document.createElement("button");
  el.className = "ev";
  el.style.cssText = color(id);
  grip.className = "grip";
  drop.className = "drop";
  grip.type = drop.type = "button";
  drop.textContent = "×";
  el.append(grip, drop);
  grid.append(el);
  const e = { href, uid: id, id, el, grip, drop };
  events.set(href, e);
  hold(e);
  drop.addEventListener("click", () => {
    forget(e);
    arrange();
    change(e, "DELETE", `${e.title}’s shift is off.`);
  });
  return e;
}

function forget(e) {
  e.el.remove();
  events.delete(e.href);
  colors.delete(e.id);
}

/** Moves the event, inside the week and the day. */
function shift(e, day, hour) {
  const length = (e.end - e.start) / HOUR;
  day = Math.max(0, Math.min(4, day));
  hour = Math.max(FIRST, Math.min(LAST - length, hour));
  e.start = at(day, hour);
  e.end = at(day, hour + length);
  arrange();
}

function hold(e) {
  let from, before, later;
  const done = () => {
    e.el.classList.remove("held");
    if (before && +e.start !== before) change(e, "PUT", `${e.title} starts on ${when(e.start)} now.`);
    before = undefined;
  };
  e.grip.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const box = grid.getBoundingClientRect(), p = place(e.start);
    before = +e.start;
    from = { day: (event.clientX - box.left) / box.width * 5 - p.day, hour: (event.clientY - box.top) / box.height * (LAST - FIRST) - p.hour };
    e.grip.setPointerCapture(event.pointerId);
  });
  e.grip.addEventListener("pointermove", (event) => {
    if (!e.grip.hasPointerCapture(event.pointerId)) return;
    e.el.classList.add("held");
    const box = grid.getBoundingClientRect();
    shift(e, Math.round((event.clientX - box.left) / box.width * 5 - from.day), Math.round((event.clientY - box.top) / box.height * (LAST - FIRST) - from.hour));
  });
  e.grip.addEventListener("lostpointercapture", done);
  e.grip.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!step) return;
    event.preventDefault();
    before ??= +e.start;
    const p = place(e.start);
    shift(e, p.day + step[0], p.hour + step[1]);
    clearTimeout(later);
    later = setTimeout(done, 700);
  });
}

grid.addEventListener("click", (event) => {
  if (event.target !== grid || Math.max(rows.size, events.size) >= MOST) return;
  const box = grid.getBoundingClientRect();
  const uid = crypto.randomUUID?.().toUpperCase() ?? String(Date.now());
  const e = appear(`${HOME}${uid}.ics`);
  Object.assign(e, { title: someone(), start: at(0, 8), end: at(0, 12) });
  shift(e, Math.floor((event.clientX - box.left) / box.width * 5), FIRST + Math.floor((event.clientY - box.top) / box.height * (LAST - FIRST)));
  e.now = undefined;
  change(e, "PUT", `New shift: ${e.title}, ${when(e.start)}.`);
});

/* ---------- Where everything is, and the ribbons in between ---------- */

let boxes = { rows: new Map() }, frame, last;

/** Gives every event its place. Shifts at the same time share the day's width. */
function arrange() {
  const list = [...events.values()].sort((a, b) => a.start - b.start || a.href.localeCompare(b.href));
  for (const e of list) {
    const together = list.filter((o) => o.start < e.end && o.end > e.start);
    const s = place(e.start), t = place(e.end).hour, share = 1 / together.length;
    e.goal = [(s.day + together.indexOf(e) * share) / 5, (s.hour - FIRST) / (LAST - FIRST), share / 5, (t - s.hour) / (LAST - FIRST)];
    const label = document.createElement("b"), hours = document.createElement("span");
    label.textContent = e.title;
    hours.textContent = `${s.hour}–${t}`;
    e.grip.replaceChildren(label, hours);
    e.grip.setAttribute("aria-label", `${e.title}, ${when(e.start)} to ${clock(t)}. Arrow keys move it.`);
    e.drop.setAttribute("aria-label", `Delete ${e.title}’s shift`);
  }
  frame ??= requestAnimationFrame(draw);
}

function measure() {
  const stage = $("stage").getBoundingClientRect();
  const inside = (r) => ({ x: r.left - stage.left, y: r.top - stage.top, w: r.width, h: r.height });
  boxes = { grid: inside(grid.getBoundingClientRect()), rows: new Map([...document.querySelectorAll(".row")].map((r) => [r.dataset.id, inside(r.getBoundingClientRect())])) };
  frame ??= requestAnimationFrame(draw);
}

function draw(now) {
  frame = undefined;
  const step = calm.matches ? 1 : 1 - Math.exp(-Math.min(50, now - (last ?? now - 16)) / 65);
  const paths = [];
  let moving = false;
  for (const e of events.values()) {
    if (!e.goal) continue;
    e.now = e.now?.map((v, i) => {
      const d = e.goal[i] - v;
      if (Math.abs(d) < .0005) return e.goal[i];
      moving = true;
      return v + d * step;
    }) ?? [...e.goal];
    const { x, y, w, h } = boxes.grid, [l, t, ew, eh] = e.now;
    const box = { x: l * w + 3, y: t * h, w: ew * w - 5, h: eh * h - 3 };
    e.el.style.transform = `translate(${box.x}px, ${box.y}px)`;
    e.el.style.width = `${box.w}px`;
    e.el.style.height = `${box.h}px`;
    const row = boxes.rows.get(e.id);
    if (row) paths.push(`<path fill="var(${colors.get(e.id)})" d="${ribbon(row, { ...box, x: box.x + x, y: box.y + y }, narrow.matches ? y : x)}"/>`);
  }
  $("ribbons").innerHTML = paths.join("");
  last = moving ? now : undefined;
  if (moving) frame = requestAnimationFrame(draw);
}

/** A band from `a` to `b`, sideways or down, that has turned by the time it reaches `edge`. */
function ribbon(a, b, edge) {
  if (narrow.matches) {
    const y = a.y + a.h, m = (y + edge) / 2;
    return `M${a.x} ${y}C${a.x} ${m} ${b.x} ${m} ${b.x} ${b.y}H${b.x + b.w}C${b.x + b.w} ${m} ${a.x + a.w} ${m} ${a.x + a.w} ${y}Z`;
  }
  const x = a.x + a.w, m = (x + edge) / 2;
  return `M${x} ${a.y}C${m} ${a.y} ${m} ${b.y} ${b.x} ${b.y}V${b.y + b.h}C${m} ${b.y + b.h} ${m} ${a.y + a.h} ${x} ${a.y + a.h}Z`;
}

function threads() {
  const base = $("pairs").getBoundingClientRect();
  const inside = (r) => ({ x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height });
  const code = [...$("pairs").querySelectorAll(".fn")];
  $("threads").innerHTML = [...$("pairs").querySelectorAll(".ask")].map((ask, i) => {
    const b = inside(code[i].getBoundingClientRect());
    return narrow.matches ? "" : `<path fill="${ask.style.getPropertyValue("--c")}" d="${ribbon(inside(ask.getBoundingClientRect()), b, b.x)}"/>`;
  }).join("");
}

const observer = new ResizeObserver(() => (measure(), threads()));
[$("stage"), $("table"), grid, $("pairs")].forEach((el) => observer.observe(el));

$("copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText([...$("pairs").querySelectorAll("pre")].map((p) => p.textContent).join("\n"));
  $("copy").textContent = "Copied";
  setTimeout(() => ($("copy").textContent = "Copy the code"), 1600);
});

table();
turn(async () => {
  await sync();
  tell("This is the café. What’s in my Shifts calendar?", "events");
});
