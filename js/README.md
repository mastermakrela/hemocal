# hemocal

A CalDAV server for JavaScript: your own rows show up in Apple Calendar, and when someone drags an event, your row
changes. **[Try it](https://hemocal.mastermakrela.com)** in the browser.

Working with a coding agent? Point it at [llms.txt](https://hemocal.mastermakrela.com/llms.txt): pitfalls, checks and what's left for you.

```sh
bun add hemocal
```

Three functions put your data in the calendar app. Two more let people change it there:

```js
import { caldav } from "hemocal";

export default {
  fetch: caldav({
    login: (user, password) => user === "me" && password === "secret",
    calendars: () => [{ id: "shifts", name: "Shifts", color: "#D6402B" }],
    events: () => sql`SELECT id, title, starts_at AS start, ends_at AS "end" FROM shifts`,

    // Someone added or edited one in their calendar app. Return false to refuse.
    save: (user, calendar, { id, title, start, end, repeats, allDay }) =>
      repeats || allDay ? false : sql`INSERT INTO shifts VALUES (${id}, ${title}, ${start}, ${end})
                                      ON CONFLICT (id) DO UPDATE SET title = ${title}, starts_at = ${start}, ends_at = ${end}`,
    delete: (user, calendar, id) => sql`DELETE FROM shifts WHERE id = ${id}`,
  }),
};
```

`start` and `end` are `Date` objects. That's right for Postgres; for SQLite, store `start.toISOString()`.

`caldav()` returns a function from `Request` to `Promise<Response>`, so it fits Cloudflare Workers, `Bun.serve` and
`Deno.serve` as it is. That's a calendar for one person, and the **[docs](https://hemocal.mastermakrela.com/docs)**
take it from there:

- [several people in one database](https://hemocal.mastermakrela.com/docs#in-a-database), and [repeats, alerts and guests](https://hemocal.mastermakrela.com/docs#what-an-event-is)
- [one button that adds it to an iPhone or Android phone](https://hemocal.mastermakrela.com/docs#add-it-to-a-phone), without anybody typing a server address
- [SvelteKit, Next.js, Node and other hosts](https://hemocal.mastermakrela.com/docs#where-it-runs)
- [what to do when it doesn't work](https://hemocal.mastermakrela.com/docs#when-it-doesnt-work)
- [every function and field](https://hemocal.mastermakrela.com/docs#functions)

The server is written in [Blood](https://blood-lang.org) and comes as WebAssembly, without dependencies. The code is on
[GitHub](https://github.com/mastermakrela/hemocal), and so is a whole calendar server to run on Cloudflare.
