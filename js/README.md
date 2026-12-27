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
    save: (user, calendar, { id, title, start, end, repeats }) =>
      repeats ? false : sql`INSERT INTO shifts VALUES (${id}, ${title}, ${start}, ${end})
                            ON CONFLICT (id) DO UPDATE SET title = ${title}, starts_at = ${start}, ends_at = ${end}`,
    delete: (user, calendar, id) => sql`DELETE FROM shifts WHERE id = ${id}`,
  }),
};
```

That's a calendar for one person. With several, every query needs the `user`, and an upsert mustn't touch a row that
belongs to somebody else:

```js
save: async (user, calendar, { id, title, start, end, repeats }) =>
  !repeats && (await sql`INSERT INTO shifts (id, user_id, title, starts_at, ends_at) VALUES (${id}, ${user}, ${title}, ${start}, ${end})
                         ON CONFLICT (id) DO UPDATE SET title = ${title}, starts_at = ${start}, ends_at = ${end}
                         WHERE shifts.user_id = ${user} RETURNING id`).length > 0,
```

`start` and `end` are `Date` objects. That's right for Postgres; for SQLite, store `start.toISOString()`.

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

## On somebody's phone

Calendar apps sign in with a user name and a password, nothing newer. People needn't see either: let them sign in to your
app the way they always do, and give each device a password that you make up. You can take one back without touching the
others.

```js
import { appleProfile, davx5Setup } from "hemocal";

const hash = async (key) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))));

// In caldav(): a password is right if one of the user's devices has it.
login: async (user, key) => (await sql`SELECT 1 FROM devices WHERE user_id = ${user} AND hash = ${await hash(key)}`).length > 0,

// Behind the button "Add to my iPhone", for someone who is signed in to your app. Each call adds a device:
const password = crypto.randomUUID();
await sql`INSERT INTO devices VALUES (${user}, ${await hash(password)}, 'iPhone')`;
return appleProfile({ url: "https://example.com/caldav", user, password, name: "Shifts" });
```

**iPhone, iPad and Mac:** open the address that returns `appleProfile()` in Safari. It downloads, and Settings installs it.
Apple doesn't let that be a single tap.

Unsigned, the profile brings up a warning. Pass `sign: { certificate, key }` to get rid of it, both as PEM text with an
RSA key. Any certificate works that an iPhone trusts, such as your website's or one from an Apple developer account.
Make a separate one for this, so that you can revoke it without touching your apps; people see the name on it:

```sh
openssl req -new -newkey rsa:2048 -nodes -keyout key.pem -out request.csr -subj "/CN=Profiles"
# At developer.apple.com, under Certificates, add an "Apple Distribution" one with request.csr and download it. Then:
openssl x509 -inform der -in distribution.cer > certificate.pem
curl https://www.apple.com/certificateauthority/AppleWWDRCAG3.cer | openssl x509 -inform der >> certificate.pem
```

It's good for a year. `key.pem` signs in your name, so keep it with your other secrets.

**Android** has no CalDAV of its own, so people need the app [DAVx⁵](https://www.davx5.com), 4.5.22 or newer. Link to
`davx5://setup?config=` and the encoded address that returns `davx5Setup({ url, user, password })`. DAVx⁵ fetches it
without signing in: make that address impossible to guess, and let it expire after a few minutes.

[`worker/index.js`](https://github.com/mastermakrela/hemocal/blob/main/worker/index.js) does all of it, with a list to
remove devices.

The server is written in [Blood](https://blood-lang.org) and comes as WebAssembly, without dependencies. The code is on
[GitHub](https://github.com/mastermakrela/hemocal), and so is a whole calendar server to run on Cloudflare.
