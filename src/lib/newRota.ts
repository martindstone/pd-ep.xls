// "Start a new rota": fill the empty workbook (public/blank-template.xlsx, made by
// build_template.py --blank) from a few choices. Only input cells are written, so every formula,
// dropdown and check in the template keeps working, and the result is an ordinary rota workbook
// the user can go on editing in Excel.
//
// The choices mirror the workbook: a level is one or more shifts (groups of people with their own
// hours, days and time zone). Presets give common shapes (24/7, follow the sun, day and night,
// alternate weeks...) as a starting point; every shift can then be changed.
import { DateTime } from 'luxon';
import { type PDUser, STAKEHOLDER_ROLES } from './rota';
import { type Day, dayOf, dayParts, isValidZone, weekday } from './time';
import { type Workbook, cellValue, columnOf, readTab, setCell, sheet } from './workbook';

export type Mode = 'together' | 'take turns';
export type Handoff = 'daily' | 'weekly' | 'fortnightly';
/** Which weeks of a two-week cycle the shift runs: every week, or only week 1 or week 2. */
export type Weeks = 'every' | 'week1' | 'week2';

export interface ShiftSpec {
  /** Short name, e.g. APAC; the workbook's shift_id is "<level>-<name>". */
  name: string;
  timeZone: string;
  /** Local "HH:MM". The same start and end means a 24-hour shift. End before start runs overnight. */
  start: string;
  end: string;
  /** 0 = Monday ... 6 = Sunday: the days the shift starts on. */
  days: number[];
  weeks: Weeks;
  mode: Mode;
  /** Only for take turns: how often the next person takes over. */
  handoff: Handoff;
  /** In hand-off order for take turns. */
  people: PDUser[];
}

export interface LevelSpec {
  name: string;
  shifts: ShiftSpec[];
}

export interface NewRotaSpec {
  name: string;
  levels: LevelSpec[];
}

// Template sizes (build_template.py MAX_*).
export const MAX_LEVELS = 10;
export const MAX_PEOPLE = 60;
export const MAX_SHIFTS = 40;
export const MAX_PATTERNS = 20;
export const MAX_USERS = 3000;
const MAX_TZ = 49;

export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
export const WEEKDAYS = [0, 1, 2, 3, 4];
export const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// ---- presets --------------------------------------------------------------------------------

export type Preset = 'one-team' | 'follow-sun' | 'day-night' | 'alternate-weeks' | 'weekday-weekend' | 'business';

export const PRESETS: { value: Preset; label: string; about: string }[] = [
  { value: 'one-team', label: '24/7, one team', about: 'One shift round the clock; people take turns, handing over at 09:00.' },
  { value: 'follow-sun', label: 'Follow the sun (3 × 8 h)', about: 'APAC (Singapore), EMEA (London) and AMER (New York) each cover 8 hours of the day in their own working hours. While London and New York are on summer time (March to October/November), 23:00–00:00 UTC has nobody on: adjust the hours if that matters.' },
  { value: 'day-night', label: 'Day and night (2 × 12 h)', about: 'A day team 08:00–20:00 and a night team 20:00–08:00.' },
  { value: 'alternate-weeks', label: 'Two teams, alternate weeks', about: 'Team A is on call all week, then team B; everyone in the team at once. Hands over Monday 09:00.' },
  { value: 'weekday-weekend', label: 'Weekdays and weekends', about: 'One group covers Monday 09:00 to Saturday 09:00, another the weekend.' },
  { value: 'business', label: 'Business hours', about: 'Monday to Friday 09:00–17:00, everyone at once.' },
];

const shift = (name: string, timeZone: string, start: string, end: string, more: Partial<ShiftSpec> = {}): ShiftSpec => ({
  name, timeZone, start, end, days: ALL_DAYS, weeks: 'every', mode: 'take turns', handoff: 'weekly', people: [], ...more,
});

/** The shifts a preset starts a level with. tz is the zone for presets that use a single zone. */
export function presetShifts(p: Preset, tz: string): ShiftSpec[] {
  switch (p) {
    case 'one-team': return [shift('24x7', tz, '09:00', '09:00')];
    // 00-08, 08-16 and 16-24 UTC in winter. London and New York change clocks in summer, so the
    // UTC hours move by one: Check & fix then shows the hour that isn't covered.
    case 'follow-sun': return [
      shift('APAC', 'Asia/Singapore', '08:00', '16:00'),
      shift('EMEA', 'Europe/London', '08:00', '16:00'),
      shift('AMER', 'America/New_York', '11:00', '19:00'),
    ];
    case 'day-night': return [shift('DAY', tz, '08:00', '20:00'), shift('NIGHT', tz, '20:00', '08:00')];
    case 'alternate-weeks': return [
      shift('TEAM-A', tz, '09:00', '09:00', { mode: 'together', weeks: 'week1' }),
      shift('TEAM-B', tz, '09:00', '09:00', { mode: 'together', weeks: 'week2' }),
    ];
    case 'weekday-weekend': return [
      shift('WEEKDAY', tz, '09:00', '09:00', { days: WEEKDAYS }),
      shift('WEEKEND', tz, '09:00', '09:00', { days: [5, 6] }),
    ];
    case 'business': return [shift('BIZ', tz, '09:00', '17:00', { days: WEEKDAYS, mode: 'together' })];
  }
}

// ---- derived values -------------------------------------------------------------------------

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function shiftId(level: LevelSpec, s: ShiftSpec): string {
  return `${level.name.trim()}-${s.name.trim()}`;
}

/** Shifts each person works before handing over: a turn of a day, a week or two weeks. */
export function shiftsPerTurn(s: ShiftSpec): number {
  return s.handoff === 'daily' ? 1 : s.handoff === 'weekly' ? s.days.length : s.days.length * 2;
}

/** Pattern name for a set of days and weeks, e.g. DAILY, WEEKDAYS, MON-WED-FRI, DAILY-WK1. */
export function patternName(days: number[], weeks: Weeks): string {
  const d = [...days].sort();
  const key = d.join();
  const base = key === ALL_DAYS.join() ? 'DAILY' : key === WEEKDAYS.join() ? 'WEEKDAYS' : key === '5,6' ? 'WEEKENDS'
    : d.map((i) => DAY_NAMES[i].toUpperCase()).join('-');
  return weeks === 'every' ? base : `${base}-${weeks === 'week1' ? 'WK1' : 'WK2'}`;
}

export function hoursOf(s: ShiftSpec): number {
  if (!TIME.test(s.start) || !TIME.test(s.end)) return 0;
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const len = (m(s.end) - m(s.start) + 1440) % 1440;
  return (len || 1440) / 60;
}

/** One line for the shift's notes column and the form, e.g. "Mon–Fri 09:00–17:00 Europe/London, take turns, weekly hand-off". */
export function describeShift(s: ShiftSpec): string {
  const key = [...s.days].sort().join();
  const days = key === ALL_DAYS.join() ? 'Every day' : key === WEEKDAYS.join() ? 'Mon–Fri' : key === '5,6' ? 'Sat–Sun'
    : [...s.days].sort().map((i) => DAY_NAMES[i]).join(', ');
  const weeks = s.weeks === 'every' ? '' : s.weeks === 'week1' ? ', week 1 of 2' : ', week 2 of 2';
  const hours = s.start === s.end ? `24 h from ${s.start}` : `${s.start}–${s.end}`;
  const who = s.mode === 'together' ? 'everyone at once'
    : `take turns, ${s.handoff === 'daily' ? 'daily' : s.handoff === 'weekly' ? 'weekly' : 'every 2 weeks'} hand-off`;
  return `${days}${weeks}, ${hours} ${s.timeZone}, ${who}`;
}

// ---- checks ---------------------------------------------------------------------------------

/** Problems with the choices, in words for the form. Empty = ready to make the workbook. */
export function specProblems(spec: NewRotaSpec): string[] {
  const out: string[] = [];
  if (!spec.name.trim()) out.push('Give the rota a name.');
  if (!spec.levels.length) out.push('Add at least one level.');
  if (spec.levels.length > MAX_LEVELS) out.push(`At most ${MAX_LEVELS} levels.`);
  const levelNames = spec.levels.map((l) => l.name.trim());
  const ids = new Set<string>();
  spec.levels.forEach((l, i) => {
    const ln = levelNames[i] || `Level ${i + 1}`;
    if (!levelNames[i]) out.push(`Level ${i + 1} needs a name.`);
    else if (levelNames.indexOf(levelNames[i]) !== i) out.push(`Two levels are called "${ln}".`);
    if (!l.shifts.length) out.push(`${ln}: add at least one shift.`);
    l.shifts.forEach((s, j) => {
      const sn = `${ln} ${s.name.trim() || `shift ${j + 1}`}`;
      if (!s.name.trim()) out.push(`${ln}: shift ${j + 1} needs a name.`);
      const id = shiftId(l, s);
      if (s.name.trim() && ids.has(id)) out.push(`${ln}: two shifts are called "${s.name.trim()}".`);
      ids.add(id);
      if (!isValidZone(s.timeZone)) out.push(`${sn}: choose a time zone.`);
      if (!TIME.test(s.start) || !TIME.test(s.end)) out.push(`${sn}: start and end must be times like 09:00.`);
      if (!s.days.length) out.push(`${sn}: choose at least one day.`);
      if (s.mode === 'take turns' && s.weeks !== 'every') out.push(`${sn}: taking turns needs a shift that runs every week.`);
      if (!s.people.length) out.push(`${sn}: choose at least one person.`);
      const pids = s.people.map((p) => p.id);
      if (new Set(pids).size !== pids.length) out.push(`${sn}: the same person is listed twice.`);
      const noEmail = s.people.filter((p) => !p.email);
      if (noEmail.length) out.push(`${sn}: ${noEmail.map((p) => p.name).join(', ')} has no email in PagerDuty.`);
      const readOnly = s.people.filter((p) => STAKEHOLDER_ROLES.has(p.role));
      if (readOnly.length) out.push(`${sn}: ${readOnly.map((p) => p.name).join(', ')} has a read-only role and can't be on a schedule.`);
    });
  });
  const shifts = spec.levels.flatMap((l) => l.shifts);
  const rows = shifts.reduce((n, s) => n + s.people.length, 0);
  if (rows > MAX_PEOPLE) out.push(`The template has room for ${MAX_PEOPLE} people rows (one per person per shift); this needs ${rows}.`);
  if (shifts.length > MAX_SHIFTS) out.push(`The template has room for ${MAX_SHIFTS} shifts; this has ${shifts.length}.`);
  const patterns = new Set(shifts.filter((s) => s.days.length).map((s) => patternName(s.days, s.weeks)));
  if (patterns.size > MAX_PATTERNS) out.push(`The template has room for ${MAX_PATTERNS} day patterns; this needs ${patterns.size}.`);
  return out;
}

// ---- writing the workbook -------------------------------------------------------------------

/** The Monday on or before a day. */
export const LEAD_DAYS = 14;

/** People in the order to write them on 3 People so that the first chosen person is on this week
 * although the pattern started LEAD_DAYS earlier: the rotation has moved on by the turns since. */
export function rotatedForLead(s: ShiftSpec): PDUser[] {
  const n = s.people.length;
  if (s.mode !== 'take turns' || n < 2) return s.people;
  const turns = Math.floor((s.days.length * LEAD_DAYS) / 7 / shiftsPerTurn(s));
  const k = turns % n;
  return s.people.map((_, i) => s.people[(((i - k) % n) + n) % n]);
}

export function mondayOf(day: Day): Day {
  return day - weekday(day);
}

/** Time zones on the template's Lists tab, in order. */
export function listedZones(book: Workbook): string[] {
  return readTab(book, 'Lists').map((r) => String(r['time_zone'] ?? '').trim()).filter(Boolean);
}

/** Offset (hours) the calendar uses for a zone: standard time, as on the Lists tab. */
export function standardOffset(tz: string, year: number): number {
  const jan = DateTime.fromObject({ year, month: 1, day: 15 }, { zone: tz }).offset;
  const jul = DateTime.fromObject({ year, month: 7, day: 15 }, { zone: tz }).offset;
  return Math.min(jan, jul) / 60;
}

const timeOfDay = (hhmm: string) => new Date(Date.UTC(1899, 11, 30, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3)))); // saved as a fraction of a day
const dateOf = (day: Day) => {
  const p = dayParts(day);
  return new Date(Date.UTC(p.year, p.month - 1, p.day));
};

export interface FillContext {
  /** Every PagerDuty user, for the Users tab. */
  users: PDUser[];
  /** Account subdomain, for the "users refreshed" stamp. */
  account: string;
  now: DateTime;
}

/** Writes the choices into a freshly loaded blank template. */
export function fillTemplate(book: Workbook, spec: NewRotaSpec, ctx: FillContext): void {
  const problems = specProblems(spec);
  if (problems.length) throw new Error(problems.join(' '));
  if (ctx.users.length > MAX_USERS) throw new Error(`The template has room for ${MAX_USERS} PagerDuty users; this account has ${ctx.users.length}.`);
  // The user's own date: on Monday morning in Tokyo it is still Sunday in UTC.
  const today = dayOf(ctx.now.year, ctx.now.month, ctx.now.day);
  const start = mondayOf(today);
  // Patterns start two weeks before the calendar, so shifts that began before this Monday (a
  // 24-hour shift from last Sunday, say) are there too and the calendar's first morning isn't a
  // false gap. Two weeks keeps "week 1" this week; take-turns orders are rotated to match.
  const cycleStart = start - LEAD_DAYS;
  const levels = spec.levels.map((l) => ({ ...l, name: l.name.trim(), shifts: l.shifts.map((s) => ({ ...s, name: s.name.trim() })) }));
  const shifts = levels.flatMap((l) => l.shifts.map((s) => ({ level: l, s })));

  // 0 Read Me: settings.
  const readMe = sheet(book, '0 Read Me');
  readMe.getCell('B4').value = spec.name.trim();
  readMe.getCell('B5').value = dateOf(start);
  readMe.getCell('B6').value = `${ctx.now.toFormat('yyyy-MM-dd HH:mm ZZZZ')} (${ctx.users.length} users from ${ctx.account})`;

  // Lists: the levels (column H, in escalation order) and any time zone that isn't listed.
  const lists = sheet(book, 'Lists');
  const hCol = columnOf(book, 'Lists', 'level'), mCol = hCol + 1;
  const defaults = new Map<string, string>();
  for (let i = 0; i < MAX_LEVELS; i++) {
    const n = cellValue(lists.getCell(2 + i, hCol).value), m = cellValue(lists.getCell(2 + i, mCol).value);
    if (n) defaults.set(String(n), m ? String(m) : '');
  }
  for (let i = 0; i < MAX_LEVELS; i++) {
    const l = levels[i];
    lists.getCell(2 + i, hCol).value = l ? l.name : null;
    lists.getCell(2 + i, mCol).value = l ? (defaults.get(l.name) ?? `Escalation step ${i + 1}`) : null;
  }
  const zCol = columnOf(book, 'Lists', 'time_zone');
  const year = dayParts(today).year;
  for (const tz of new Set(shifts.map((x) => x.s.timeZone))) {
    if (listedZones(book).includes(tz)) continue;
    let r = 2;
    while (r <= MAX_TZ + 1 && cellValue(lists.getCell(r, zCol).value)) r++;
    if (r > MAX_TZ + 1) throw new Error('The Lists tab has no room for another time zone.');
    const dst = DateTime.fromObject({ year, month: 1, day: 15 }, { zone: tz }).offset
      !== DateTime.fromObject({ year, month: 7, day: 15 }, { zone: tz }).offset;
    lists.getCell(r, zCol).value = tz;
    lists.getCell(r, zCol + 1).value = standardOffset(tz, year);
    lists.getCell(r, zCol + 2).value = dst
      ? 'Added by Rota Builder. Observes DST: calendar view uses standard time; PagerDuty applies real DST'
      : 'Added by Rota Builder. No DST';
  }

  // 2 Patterns: one per distinct set of days and weeks, cycles starting this week.
  const patterns = new Map<string, ShiftSpec>();
  for (const { s } of shifts) {
    const n = patternName(s.days, s.weeks);
    if (!patterns.has(n)) patterns.set(n, s);
  }
  [...patterns].forEach(([name, s], i) => {
    const r = 2 + i;
    const twoWeeks = s.weeks !== 'every';
    setCell(book, '2 Patterns', r, 'pattern', name);
    setCell(book, '2 Patterns', r, 'cycle_start', dateOf(cycleStart));
    setCell(book, '2 Patterns', r, 'cycle_weeks', twoWeeks ? 2 : 1);
    DAY_NAMES.forEach((d, j) => {
      const on = s.days.includes(j);
      setCell(book, '2 Patterns', r, `w1_${d}`, on && s.weeks !== 'week2' ? 'Y' : null);
      setCell(book, '2 Patterns', r, `w2_${d}`, twoWeeks && on && s.weeks === 'week2' ? 'Y' : null);
    });
    setCell(book, '2 Patterns', r, 'notes', twoWeeks ? `${s.weeks === 'week1' ? 'Week 1' : 'Week 2'} of a 2-week cycle` : null);
  });

  // 1 Shifts: one row per shift.
  shifts.forEach(({ level, s }, i) => {
    const r = 2 + i;
    setCell(book, '1 Shifts', r, 'shift_id', shiftId(level, s));
    setCell(book, '1 Shifts', r, 'site', s.name);
    setCell(book, '1 Shifts', r, 'time_zone', s.timeZone);
    setCell(book, '1 Shifts', r, 'start', timeOfDay(s.start));
    setCell(book, '1 Shifts', r, 'end', timeOfDay(s.end));
    setCell(book, '1 Shifts', r, 'pattern', patternName(s.days, s.weeks));
    setCell(book, '1 Shifts', r, 'mode', s.mode);
    setCell(book, '1 Shifts', r, 'shifts_per_turn', s.mode === 'take turns' ? shiftsPerTurn(s) : null);
    setCell(book, '1 Shifts', r, 'notes', describeShift(s));
  });

  // 3 People: one row per person per shift, in hand-off order.
  let r = 2;
  for (const { level, s } of shifts) {
    for (const p of rotatedForLead(s)) {
      setCell(book, '3 People', r, 'name', p.name);
      setCell(book, '3 People', r, 'email', p.email);
      setCell(book, '3 People', r, 'shift_id', shiftId(level, s));
      setCell(book, '3 People', r, 'level', level.name);
      r++;
    }
  }

  // Users: every PagerDuty user, as refresh_users.py writes them.
  const cols: [string, keyof PDUser][] = [['ID', 'id'], ['Name', 'name'], ['Email', 'email'],
    ['Contact emails', 'contactEmails'], ['Contact phones', 'phones'], ['Contact sms', 'sms'], ['Role', 'role']];
  [...ctx.users].sort((a, b) => a.name.localeCompare(b.name)).forEach((u, i) => {
    for (const [h, k] of cols) setCell(book, 'Users', 2 + i, h, u[k] ? String(u[k]) : null);
  });

  book.fileName = `${fileNameFor(spec.name)}.xlsx`;
}

export function fileNameFor(name: string): string {
  return (name.trim().replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, '_') || 'New') + '_Rota';
}
