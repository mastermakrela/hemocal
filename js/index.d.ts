type Awaitable<T> = T | Promise<T>;

/** An event from your own columns. Extra properties are ignored, so a database row will do. */
export interface EventFields {
  /** Unique in its calendar, and never changes. */
  id: string | number;
  /** The `uid` it was saved with. The default is `id`, which is what most calendar apps make it. */
  uid?: string | null;
  title?: string | null;
  /** Anything `new Date()` takes. A string without a time zone is read in the server's. */
  start: Date | string | number;
  /** When it's over. */
  end: Date | string | number;
  /** Then only the dates count, in UTC. `end` is the day after the last one. */
  allDay?: boolean | number | null;
  location?: string | null;
  notes?: string | null;
}

/** An event or reminder as the calendar file you were given, with everything in it. */
export interface EventFile {
  id: string | number;
  ics: string;
}

/** What someone saved in their calendar app. */
export interface SavedEvent {
  /** For a new event, chosen by the app. */
  id: string;
  /** The whole calendar file. Alerts, guests, links, time zones and repeats are only in here. */
  ics: string;
  /** Whether it takes place more than once. The other fields are about the first time. */
  repeats: boolean;
  /** This and the rest are missing for reminders. */
  uid?: string;
  title?: string;
  start?: Date;
  end?: Date;
  allDay?: boolean;
  location?: string;
  notes?: string;
}

export interface Calendar {
  /** Part of its address, and never changes. */
  id: string;
  name: string;
  /** `["VEVENT"]`, or `["VTODO"]` for a list in Reminders. */
  components?: string[];
  /** `#RRGGBB`. */
  color?: string | null;
  description?: string | null;
  /** The default is true without a `save` function. */
  readOnly?: boolean;
  /** Change it with every event. Without it, each poll reads all events to see whether something changed. */
  version?: string | number | null;
  /** These four come from the calendar app, through `saveCalendar`. Give them back as they were. */
  order?: string | null;
  timezone?: string | null;
  transparent?: boolean;
  shares?: Share[];
}

/** One person a calendar is shared with. */
export interface Share {
  /** Their user name. */
  user: string;
  /** Whether they may change it. */
  write?: boolean;
  /** This and the rest are what they chose for themselves. */
  name?: string;
  color?: string;
  description?: string;
  order?: string;
  transparent?: boolean;
}

/** Someone who can sign in, invite others and be invited. */
export interface Person {
  /** The user name they sign in with. */
  id: string;
  name: string;
  /** How invitations find them. */
  emails?: string[];
  /** The default is a person. Rooms can be invited too. */
  kind?: "INDIVIDUAL" | "GROUP" | "RESOURCE" | "ROOM";
}

/** Where your calendars come from. `user` is the calendar's owner, and may do what is being asked. */
export interface Calendars {
  /** Whether the password is right. Runs with every request. */
  login(user: string, password: string): Awaitable<boolean>;
  /** The user's calendars. */
  calendars(user: string): Awaitable<Calendar[]>;
  /** Everything in one calendar. */
  events(user: string, calendar: string): Awaitable<(EventFields | EventFile)[]>;
  /**
   * Creates the event or replaces the one with the same `id`. Return `false` to refuse.
   *
   * If the event changed since the app last read it, the app is told and `save` isn't called. Two saves of
   * one event in the very same moment can both get here, though, and then the last one counts.
   */
  save?(user: string, calendar: string, event: SavedEvent): Awaitable<void | boolean>;
  /** Deletes the event. Return `false` to refuse. Only called if there is a `save` too. */
  delete?(user: string, calendar: string, id: string): Awaitable<void | boolean>;

  /** One event, when that's cheaper to find than all of them. */
  event?(user: string, calendar: string, id: string): Awaitable<EventFields | EventFile | null | undefined>;
  /** The ids that changed after `version`, or null if you can't tell: the app then reloads the calendar. */
  changes?(user: string, calendar: string, version: string): Awaitable<{ changed: (string | number)[]; removed: (string | number)[] } | null>;
  /** Creates a calendar or updates the one with the same `id`. Return `false` to refuse. */
  saveCalendar?(user: string, calendar: Calendar): Awaitable<void | boolean>;
  /** Deletes the calendar and what's in it. Return `false` to refuse. */
  deleteCalendar?(user: string, calendar: string): Awaitable<void | boolean>;
  /**
   * Everyone on this server. Turns on sharing and invitations between them, for which you also need
   * `saveCalendar`, and events kept as `ics`: each person gets a calendar called `inbox`.
   */
  people?(): Awaitable<Person[]>;
  /** Sends an invitation to someone who isn't in `people`, for example by email. Return whether it's on its way. */
  send?(from: Person, to: string, ics: string): Awaitable<boolean>;
}

export interface Options {
  /** The path your server lives under, such as `/caldav`. Send `/.well-known/caldav` to it too. */
  base?: string;
  /** Shown by browsers when they ask for the password. */
  realm?: string;
}

/**
 * Makes a CalDAV server. An error in one of your functions rejects the promise, so that it reaches your
 * own error handling; calendar apps keep what they have and try again later.
 */
export function caldav(calendars: Calendars, options?: Options): (request: Request) => Promise<Response>;

/** One account on one device. */
export interface Account {
  /** Your server's https address, with its `base`. */
  url: string | URL;
  /** The `user` that `login` will get. */
  user: string;
  /** Make a new one for each device, with `crypto.randomUUID()` for example, so that you can take it back. */
  password: string;
}

/**
 * The file that adds the account to an iPhone, iPad or Mac. Open it in Safari, then install it in Settings.
 *
 * It says only which host to ask. The device finds a `base` through `/.well-known/caldav`.
 */
export function appleProfile(account: Account & {
  /** What the account is called on the device. The default is the host. */
  name?: string;
  /** Without it, the device says that the profile is "Not Signed". */
  sign?: {
    /** PEM: your certificate, then the intermediate ones that lead to an authority Apple trusts. Its name is shown. */
    certificate: string;
    /** PEM: the RSA key of the first one, as PKCS #8 (`BEGIN PRIVATE KEY`). */
    key: string;
  };
}): Promise<Response>;

/**
 * The file that adds the account to Android, through the app DAVx⁵ 4.5.22 or newer. Open it there with a link to
 * `davx5://setup?config=` and its address, encoded.
 *
 * DAVx⁵ fetches that address without signing in, so make it impossible to guess and let it expire soon.
 */
export function davx5Setup(account: Account): Response;
