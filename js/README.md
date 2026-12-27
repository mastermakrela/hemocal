# hemocal

A CalDAV server for JavaScript: your own rows show up in Apple Calendar, and when someone drags an event, your row
changes. **[Try it](https://hemocal.mastermakrela.com)** in the browser.

It isn't on npm yet. Until then, with [Blood](https://blood-lang.org) installed,
`cd js && bun run build && bun pm pack` makes a file to install.

Three functions put your data in the calendar app. Two more let people change it there:

```js
import { caldav } from "hemocal";

export default {
  fetch: caldav({
    login: (user, password) => user === "me" && password === "secret",
    calendars: () => [{ id: "shifts", name: "Shifts", color: "#D6402B" }],
    events: () => sql`SELECT id, title, starts_at AS start, ends_at AS "end" FROM shifts`,

    // Someone added or edited one in their calendar app. Return false to refuse.
    save: (user, calendar, { id, title, start, end, repeats }) =>
      repeats ? false : sql`INSERT INTO shifts VALUES (${id}, ${title}, ${start}, ${end})
                            ON CONFLICT (id) DO UPDATE SET title = ${title}, starts_at = ${start}, ends_at = ${end}`,
    delete: (user, calendar, id) => sql`DELETE FROM shifts WHERE id = ${id}`,
  }),
};
```

`caldav()` returns a function from `Request` to `Promise<Response>`, so it fits Cloudflare Workers, `Bun.serve` and
`Deno.serve` as it is. In SvelteKit, make it with `{ base: "/caldav" }` and use it in two routes,
`caldav/[...path]/+server.js` and `.well-known/caldav/+server.js`:

```js
export const trailingSlash = "ignore"; // folders end in a slash here, and redirecting them breaks syncing
export const fallback = ({ request }) => server(request);
```

SvelteKit 3 also refuses the way calendar apps delete events (a `DELETE` without an `Origin`). The only setting
for that is `csrf: { trustedOrigins: ["*"] }`, which turns off its cross-site check for your whole app. If you
don't want that, put the calendar in a Worker of its own. SvelteKit 2 is fine as it is.

Your functions can be async. [`index.d.ts`](https://github.com/mastermakrela/hemocal/blob/main/js/index.d.ts) describes them all, including the optional ones for
sharing, invitations and faster syncing.

An `id` can be any text or number of yours. For a new event the app picks it, usually a UUID, so the column has to take text.
A few apps give the event another name inside the file; keep `uid` too if you want those to work.

**Fields or files.** An event can be your own columns, as above, or `{ id, ics }` with the calendar file from `save`.
Columns have no room for alerts, guests, links and repeats, so those are gone after an edit. If people should be able to
use them, keep `ics` as well and return that.

**Two people, one event.** If it changed since the app last read it, the app is told and `save` isn't called. That check
and your `save` are two steps, so of two saves in the very same moment the last one counts.

The server is written in [Blood](https://blood-lang.org) and comes as WebAssembly, without dependencies. The code is on
[GitHub](https://github.com/mastermakrela/hemocal), and so is a whole calendar server to run on Cloudflare.
