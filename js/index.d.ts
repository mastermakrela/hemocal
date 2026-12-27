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
  shares?: { user: string; write?: boolean; name?: string; color?: string; description?: string; order?: string; transparent?: boolean }[];
}

/** Someone who can sign in, invite others and be invited. */
export interface Person {
  /** The user name they sign in with. */
  id: string;
  name: string;
  emails?: string[];
  kind?: "INDIVIDUAL" | "GROUP" | "RESOURCE" | "ROOM";
}

/** Where your calendars come from. `user` is the calendar's owner, and may do what is being asked. */
export interface Calendars {
  login(user: string, password: string): Awaitable<boolean>;
  calendars(user: string): Awaitable<Calendar[]>;
  events(user: string, calendar: string): Awaitable<(EventFields | EventFile)[]>;
  /**
   * Creates the event or replaces the one with the same `id`. Return `false` to refuse.
   *
   * If the event changed since the app last read it, the app is told and `save` isn't called. Two saves of
   * one event in the very same moment can both get here, though, and then the last one counts.
   */
  save?(user: string, calendar: string, event: SavedEvent): Awaitable<void | boolean>;
  /** Return `false` to refuse. */
  delete?(user: string, calendar: string, id: string): Awaitable<void | boolean>;

  /** One event, when that's cheaper to find than all of them. */
  event?(user: string, calendar: string, id: string): Awaitable<EventFields | EventFile | null | undefined>;
  /** The ids that changed after `version`, or null if you can't tell: the app then reloads the calendar. */
  changes?(user: string, calendar: string, version: string): Awaitable<{ changed: (string | number)[]; removed: (string | number)[] } | null>;
  /** Creates a calendar or updates the one with the same `id`. Return `false` to refuse. */
  saveCalendar?(user: string, calendar: Calendar): Awaitable<void | boolean>;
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
