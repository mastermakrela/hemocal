# hemocal

**[hemocal.mastermakrela.com](https://hemocal.mastermakrela.com)** has a calendar you can try, and the
**[docs](https://hemocal.mastermakrela.com/docs)** for JavaScript.

A CalDAV server library in [Blood](https://blood-lang.org). Your calendars show up in Apple Calendar
and your lists in Reminders. You write where they come from; the library speaks the protocol, including repeating
events, sharing, invitations and free/busy.

- `caldav/` is the library: one function, request in, response out, no I/O.
- `js/` is the same library for JavaScript, compiled to WebAssembly.
- `site/` is the website. `(cd js && bun run build) && bun site/build.js` puts it into `site/dist`. The docs are
  written in `site/docs.md`, and `bun test` runs their examples.
- `worker/` runs it on Cloudflare Workers and keeps the calendars in a Durable Object. It also has a web page
  that shows the calendars and every change as it arrives.

## In JavaScript

```sh
bun add hemocal
```

The [docs](https://hemocal.mastermakrela.com/docs) go from a first calendar to one on somebody's phone.

## In Blood

```sh
blood pkg add github:mastermakrela/hemocal@v0.1.0 --path caldav
```

Write a layer for `caldav.Calendars`. Five operations are required:

```blood
layer app.Bins: caldav.Calendars {
    fn login(user: str, password: str) -> bool { user == "me" && password == "secret" }

    fn calendars(_user: str) -> Vec<caldav.Calendar> {
        [caldav.Calendar { id: "bins", name: "Bins", color: "#2E7D32", read_only: true }]
    }

    fn events(_user: str, _calendar: str) -> Vec<caldav.Event> {
        [caldav.Entry { uid: "paper-1", title: "Paper", start: 1_798_156_800, end: 1_798_243_200, all_day: true }.to_event()]
    }

    // Called when someone edits in Calendar. `fail caldav.Refused {}` says no.
    fn save(_user: str, _calendar: str, _event: caldav.Event) fails { caldav.Refused } { fail caldav.Refused {} }
    fn delete(_user: str, _calendar: str, _name: str) fails { caldav.Refused } { fail caldav.Refused {} }
}
```

Then answer requests with it:

```blood
provide { app.Bins } {
    let response = caldav.handle(request, caldav.Options { now: unix_seconds })
}
```

Override more operations when you need them; `calendars.blood` documents each one:

| Operation | What you get |
|---|---|
| `event`, `changes` | faster lookups and incremental sync |
| `save_calendar`, `delete_calendar` | adding, renaming, recoloring and deleting calendars |
| `people` | several people who share calendars, invite each other and see when others are busy |
| `shared` | a faster way to find what others share with someone |
| `send` | invitations to people outside your server, for example by email |

A calendar with `components: ["VTODO"]` is a list in Reminders.
`worker/worker.blood` keeps it all in SQLite. It leaves out `shared` and `send`.

## Run it

```sh
cd worker
cat > .dev.vars <<'EOF'
CALDAV_USERS='[{"id":"me","password":"secret","name":"Me","emails":["me@example.com"]}]'
JURISDICTION=
EOF
bunx wrangler dev
```

Each person in `CALDAV_USERS` starts with one calendar and one list of reminders. To deploy, run
`bunx wrangler deploy`, then `bunx wrangler secret put CALDAV_USERS` with the same JSON. Nobody can sign in until it's set.
The calendars are stored in the EU; `JURISDICTION` in `wrangler.jsonc` can't be changed after the first request.

Open the server's address in a browser and sign in to see the web page. `worker/page.html` is a CalDAV client itself:
it needs nothing from the server that Calendar doesn't use, and asks for changes every 2 seconds while it's visible.

To add a device, open the page on it and press the button at the top. It gets a password of its own, so you can remove
it under Devices without touching the others. That takes the password from `CALDAV_USERS`; a device's own can't do it.

- **iPhone, iPad and Mac** download a profile with the login in it. Use Safari on iPhone and iPad, then install it in
  Settings. iOS warns that it isn't signed, unless you give the Worker a
  [certificate](https://hemocal.mastermakrela.com/docs#sign-the-profile): `bunx wrangler secret put PROFILE_CERTIFICATE < certificate.pem`, and
  `PROFILE_KEY < key.pem`.
- **Android** opens the app [DAVx⁵](https://www.davx5.com), or its page in the Play Store. Create the account and turn on
  the calendar there; it then shows up in the phone's own calendar app.

By hand on a Mac, in Calendar, choose Add Account, Other CalDAV Account, Manual, and enter the server's `https://`
address. Turn on Reminders for the account in System Settings, Internet Accounts.
**It has to be https**: over plain http macOS never sends the password and says it can't verify the account.

`blood test` runs the tests, and `bun test` the ones for JavaScript and for adding devices.

## Limits

- The Worker doesn't send email, so invitations reach only the people in `CALDAV_USERS`.
  With just one person there, the server stays out of it and leaves invitations to the calendar app.
- A shared calendar appears for the other person right away, without asking them first. They can't have
  alerts of their own on its events.
- Not supported: file attachments, availability hours and WebDAV locks.
- `wrangler dev` answers 501 when an app creates a calendar (`MKCALENDAR`,
  [workerd#6877](https://github.com/cloudflare/workerd/issues/6877)). A deployed Worker gets the request and creates it.
- An event can be up to 1.9 MB in the Worker's store.

Tested with Calendar and Reminders on macOS 27.4, and with DAVx⁵ 4.5.24 on Android 16.

## License

[MIT](LICENSE). The page's fonts are under the [Open Font License](site/fonts).
