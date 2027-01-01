// The calendar app's side of both pages.

/** One request, signed in as the café. `raw` is the conversation as text. */
export async function ask(server, method, path, body, headers = {}) {
  const response = await server(new Request(`https://cafe.example${path}`, { method, body, headers: { authorization: `Basic ${btoa("cafe:espresso")}`, ...headers } }));
  const text = await response.text();
  const shown = Object.entries(headers).map(([k, v]) => `${k}: ${v}\n`).join("");
  const raw = `${method} ${path}\n${shown}\n${body ? `${body.trim()}\n\n` : ""}${response.status}\n${text.replaceAll("><", ">\n<").trim()}`;
  return { status: response.status, text, raw };
}

const stamp = (date) => date.toISOString().replace(/[-:]|\.\d+/g, "");

/** The calendar file for an event. `extra` is for its repeats and alerts. */
export const file = (uid, { title, start, end, allDay, extra = "" }) => {
  const time = (name, date) => (allDay ? `${name};VALUE=DATE:${stamp(date).slice(0, 8)}` : `${name}:${stamp(date)}`);
  return `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//a small calendar app//EN\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:${stamp(new Date())}\r\n${time("DTSTART", start)}\r\n${time("DTEND", end)}\r\nSUMMARY:${title}\r\n${extra}END:VEVENT\r\nEND:VCALENDAR\r\n`;
};
