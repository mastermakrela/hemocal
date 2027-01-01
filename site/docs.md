# hemocal docs

Calendar apps read and write calendars over HTTP, with a protocol called CalDAV. hemocal speaks it for you and calls a few functions that you write. This page goes from a calendar in one file to one on somebody's phone.

<!-- Start -->

## Install

```sh
bun add hemocal   # or: npm install hemocal
```

It has no dependencies. The server inside is WebAssembly, and it runs on Cloudflare Workers, Bun, Deno and Node.

## A first calendar

This is a whole server. It keeps one shift in memory, so there's no database to set up yet:

```js server.js
import { caldav } from "hemocal";

const shifts = new Map([
  ["1", {
    id: "1", title: "Mira",
    start: "2027-01-04T07:00:00Z", end: "2027-01-04T13:00:00Z",
  }],
]);

const server = caldav({
  login: (user, password) => user === "cafe" && password === "espresso",
  calendars: (user) => [{ id: "shifts", name: "Shifts", color: "#2862F5" }],
  events: (user, calendar) => [...shifts.values()],
  save: (user, calendar, event) => {
    shifts.set(event.id, event);
  },
  delete: (user, calendar, id) => {
    shifts.delete(id);
  },
});

export default { port: 3000, fetch: server };
```

Start it with one of these. Node needs [a package and another last line](#where-it-runs).

```sh
bun server.js
deno serve --allow-read --port 3000 server.js
```

Then ask for Mira's shift the way a calendar app would:

```sh
curl -u cafe:espresso http://localhost:3000/cafe/shifts/1.ics
```

```txt
BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//caldav//blood//EN
BEGIN:VEVENT
UID:1
DTSTAMP:20270104T070000Z
DTSTART:20270104T070000Z
DTEND:20270104T130000Z
SUMMARY:Mira
END:VEVENT
END:VCALENDAR
```

Your object went in, and a calendar file came out. Each event has an address like this one: the user, the calendar's `id`, and the event's `id`.

## In a real calendar app

Apple's apps only send a password over https, so `http://localhost` won't do. A tunnel gives your server an https address for as long as it runs:

```sh
cloudflared tunnel --url http://localhost:3000
```

On a Mac, open Calendar and choose **Add Account**, **Other CalDAV Account**, **Manual**. The user name is `cafe`, the password `espresso`, and the server address is the one the tunnel printed. Move Mira's shift, and `save` runs in your terminal's server.

Anyone with the address can reach your server while the tunnel runs. Your own users won't type any of this: see [Add it to a phone](#add-it-to-a-phone).

## How it works

CalDAV is HTTP with a few more methods. A calendar is a folder, each event is an `.ics` file in it, and the app reads, writes and deletes those files. The files don't have to exist: hemocal makes them from what your functions return.

A calendar app never gets told anything. It asks, every few minutes, and each question ends up in one of your functions:

| The app wants | It sends | You hear |
|---|---|---|
| To sign in | a password with every request | `login` |
| Your calendars | `PROPFIND` | `calendars` |
| What's in one of them | `REPORT` | `events` |
| To add or change an event | `PUT` | `save` |
| To delete one | `DELETE` | `delete` |

The server below is the one from above with two more shifts, running in this page. Be the calendar app:

<div class="demo" data-demo="basics"></div>

Two things to notice. `login` comes with every request, because there are no sessions. And `events` runs around every `save` and `delete`: hemocal checks that the app has seen the latest version, and afterwards reads what you kept. If somebody else changed the event in the meantime, the app is told, and your `save` isn't called.

That check and your `save` are two steps. If two people save one event in the very same moment, the last one counts.

<!-- Your data -->

## In a database

From here on the examples use `sql`, a tagged template like the one in Bun, postgres.js or Neon. They run on Postgres and on SQLite.

```sql
CREATE TABLE shifts (
  user_id TEXT NOT NULL,
  calendar TEXT NOT NULL,
  id TEXT NOT NULL, -- for a new event the calendar app makes it up, usually a UUID
  title TEXT,
  starts_at TEXT NOT NULL, -- or TIMESTAMPTZ
  ends_at TEXT NOT NULL,
  all_day BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (user_id, calendar, id)
);
```

```js
const server = caldav({
  login, // the one from “Add it to a phone”
  calendars: () => [{ id: "shifts", name: "Shifts" }],

  events: (user, calendar) => sql`
    SELECT id, title, starts_at AS start, ends_at AS "end", all_day AS "allDay"
    FROM shifts WHERE user_id = ${user} AND calendar = ${calendar}`,

  save: async (user, calendar, { id, title, start, end, allDay }) => {
    await sql`
      INSERT INTO shifts (user_id, calendar, id, title, starts_at, ends_at, all_day)
      VALUES (${user}, ${calendar}, ${id}, ${title},
        ${start.toISOString()}, ${end.toISOString()}, ${allDay})
      ON CONFLICT (user_id, calendar, id) DO UPDATE
      SET title = excluded.title, starts_at = excluded.starts_at,
        ends_at = excluded.ends_at, all_day = excluded.all_day`;
  },

  delete: async (user, calendar, id) => {
    await sql`
      DELETE FROM shifts
      WHERE user_id = ${user} AND calendar = ${calendar} AND id = ${id}`;
  },
});
```

- **`save` is for new and changed events**, so it has to be an upsert.
- **Every query needs the user.** The app picks the `id`, and two people can have the same one, for example when one invites the other. That's why the key is all three columns. If yours is only `id`, end the upsert in `WHERE shifts.user_id = ${user} RETURNING id` and return `false` when no row comes back. Otherwise one person can overwrite another's row.
- **Extra columns are ignored**, so a `SELECT *` does no harm.
- **Times need a zone.** `"2027-01-04 07:00"` is read in the server's own zone. End it in `Z`, or return a `Date`.

## What an event is

There are two ways to keep one. Try both with the same three edits:

<div class="demo" data-demo="events"></div>

**As columns.** An event is an object with an `id`, a `start` and an `end`, and whatever else you have:

```js
events: () => [
  {
    id: 1, title: "Mira", location: "Kitchen", notes: "Has the keys",
    start: "2027-01-04T07:00:00Z", end: "2027-01-04T13:00:00Z",
  },
  // the 6th and the 7th
  { id: 2, title: "Closed", start: "2027-01-06", end: "2027-01-08", allDay: true },
],
```

`end` is when it's over, so an all-day event ends on the day after its last one. Columns have no room for repeats, alerts, guests and links. People can still add them in their app, but they're gone after the next sync.

**As a file.** `save` also gets `ics`, the whole calendar file. Keep it, give it back, and everything in it survives:

```sql
ALTER TABLE shifts ADD COLUMN ics TEXT;
```

```js
events: (user, calendar) => sql`
  SELECT id, ics, title, starts_at AS start, ends_at AS "end", all_day AS "allDay"
  FROM shifts WHERE user_id = ${user} AND calendar = ${calendar}`,

save: async (user, calendar, { id, ics, title, start, end, allDay }) => {
  await sql`
    INSERT INTO shifts (user_id, calendar, id, ics, title, starts_at, ends_at, all_day)
    VALUES (${user}, ${calendar}, ${id}, ${ics}, ${title},
      ${start.toISOString()}, ${end.toISOString()}, ${allDay})
    ON CONFLICT (user_id, calendar, id) DO UPDATE
    SET ics = excluded.ics, title = excluded.title, starts_at = excluded.starts_at,
      ends_at = excluded.ends_at, all_day = excluded.all_day`;
},
```

If a row has an `ics`, hemocal uses it and ignores the other columns. They're there for your own queries. Rows that your app makes can leave it empty. When your app changes a row, set its `ics` to `NULL`, or the calendar keeps showing the old file.

Reminders come without `title`, `start` and `end`. If you want those too, let the columns be empty and write `start?.toISOString() ?? null`.

## Saying no

Leave out `save`, and the calendar is read-only: people can't delete anything either. Leave out only `delete`, and they can add and edit. To refuse only some changes, return `false`. The app then gets a 403 and shows an error.

```js
// People may move shifts, but not add any, and not make them repeat or last all day.
save: async (user, calendar, { id, start, end, repeats, allDay }) => {
  if (repeats || allDay) return false;
  const moved = await sql`
    UPDATE shifts SET starts_at = ${start.toISOString()}, ends_at = ${end.toISOString()}
    WHERE user_id = ${user} AND calendar = ${calendar} AND id = ${id}
    RETURNING id`;
  return moved.length > 0;
},
delete: () => false,
```

Refuse `repeats` if you only keep columns. Otherwise "every Tuesday" is saved as a single Tuesday, and nobody is told.

If one of your functions throws, the error comes out of `server(request)`, where your own error handling finds it. Calendar apps keep what they have and try again later.

## Only what changed

A calendar app asks for news every few minutes. Without your help, each time means reading all the events. Ask twice and watch which functions run. Then do the same with the other two settings:

<div class="demo" data-demo="sync"></div>

A `version` is enough to answer "nothing new". It can be any number or text that's different after each change, including changes your app makes itself. With `changes`, the app also fetches only what's new.

So calendars get a table, and events remember in which version they last changed:

```sql
CREATE TABLE calendars (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  settings TEXT NOT NULL, -- JSON: the name, the color and so on
  version INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, id)
);
ALTER TABLE shifts ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shifts ADD COLUMN deleted BOOLEAN NOT NULL DEFAULT FALSE;
```

Each person needs a calendar to start with, for example when they sign up:

```js
const settings = JSON.stringify({ id: "shifts", name: "Shifts", color: "#2862F5" });
await sql`
  INSERT INTO calendars (user_id, id, settings) VALUES (${user}, 'shifts', ${settings})`;
```

Every change then counts up the calendar's version and writes it into the row, in one transaction. This is how you start one in Bun and postgres.js:

```js
/** Runs `write` with the calendar's next version. Your app's own changes need it too. */
const change = (user, calendar, write) => sql.begin(async (tx) => {
  const [{ version }] = await tx`
    UPDATE calendars SET version = version + 1
    WHERE user_id = ${user} AND id = ${calendar}
    RETURNING version`;
  await write(tx, version);
});
```

These are all the functions together. Deleted rows stay, because `changes` has to name them:

```js
calendars: async (user) => {
  const rows = await sql`SELECT settings, version FROM calendars WHERE user_id = ${user}`;
  return rows.map(({ settings, version }) => ({ ...JSON.parse(settings), version }));
},

events: (user, calendar) => sql`
  SELECT id, ics, title, starts_at AS start, ends_at AS "end", all_day AS "allDay"
  FROM shifts WHERE user_id = ${user} AND calendar = ${calendar} AND NOT deleted`,

// One of them, so that hemocal doesn't have to read them all for it.
event: async (user, calendar, id) => (await sql`
  SELECT id, ics, title, starts_at AS start, ends_at AS "end", all_day AS "allDay"
  FROM shifts
  WHERE user_id = ${user} AND calendar = ${calendar} AND id = ${id} AND NOT deleted`)[0],

changes: async (user, calendar, version) => {
  const rows = await sql`
    SELECT id, deleted FROM shifts
    WHERE user_id = ${user} AND calendar = ${calendar} AND version > ${Number(version)}`;
  return {
    changed: rows.filter((row) => !row.deleted).map((row) => row.id),
    removed: rows.filter((row) => row.deleted).map((row) => row.id),
  };
},

save: (user, calendar, { id, ics, title, start, end, allDay }) =>
  change(user, calendar, (tx, version) => tx`
    INSERT INTO shifts
      (user_id, calendar, id, ics, title, starts_at, ends_at, all_day, version)
    VALUES (${user}, ${calendar}, ${id}, ${ics}, ${title},
      ${start.toISOString()}, ${end.toISOString()}, ${allDay}, ${version})
    ON CONFLICT (user_id, calendar, id) DO UPDATE
    SET ics = excluded.ics, title = excluded.title, starts_at = excluded.starts_at,
      ends_at = excluded.ends_at, all_day = excluded.all_day,
      version = excluded.version, deleted = FALSE`),

delete: (user, calendar, id) =>
  change(user, calendar, (tx, version) => tx`
    UPDATE shifts SET deleted = TRUE, version = ${version}
    WHERE user_id = ${user} AND calendar = ${calendar} AND id = ${id}`),
```

If you clean up old deleted rows, return `null` from `changes` for versions from before that. The app then loads everything again.

## Calendars people make

With `saveCalendar` and `deleteCalendar`, people can add, rename, recolor and delete calendars in their app. They use the tables from above:

```js
saveCalendar: async (user, { version, ...settings }) => {
  await sql`
    INSERT INTO calendars (user_id, id, settings)
    VALUES (${user}, ${settings.id}, ${JSON.stringify(settings)})
    ON CONFLICT (user_id, id) DO UPDATE SET settings = excluded.settings`;
},

deleteCalendar: async (user, calendar) => {
  await sql`DELETE FROM shifts WHERE user_id = ${user} AND calendar = ${calendar}`;
  await sql`DELETE FROM calendars WHERE user_id = ${user} AND id = ${calendar}`;
},
```

The settings hold more than a name and a color: the order in the sidebar, for example, and who it's shared with. Give them all back, and you never have to look inside.

A calendar with `components: ["VTODO"]` is a list in Apple's Reminders. Keep the `ics` of reminders, because there's no column for when they're done.

## Sharing and invitations

Tell hemocal who's there, and people can share calendars, invite each other, and see when somebody is busy:

```js
people: () => [
  { id: "mira", name: "Mira Vogel", emails: ["mira@example.com"] },
  { id: "teo", name: "Teo Lind", emails: ["teo@example.com"] },
],
```

This needs `saveCalendar`, because shares are part of a calendar's settings, and events kept as `ics`, because guests are only in there. Each person also gets a calendar with the id `inbox`. It holds their invitations, so don't show it in your own app. Nobody can delete their last other calendar, because invitations need one to land in.

For guests from outside, add `send`. hemocal writes the invitation, and you put it in an email:

```js
send: async (from, to, ics) => {
  const method = ics.match(/^METHOD:(\w+)/m)[1]; // REQUEST, REPLY or CANCEL
  await mail({
    to,
    replyTo: from.emails[0],
    subject: `Invitation from ${from.name}`,
    attachments: [{
      filename: "invite.ics",
      content: ics,
      contentType: `text/calendar; method=${method}; charset=utf-8`,
    }],
  });
  return true;
},
```

`mail` stands for whatever you send email with. Return `false` if it didn't work, and hemocal tells the calendar app that the guest wasn't reached.

<!-- On phones -->

## Add it to a phone

Calendar apps want a server address, a user name and a password. Your users shouldn't have to know any of them. Let them sign in to your app as always, and give them a button that downloads a file with all three inside.

Each device gets a password of its own, made up by you. People never see it, and you can take one back without touching the others.

```sql
CREATE TABLE devices (
  hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT
);
CREATE TABLE links (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  password TEXT NOT NULL,
  expires BIGINT NOT NULL
);
```

```js devices.js
import { appleProfile, davx5Setup } from "hemocal";

const hash = async (password) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
};

/** For `login` in caldav(). */
export async function login(user, password) {
  const found = await sql`
    SELECT 1 FROM devices WHERE user_id = ${user} AND hash = ${await hash(password)}`;
  return found.length > 0;
}

/** For the button, when somebody who's signed in to your app presses it. */
export async function addDevice(user, name) {
  const token = crypto.randomUUID(), password = crypto.randomUUID();
  const expires = Date.now() + 10 * 60_000;
  await sql`
    INSERT INTO devices (hash, user_id, name)
    VALUES (${await hash(password)}, ${user}, ${name})`;
  await sql`DELETE FROM links WHERE expires < ${Date.now()}`;
  await sql`
    INSERT INTO links (token, user_id, password, expires)
    VALUES (${token}, ${user}, ${password}, ${expires})`;
  return token;
}

/** Answers /setup/<token>.mobileconfig and /setup/<token>.json, without a sign-in. */
export async function setup(token, type) {
  const [link] = await sql`
    SELECT user_id, password FROM links WHERE token = ${token} AND expires > ${Date.now()}`;
  if (!link) return new Response("This link has expired.", { status: 410 });

  const account = {
    url: "https://example.com/caldav",
    user: link.user_id,
    password: link.password,
  };
  if (type === "json") return davx5Setup(account);
  return appleProfile({ ...account, name: "Shifts" });
}
```

The link is for one device and works for ten minutes. A plain SHA-256 is fine here, because nobody can guess a random password, and `login` runs with every request.

**iPhone, iPad and Mac** need a link to the profile:

```html
<a href="/setup/TOKEN.mobileconfig">Add to my iPhone</a>
```

On an iPhone it has to be opened in Safari. Then people open **Settings**, tap **Profile Downloaded** and **Install**, within 8 minutes. Write that next to the button: Apple doesn't let it be a single tap.

**Android** has no CalDAV of its own. People need the app [DAVx⁵](https://www.davx5.com), 4.5.22 or newer, which is free on F-Droid and costs a few euros on Google Play. This link opens it with everything filled in:

```html
<a href="davx5://setup?config=https%3A%2F%2Fexample.com%2Fsetup%2FTOKEN.json">
  Add to my Android phone
</a>
```

Google Calendar then shows the events too, because DAVx⁵ puts them into the phone's own storage.

## Sign the profile

An unsigned profile works, but the iPhone warns about it. Pass a certificate to get rid of that:

```js
appleProfile({
  ...account,
  name: "Shifts",
  sign: { certificate: env.PROFILE_CERTIFICATE, key: env.PROFILE_KEY },
});
```

Both are PEM text, and the key has to be RSA. Any certificate works that an iPhone trusts, such as your website's or one from a paid Apple developer account. Make a separate one for this, so that you can revoke it without touching your apps. People see the name on it.

```sh
openssl req -new -newkey rsa:2048 -nodes -subj "/CN=Profiles" \
  -keyout key.pem -out request.csr

# At developer.apple.com, under Certificates, add an "Apple Distribution" one
# with request.csr and download it. Then:
openssl x509 -inform der -in distribution.cer > certificate.pem
curl https://www.apple.com/certificateauthority/AppleWWDRCAG3.cer |
  openssl x509 -inform der >> certificate.pem
```

It's good for a year. `key.pem` signs in your name, so keep it with your other secrets.

<!-- Hosting -->

## Where it runs

`caldav()` gives you a function from `Request` to `Promise<Response>`. Most places take that as it is.

### Cloudflare Workers

With D1, the functions need `env`, so make the server inside `fetch`:

```js worker.js
import { caldav } from "hemocal";

export default {
  fetch(request, env) {
    const sql = async (text, ...values) => {
      const { results } = await env.DB.prepare(text.join("?")).bind(...values).all();
      return results;
    };
    return caldav({
      login: (user, password) => user === "cafe" && password === env.PASSWORD,
      calendars: () => [{ id: "shifts", name: "Shifts" }],
      events: (user, calendar) => sql`
        SELECT id, title, starts_at AS start, ends_at AS "end", all_day AS "allDay"
        FROM shifts WHERE user_id = ${user} AND calendar = ${calendar}`,
    })(request);
  },
};
```

D1 has no transaction that you can read in, so [Only what changed](#only-what-changed) works differently there. Send both statements in one batch, and let the second look up the version:

```js
delete: async (user, calendar, id) => {
  await env.DB.batch([
    env.DB.prepare(`
      UPDATE calendars SET version = version + 1 WHERE user_id = ? AND id = ?`)
      .bind(user, calendar),
    env.DB.prepare(`
      UPDATE shifts SET deleted = TRUE, version =
        (SELECT version FROM calendars WHERE user_id = ?1 AND id = ?2)
      WHERE user_id = ?1 AND calendar = ?2 AND id = ?3`)
      .bind(user, calendar, id),
  ]);
},
```

### Bun, Deno and Node

```js
Bun.serve({ fetch: server });
Deno.serve(server);

// Node, after npm install @hono/node-server
import { serve } from "@hono/node-server";
serve({ port: 3000, fetch: server });
```

### Under a path

If the rest of the address is taken, give hemocal a `base`. Apps look for a server at `/.well-known/caldav`, so send that to it as well:

```js
const server = caldav({ /* your functions */ }, { base: "/caldav" });

// Hono
app.all("/caldav/*", (c) => server(c.req.raw));
app.all("/.well-known/caldav", (c) => server(c.req.raw));
```

If a middleware sends people to a login page, leave these two paths out of it.

### SvelteKit

Two routes with the same content, `caldav/[...path]/+server.js` and `.well-known/caldav/+server.js`:

```js
import { server } from "$lib/server/calendar.js"; // made with { base: "/caldav" }

// Folders end in a slash here, and redirecting them breaks syncing.
export const trailingSlash = "ignore";
export const fallback = ({ request }) => server(request);
```

SvelteKit 3 also refuses the way calendar apps delete events, a `DELETE` without an `Origin`. The only setting for that is `csrf: { trustedOrigins: ["*"] }`, which turns off its cross-site check for your whole app. If you don't want that, put the calendar in a Worker of its own. SvelteKit 2 is fine as it is.

### Next.js

Its route handlers answer 405 to `PROPFIND` and `REPORT`. Run the calendar next to it, as a Worker for example, on the same database.

## When it doesn't work

| What you see | Why |
|---|---|
| macOS says "Unable to verify account name or password" | The address is http and not https, `login` said no, or something in front of the server asks for a login of its own |
| The app can't find the server | With a `base`, `/.well-known/caldav` has to reach it too |
| An event comes back without its repeat or alert | You keep columns. See [What an event is](#what-an-event-is) |
| A change from your app takes minutes to show up | There is no push: the device has to ask. On an iPhone, **Settings** has the interval under **Fetch New Data** |
| "Event 7: undefined isn't a date" | One row without a `start` or `end` breaks the whole calendar. Leave such rows out |
| "The calendar server stopped after events" | One of your functions returned something else than [the reference](#functions) says |
| "can't pause WebAssembly" | The runtime is too old for async functions. Node 24.22, Deno 2.9.9 and Bun 1.5.0 can |
| Creating a calendar fails with 501 | The method for it is `MKCALENDAR`, and `wrangler dev` and quick tunnels don't let it through. A deployed Worker does |

Working with a coding agent? Give it [llms.txt](https://hemocal.mastermakrela.com/llms.txt). It has all of this as a checklist, with commands to test your server.

<!-- Reference -->

## Functions

What you pass to `caldav()`. Each one may return a promise. `user` is the calendar's owner.

<!-- api Calendars -->

The second argument of `caldav()` is optional:

<!-- api Options -->

## Events

What `events` and `event` return for an event kept as columns (`EventFields`). For one kept as a file (`EventFile`), it's `{ id, ics }`.

<!-- api EventFields -->

What `save` gets:

<!-- api SavedEvent -->

## Calendars and people

<!-- api Calendar -->

What's in `shares`:

<!-- api Share -->

What `people` returns:

<!-- api Person -->

## Setup files

`appleProfile(account)` returns a promise of a `Response`, `davx5Setup(account)` a `Response`. Both take an account:

<!-- api Account -->

`appleProfile` also takes a `name`, which the account has on the device, and `sign`. See [Sign the profile](#sign-the-profile).
