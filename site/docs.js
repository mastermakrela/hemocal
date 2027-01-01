import { caldav } from "../js/index.js";
import { ask, file } from "./client.js";

const make = (tag, props = {}, ...children) => {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children);
  return element;
};

/* ---------- The demos: the library on one side, a calendar app on the other ---------- */

const HOME = "/cafe/shifts/";
const XML = 'xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"';
const at = (day, hour) => new Date(Date.UTC(2027, 0, 3 + day, hour)); // 1 is Monday the 4th
const QUERY = `<C:calendar-query ${XML}><prop><getetag/><C:calendar-data/></prop><C:filter><C:comp-filter name="VCALENDAR"/></C:filter></C:calendar-query>`;
const clock = (date) => date.toISOString().slice(11, 16);
const rows = () => new Map([["1", { id: "1", title: "Mira", start: at(1, 7), end: at(1, 13) }], ["2", { id: "2", title: "Ada", start: at(2, 9), end: at(2, 16) }], ["3", { id: "3", title: "Teo", start: at(3, 12), end: at(3, 19) }]]);
const login = (user, password) => user === "cafe" && password === "espresso";
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const etags = (text) => new Map([...text.matchAll(/<D:href>([^<]+)<\/D:href>.*?<D:getetag>([^<]+)</gs)].map(([, href, etag]) => [href, etag]));

/** Puts `app` into the page. Its `asks` are [label, what happens, whether it's your app that does it]. */
function demo(element, { modes, asks, start, table }) {
  let heard, state, mode = 0;
  const hear = (functions) => Object.fromEntries(Object.entries(functions).map(([name, fn]) => [name, (...args) => {
    const answer = fn(...args);
    heard.push({ name, args, answer });
    return answer;
  }]));
  const buttons = make("div", { className: "asks" });
  const code = make("ol"), said = make("p", { className: "answer" }), store = make("div", { className: "rows" }), raw = make("pre", { tabIndex: 0 });
  said.setAttribute("aria-live", "polite");
  const yours = make("div", {}, make("p", { className: "who", textContent: "Your code" }), code, said);

  const show = (happened) => {
    buttons.replaceChildren(...asks(state).map(([label, act, mine]) => make("button", { type: "button", className: mine ? "yours" : "", textContent: label, onclick: (event) => turn(act, [...buttons.children].indexOf(event.target)) })));
    code.replaceChildren(...(heard.length ? heard.map(call) : [make("li", { className: "quiet", textContent: "Nothing yet." })]));
    said.textContent = happened.said;
    raw.textContent = happened.raw;
    raw.parentElement.hidden = !happened.raw;
    if (table) store.replaceChildren(table(state));
    // It only ever grows, so that the page below doesn't jump with every question.
    yours.style.minHeight = `${yours.offsetHeight}px`;
  };
  const turn = async (act, focus) => {
    heard = [];
    show(await act(state));
    if (focus >= 0) buttons.children[focus].focus();
  };
  const begin = () => {
    state = start(mode, hear);
    turn(asks(state)[0][1]);
  };

  if (modes) element.append(make("fieldset", { className: "modes" }, make("legend", { className: "hidden", textContent: "What your code does" }), ...modes.map((label, i) => {
    const input = make("input", { type: "radio", name: element.dataset.demo, checked: i === mode, onchange: () => { mode = i; begin(); } });
    return make("label", {}, input, label);
  })));
  element.append(
    make("div", { className: "sides" },
      make("div", {}, make("p", { className: "who", textContent: "The calendar app" }), buttons),
      yours),
    store,
    make("details", {}, make("summary", { textContent: "What went over the wire" }), raw));
  begin();
}

/** One call of a function, as you'd write it. */
function call({ name, args, answer }) {
  const value = (v, deep) =>
    v instanceof Date ? v.toISOString().replace(":00.000", "") : typeof v === "string" ? JSON.stringify(v.length > 40 ? `${v.slice(0, 15)}…` : v) : v && typeof v === "object" ? `{\n${Object.entries(v).filter(([, x]) => x !== "").map(([k, x]) => `  ${k}: ${value(x)},`).join("\n")}\n}` : String(v);
  const back = Array.isArray(answer) ? count(answer.length, name === "calendars" ? "calendar" : "event") : name === "changes" ? `${answer.changed.length} changed, ${answer.removed.length} removed` : name === "event" ? "1 event" : answer === undefined ? "" : String(answer);
  return make("li", { className: `f-${name}` }, make("code", {}, make("b", { textContent: name }), `(${args.map(value).join(", ")})`), make("span", { textContent: back }));
}

const grid = (head, body) => make("table", {}, make("caption", { textContent: "Your table" }), make("thead", {}, make("tr", {}, ...head.map((h) => make("th", { scope: "col", textContent: h })))), make("tbody", {}, ...body.map((cells) => make("tr", {}, ...cells.map((c) => make("td", { textContent: c }))))));
const iso = (date) => date.toISOString().replace(":00.000", "");

const demos = {
  basics: {
    start(mode, hear) {
      const shifts = rows();
      const server = caldav(hear({
        login,
        calendars: () => [{ id: "shifts", name: "Shifts" }],
        events: () => [...shifts.values()],
        save: (user, calendar, { id, title, start, end }) => void shifts.set(id, { id, title, start, end }),
        delete: (user, calendar, id) => void shifts.delete(id),
      }));
      return { shifts, server, etags: new Map() };
    },
    asks: ({ shifts }) => {
      const mira = shifts.get("1"), early = mira.start.getUTCHours() === 7;
      const write = (row, said) => async (state) => {
        const etag = shifts.has(row.id) && state.etags.get(`${HOME}${row.id}.ics`);
        const { raw, status } = await ask(state.server, "PUT", `${HOME}${row.id}.ics`, file(row.id, row), { ...(etag && { "If-Match": etag }), "Content-Type": "text/calendar" });
        await read(state);
        return { said: status === 412 ? "No: somebody changed this shift in the meantime. Your row stays as it is, and the app loads it again." : said, raw };
      };
      /** An app reads an event again after saving it. That isn't shown, because the calls are the same as before. */
      const read = async (state) => (state.etags = etags((await ask(quiet(state), "REPORT", HOME, QUERY, { Depth: "1" })).text));
      return [
        ["Which calendars do I have?", async ({ server }) => {
          const { raw } = await ask(server, "PROPFIND", "/cafe/", `<propfind ${XML}><prop><displayname/><resourcetype/></prop></propfind>`, { Depth: "1" });
          return { said: "The app lists “Shifts” in its sidebar.", raw };
        }],
        ["What’s in Shifts?", async (state) => {
          const { raw, text } = await ask(state.server, "REPORT", HOME, QUERY, { Depth: "1" });
          state.etags = etags(text);
          return { said: `The app shows ${count(state.etags.size, "shift")}.`, raw };
        }],
        [early ? "Mira starts at ten now." : "Mira starts at seven again.", write({ ...mira, start: at(1, early ? 10 : 7), end: at(1, early ? 16 : 13) }, "Your row changed, and the app knows that it worked.")],
        shifts.has("2")
          ? ["Ada’s shift is off.", async ({ server }) => ({ said: "Your row is gone.", raw: (await ask(server, "DELETE", `${HOME}2.ics`)).raw })]
          : ["Ada can come after all.", write(rows().get("2"), "There’s a new row, with an id from the app.")],
        ["Somebody else moves Mira to noon", async (state) => {
          if (!state.etags.size) await read(state);
          shifts.set("1", { ...mira, start: at(1, 12), end: at(1, 18) });
          return { said: "The app doesn’t know yet. Let it move Mira now." };
        }, true],
      ];
    },
    table: ({ shifts }) => grid(["id", "title", "starts_at", "ends_at"], [...shifts.values()].map((r) => [r.id, r.title, iso(r.start), iso(r.end)])),
  },

  events: {
    modes: ["Keep columns", "Keep the file"],
    start(mode, hear) {
      const shifts = new Map([["1", rows().get("1")]]);
      const server = caldav(hear({
        login,
        calendars: () => [{ id: "shifts", name: "Shifts" }],
        events: () => [...shifts.values()],
        save: mode
          ? (user, calendar, { id, ics, title, start, end, allDay }) => void shifts.set(id, { id, ics, title, start, end, allDay })
          : (user, calendar, { id, title, start, end, allDay }) => void shifts.set(id, { id, title, start, end, allDay }),
      }));
      return { shifts, server, mode, has: {} };
    },
    asks: ({ has }) => {
      const edit = (name) => async (state) => {
        const want = { ...state.has, [name]: !state.has[name] };
        const extra = `${want.weekly ? "RRULE:FREQ=WEEKLY\r\n" : ""}${want.alert ? "BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Mira\r\nTRIGGER:-PT1H\r\nEND:VALARM\r\n" : ""}`;
        const { raw } = await ask(state.server, "PUT", `${HOME}1.ics`, file("1", { title: "Mira", start: at(1, want.allDay ? 0 : 7), end: want.allDay ? at(2, 0) : at(1, 13), allDay: want.allDay, extra }), { "Content-Type": "text/calendar" });
        return { raw, lost: await look(state, want) };
      };
      const look = async (state, want = {}) => {
        const { text } = await ask(quiet(state), "GET", `${HOME}1.ics`);
        state.has = { weekly: text.includes("RRULE"), alert: text.includes("VALARM"), allDay: text.includes("VALUE=DATE") };
        return [["weekly", "repeat"], ["alert", "alert"]].filter(([k]) => want[k] && !state.has[k]).map(([, word]) => word);
      };
      const tell = (name) => async (state) => {
        const { raw, lost } = await edit(name)(state);
        const shown = `Mira, ${state.has.weekly ? "every Monday" : "Monday"}${state.has.allDay ? ", all day" : " from 7 to 13"}${state.has.alert ? ", with an alert an hour before" : ""}`;
        return { raw, said: `After the next sync, the app shows: ${shown}.${lost.length ? ` The ${lost.join(" and the ")} is gone.` : ""}` };
      };
      return [
        [has.weekly ? "Only this Monday." : "Every Monday, please.", tell("weekly")],
        [has.alert ? "No alert, thanks." : "Remind me an hour before.", tell("alert")],
        [has.allDay ? "From seven to one again." : "Make it all day.", tell("allDay")],
      ];
    },
    table: ({ shifts, mode }) => grid(["id", "title", "starts_at", "all_day", ...(mode ? ["ics"] : [])], [...shifts.values()].map((r) => [r.id, r.title, iso(r.start), String(Boolean(r.allDay)), ...(mode ? [r.ics ? `${r.ics.slice(0, 15)}… (${r.ics.length} bytes)` : "NULL"] : [])])),
  },

  sync: {
    modes: ["Nothing extra", "A version", "A version and changes"],
    start(mode, hear) {
      const shifts = rows(), log = new Map();
      let version = 1;
      const server = caldav(hear({
        login,
        calendars: () => [{ id: "shifts", name: "Shifts", ...(mode && { version }) }],
        events: () => [...shifts.values()],
        ...(mode === 2 && {
          event: (user, calendar, id) => shifts.get(id),
          changes: (user, calendar, since) => {
            const ids = [...log].filter(([, v]) => v > since).map(([id]) => id);
            return { changed: ids.filter((id) => shifts.has(id)), removed: ids.filter((id) => !shifts.has(id)) };
          },
        }),
      }));
      return { shifts, server, change: (id, row) => { row ? shifts.set(id, row) : shifts.delete(id); log.set(id, ++version); } };
    },
    asks: ({ shifts }) => {
      const mira = shifts.get("1"), early = mira.start.getUTCHours() === 7;
      const yours = (id, row) => (state) => {
        state.change(id, row);
        return { said: "The app doesn’t know yet. It finds out the next time it asks." };
      };
      return [
        ["Anything new?", async (state) => {
          const look = await ask(state.server, "PROPFIND", HOME, `<propfind ${XML}><prop><sync-token/></prop></propfind>`, { Depth: "0" });
          const token = look.text.match(/sync-token>([^<]+)</)[1];
          if (token === state.token) return { said: "No. The app is up to date.", raw: look.raw };
          const report = (since) => ask(state.server, "REPORT", HOME, `<sync-collection ${XML}><sync-token>${since}</sync-token><sync-level>1</sync-level><prop><getetag/><C:calendar-data/></prop></sync-collection>`);
          const raw = [look.raw];
          let news, since = state.token ?? "";
          raw.push((news = await report(since)).raw);
          // Without `changes` the server can't tell, and the app starts over.
          const over = since && news.status !== 207;
          if (over) raw.push((news = await report("")).raw);
          state.token = token;
          const sent = news.text.split("calendar-data>BEGIN").length - 1, gone = news.text.split("404 Not Found").length - 1;
          const said = !since ? `The app is new here, so it gets ${count(sent, "event")}.` : over ? `Yes, but not what. The app loads everything again: ${count(sent, "event")}.` : `Yes. The app gets only ${[sent && count(sent, "event"), gone && count(gone, "deletion")].filter(Boolean).join(" and ")}.`;
          return { said, raw: raw.join("\n\n\n") };
        }],
        [early ? "Your app moves Mira to ten" : "Your app moves Mira to seven", yours("1", { ...mira, start: at(1, early ? 10 : 7), end: at(1, early ? 16 : 13) }), true],
        shifts.has("2") ? ["Your app deletes Ada’s shift", yours("2"), true] : ["Your app brings Ada back", yours("2", rows().get("2")), true],
      ];
    },
  },
};
/** The same data without anybody listening, for a look that isn't part of the story. */
const quiet = ({ shifts }) => caldav({ login, calendars: () => [{ id: "shifts", name: "Shifts" }], events: () => [...shifts.values()] });

for (const element of document.querySelectorAll(".demo")) demo(element, demos[element.dataset.demo]);

/* ---------- The page around them ---------- */

const contents = document.querySelector(".contents");
const narrow = matchMedia("(max-width: 60rem)");
const fold = () => (contents.open = !narrow.matches);
narrow.addEventListener("change", fold);
fold();
contents.addEventListener("click", (event) => { if (event.target.closest("a")) fold(); });

const links = new Map([...contents.querySelectorAll("a")].map((a) => [a.hash.slice(1), a]));
let reading, ended;
const mark = () => {
  const current = ended ? [...links.keys()].at(-1) : reading;
  for (const [id, a] of links) id === current ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current");
  links.get(current)?.scrollIntoView({ block: "nearest" });
};
const observer = new IntersectionObserver((entries) => {
  reading = entries.findLast((e) => e.isIntersecting)?.target.id ?? reading;
  mark();
}, { rootMargin: "-25% 0px -74%" });
document.querySelectorAll("main section").forEach((section) => observer.observe(section));
// The last section is too short to ever reach that line.
new IntersectionObserver(([entry]) => { ended = entry.isIntersecting; mark(); }, { threshold: 0.9 }).observe(document.querySelector("footer"));

const status = document.getElementById("status");
const copy = async (button, target) => {
  let message = "Copied";
  await navigator.clipboard.writeText(target.innerText.trim()).catch(() => (message = "Copy failed"));
  const label = button.firstChild, before = "Copy";
  label.data = status.textContent = message;
  clearTimeout(button.timer);
  button.timer = setTimeout(() => { label.data = before; status.textContent = ""; }, 1600);
};
if ("CommandEvent" in window) document.addEventListener("command", (event) => { if (event.command === "--copy") copy(event.source, event.target); }, true);
else document.addEventListener("click", (event) => {
  const button = event.target.closest("button[command='--copy']");
  if (button) copy(button, document.getElementById(button.getAttribute("commandfor")));
});
