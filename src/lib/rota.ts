// The rota model and its checks: a port of load_rota / load_leave in build_pagerduty.py.
// Error and warning texts match the Python ones so the two can be compared in tests.
import { type CellVal, type Row, type Workbook, brokenFormulas, readTab, rotaNameCell } from './workbook';
import { type Day, type Minutes, dayFromDate, isValidZone } from './time';

export const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const STAKEHOLDER_ROLES = new Set(['read_only_user', 'read_only_limited_user']);

export interface PDUser {
  id: string;
  name: string;
  email: string;
  contactEmails: string;
  phones: string;
  sms: string;
  role: string;
}

export interface Pattern { name: string; cycleStart: Day | null; weeks: number; days: [number[], number[]] }
export interface Shift {
  id: string; tz: string; start: Minutes | null; end: Minutes | null; pattern: string;
  mode: 'together' | 'take turns' | string; shiftsPerTurn: number | null; row: number;
}
export interface Person { name: string; email: string; shift: string; level: string; userId: string | null; row: number }
export interface Leave { row: number; name: string; from: Day; to: Day; cover: Person | null; type: string }
export interface Rota {
  name: string;
  levels: string[];
  patterns: Record<string, Pattern>;
  shifts: Record<string, Shift>;
  people: Person[];
  leave: Leave[];
}
export interface LoadResult { rota: Rota; errors: string[]; warnings: string[] }

export function text(v: CellVal | undefined): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  return String(v).trim();
}

export function asTime(v: CellVal | undefined): Minutes | null {
  if (v instanceof Date) return v.getUTCHours() * 60 + v.getUTCMinutes();
  if (typeof v === 'number') return ((Math.round(v * 1440) % 1440) + 1440) % 1440;
  const s = text(v);
  if (s) {
    const [h, m] = s.split(':');
    const hh = Number(h), mm = Number(m);
    if (Number.isFinite(hh) && Number.isFinite(mm)) return hh * 60 + mm;
  }
  return null;
}

export function asDay(v: CellVal | undefined): Day | null {
  return v instanceof Date ? dayFromDate(v) : null;
}

function isWholeNumber(v: CellVal | undefined): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

export interface LoadOptions {
  /** PagerDuty users, from the live API (the app) or the Users tab (tests). */
  users: PDUser[];
  /** Today's date (UTC); leave that is over is ignored. */
  today: Day;
  /** Text for the "run a refresh" hint in warnings. */
  refreshHint?: string;
  /** The error when there are no users to match against. */
  noUsersError?: string;
}

export function loadRota(book: Workbook, opts: LoadOptions): LoadResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const rotaName = rotaNameCell(book);
  if (!rotaName) errors.push('0 Read Me: rota name (B4) is empty');

  const broken = brokenFormulas(book);
  if (Object.keys(broken).length) {
    warnings.push('broken formulas (#REF!) on ' + Object.entries(broken).map(([t, n]) => `${t} (${n} cells)`).join(', ')
      + ': a row was probably deleted. The build does not use them, but the Calendar and Coverage tabs may be wrong. '
      + `Repair: ${opts.refreshHint ?? 'python3 build_template.py --refresh <workbook>'}`);
  }

  const levels: string[] = [];
  const zonesOk = new Set<string>();
  for (const row of readTab(book, 'Lists')) {
    const lvl = text(row['level']);
    if (lvl) {
      if (levels.includes(lvl)) errors.push(`Lists row ${row._row}: level "${lvl}" is listed twice`);
      else levels.push(lvl);
    }
    if (text(row['time_zone'])) zonesOk.add(text(row['time_zone']));
  }
  if (!levels.length) errors.push('Lists: the "level" column is empty');

  const patterns: Record<string, Pattern> = {};
  for (const p of readTab(book, '2 Patterns')) {
    const name = text(p['pattern']);
    if (!name) continue;
    const where = `2 Patterns row ${p._row} (${name})`;
    if (name in patterns) errors.push(`${where}: duplicate pattern`);
    const cs = asDay(p['cycle_start']);
    const weeks = typeof p['cycle_weeks'] === 'number' ? (p['cycle_weeks'] as number) : NaN;
    if (cs === null || (((cs + 3) % 7) + 7) % 7 !== 0) errors.push(`${where}: cycle_start must be a Monday`);
    if (weeks !== 1 && weeks !== 2) errors.push(`${where}: cycle_weeks must be 1 or 2`);
    const w1 = DAY_NAMES.map((d, i) => (text(p[`w1_${d}`]).toUpperCase() === 'Y' ? i : -1)).filter((i) => i >= 0);
    const w2 = DAY_NAMES.map((d, i) => (text(p[`w2_${d}`]).toUpperCase() === 'Y' ? i : -1)).filter((i) => i >= 0);
    if (!w1.length && !(weeks === 2 && w2.length)) errors.push(`${where}: no days marked Y`);
    patterns[name] = { name, cycleStart: cs, weeks, days: [w1, weeks === 2 ? w2 : w1] };
  }

  const shifts: Record<string, Shift> = {};
  for (const s of readTab(book, '1 Shifts')) {
    const sid = text(s['shift_id']);
    if (!sid) continue;
    const where = `1 Shifts row ${s._row} (${sid})`;
    const tz = text(s['time_zone']), st = asTime(s['start']), en = asTime(s['end']), pat = text(s['pattern']);
    if (sid in shifts) errors.push(`${where}: duplicate shift_id`);
    if (!zonesOk.has(tz)) errors.push(`${where}: time zone "${tz}" is not on the Lists tab`);
    else if (!isValidZone(tz)) errors.push(`${where}: "${tz}" is not a valid IANA time zone`);
    if (st === null || en === null) errors.push(`${where}: start/end missing`);
    if (!(pat in patterns)) errors.push(`${where}: unknown pattern "${pat}"`);
    const mode = text(s['mode']).toLowerCase() || 'together';
    let spt: number | null = null;
    if (mode !== 'together' && mode !== 'take turns') {
      errors.push(`${where}: mode must be "together" or "take turns"`);
    } else if (mode === 'take turns') {
      const raw = s['shifts_per_turn'];
      spt = isWholeNumber(raw) ? raw : null;
      if (!spt || spt < 1) errors.push(`${where}: "take turns" needs shifts_per_turn (a whole number, 1 or more)`);
      if (pat in patterns && patterns[pat].weeks !== 1) {
        errors.push(`${where}: "take turns" needs a 1-week pattern (${pat} is 2 weeks)`);
      }
    }
    shifts[sid] = { id: sid, tz, start: st, end: en, pattern: pat, mode, shiftsPerTurn: spt, row: s._row };
  }

  const byEmail = new Map<string, PDUser>();
  for (const u of opts.users) if (u.email) byEmail.set(u.email.toLowerCase(), u);
  if (!byEmail.size) errors.push(opts.noUsersError ?? 'Users tab is empty: run refresh_users.py first');

  const rawPeople = readTab(book, '3 People').filter((p) => text(p['name']));
  const emailsOf = new Map<string, Set<string>>();
  const namesOf = new Map<string, Set<string>>();
  for (const p of rawPeople) {
    const n = text(p['name']), e = text(p['email']).toLowerCase();
    if (!emailsOf.has(n)) emailsOf.set(n, new Set());
    emailsOf.get(n)!.add(e);
    if (e) {
      if (!namesOf.has(e)) namesOf.set(e, new Set());
      namesOf.get(e)!.add(n);
    }
  }
  const seenSlots = new Map<string, number>();
  const people: Person[] = [];
  for (const p of rawPeople) {
    const name = text(p['name']), email = text(p['email']);
    const where = `3 People row ${p._row} (${name})`;
    const sid = text(p['shift_id']), level = text(p['level']);
    if (emailsOf.get(name)!.size > 1) errors.push(`${where}: ${name} has different emails on different rows`);
    if (email && namesOf.get(email.toLowerCase())!.size > 1) {
      errors.push(`${where}: ${email} is used by different names: ` + [...namesOf.get(email.toLowerCase())!].sort().join(', '));
    }
    const slot = JSON.stringify([name, sid, level]);
    if (seenSlots.has(slot)) errors.push(`${where}: same shift and level as row ${seenSlots.get(slot)}`);
    if (!seenSlots.has(slot)) seenSlots.set(slot, p._row);
    if (!(sid in shifts)) errors.push(`${where}: unknown shift "${sid}"`);
    if (!levels.includes(level)) errors.push(`${where}: level "${level}" is not on the Lists tab`);
    const user = email ? byEmail.get(email.toLowerCase()) : undefined;
    if (!email) errors.push(`${where}: email missing`);
    else if (!user) errors.push(`${where}: ${email} not in PagerDuty (Users tab)`);
    else if (!(user.phones || user.sms)) warnings.push(`${where}: ${user.id} has no phone/SMS contact`);
    people.push({ name, email, shift: sid, level, userId: user ? user.id : null, row: p._row });
  }

  const firstRow = new Map<string, Person>();
  for (const p of people) if (!firstRow.has(p.name)) firstRow.set(p.name, p);
  const { leave, examples } = loadLeave(readTab(book, '4 Leave'), firstRow, errors, opts.today);
  if (examples) warnings.push(`4 Leave: ${examples} row(s) marked EXAMPLE in notes ignored; delete them`);

  return { rota: { name: rotaName, levels, patterns, shifts, people, leave }, errors, warnings };
}

function loadLeave(rows: Row[], peopleByName: Map<string, Person>, errors: string[], today: Day) {
  const out: Leave[] = [];
  let examples = 0;
  for (const l of rows) {
    const name = text(l['name']);
    if (!name) continue;
    if (text(l['notes']).toUpperCase().startsWith('EXAMPLE')) {
      examples++;
      continue;
    }
    const where = `4 Leave row ${l._row} (${name})`;
    const frm = asDay(l['from']), to = asDay(l['to']), cover = text(l['cover_by']);
    const p = peopleByName.get(name);
    if (!p) { errors.push(`${where}: name not on 3 People`); continue; }
    if (frm === null || to === null) { errors.push(`${where}: from/to dates missing`); continue; }
    if (to < frm) { errors.push(`${where}: "to" is before "from"`); continue; }
    let c: Person | null = null;
    if (cover) {
      c = peopleByName.get(cover) ?? null;
      if (!c) { errors.push(`${where}: cover_by "${cover}" not on 3 People`); continue; }
      if (c === p) { errors.push(`${where}: cover_by is the same person`); continue; }
    }
    if (to < today - 1) continue; // over
    for (const o of out) {
      if (o.name === name && o.from <= to && frm <= o.to) errors.push(`${where}: overlaps 4 Leave row ${o.row} for the same person`);
    }
    out.push({ row: l._row, name, from: frm, to, cover: c, type: text(l['type']) });
  }
  return { leave: out, examples };
}

/** Users from the workbook's Users tab (as written by refresh_users.py). */
export function usersFromTab(book: Workbook): PDUser[] {
  return readTab(book, 'Users').filter((u) => text(u['ID'])).map((u) => ({
    id: text(u['ID']), name: text(u['Name']), email: text(u['Email']), contactEmails: text(u['Contact emails']),
    phones: text(u['Contact phones']), sms: text(u['Contact sms']), role: text(u['Role']),
  }));
}
