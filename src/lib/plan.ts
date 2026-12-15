// What PagerDuty should contain: a port of desired_state, on_duty, event_key/same_event,
// desired_overrides, expected_shifts and leave_gaps in build_pagerduty.py.
import { DateTime } from 'luxon';
import type { Leave, Person, Rota, Shift } from './rota';
import { type Day, type Minutes, floorDiv, iso, mod, parseISO, weekday, zoned, zonedPlus } from './time';

export const RRULE_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

export interface DesiredEvent {
  name: string;
  recurrence: string[];
  start: string; // UTC ISO
  end: string;
  tz: string;
  members: string[];
  memberNames: string[];
  shiftsPerTurn: number | null;
  periodDays: number;
  group: [string, string]; // level, shift
  week: number;
}

export function shiftLength(sh: Shift): Minutes {
  const len = mod((sh.end ?? 0) - (sh.start ?? 0), 1440);
  return len || 1440; // start = end means 24 hours
}

/** User ids of the (level, shift) group in 3 People order: the turn order. */
export function groupMembers(rota: Rota, level: string, sid: string): string[] {
  const out: string[] = [];
  for (const p of rota.people) {
    if (p.level === level && p.shift === sid && p.userId && !out.includes(p.userId)) out.push(p.userId);
  }
  return out;
}

/** Does this 3 People row work the shift that starts on local date `day`? Ignores leave. */
export function onDuty(rota: Rota, person: Person, day: Day): boolean {
  const sh = rota.shifts[person.shift];
  const pat = rota.patterns[sh.pattern];
  const cs = pat.cycleStart!;
  if (day < cs) return false; // PagerDuty events start at cycle_start
  const wk = mod(floorDiv(day - cs, 7), pat.weeks);
  if (!pat.days[wk].includes(weekday(day))) return false;
  if (sh.mode !== 'take turns') return true;
  const days = pat.days[0];
  const weeks = floorDiv(day - cs, 7), rest = mod(day - cs, 7);
  const n = weeks * days.length + days.filter((d) => d < rest).length; // shifts since cycle_start
  const members = groupMembers(rota, person.level, person.shift);
  if (!person.userId || !members.includes(person.userId)) return false;
  return members[mod(floorDiv(n, sh.shiftsPerTurn!), members.length)] === person.userId;
}

export function leaveOn(rota: Rota, person: Person, day: Day): Leave | null {
  return rota.leave.find((l) => l.name === person.name && l.from <= day && day <= l.to) ?? null;
}

export function desiredState(rota: Rota): Record<string, DesiredEvent[]> {
  const groups = new Map<string, { level: string; sid: string; members: Person[] }>();
  for (const p of rota.people) {
    if (!p.userId) continue;
    const k = JSON.stringify([p.level, p.shift]);
    if (!groups.has(k)) groups.set(k, { level: p.level, sid: p.shift, members: [] });
    groups.get(k)!.members.push(p);
  }
  const out: Record<string, DesiredEvent[]> = {};
  for (const lvl of rota.levels) out[lvl] = [];
  for (const { level, sid, members } of groups.values()) {
    const sh = rota.shifts[sid];
    const pat = rota.patterns[sh.pattern];
    const anchor = pat.cycleStart!;
    const length = shiftLength(sh);
    const turns = sh.mode === 'take turns';
    const ordered = groupMembers(rota, level, sid);
    for (let wk = 0; wk < pat.weeks; wk++) {
      const days = pat.days[wk];
      if (!days.length) continue;
      const firstDay = anchor + 7 * wk + Math.min(...days);
      const start = zoned(firstDay, sh.start!, sh.tz);
      const end = zonedPlus(firstDay, sh.start!, length, sh.tz);
      let rule = 'RRULE:FREQ=WEEKLY';
      if (pat.weeks === 2) rule += ';INTERVAL=2';
      rule += ';BYDAY=' + days.map((d) => RRULE_DAYS[d]).join(',') + ';WKST=MO';
      const name = `${sid} ${level}` + (pat.weeks === 2 ? ` wk${wk + 1}` : '');
      const named = members.filter((m) => m.userId).map((m) => m.name);
      out[level].push({
        name, recurrence: [rule], start: iso(start), end: iso(end), tz: sh.tz,
        members: turns ? ordered : [...ordered].sort(),
        memberNames: turns ? named : [...new Set(named)].sort(),
        shiftsPerTurn: turns ? sh.shiftsPerTurn : null,
        periodDays: 7 * pat.weeks,
        group: [level, sid], week: wk,
      });
    }
  }
  return out;
}

/** The time zone used by most people at a level (first seen wins ties, like Counter.most_common). */
export function scheduleTz(rota: Rota, level: string): string {
  const counts = new Map<string, number>();
  for (const p of rota.people) {
    if (p.level === level && p.shift in rota.shifts) {
      const tz = rota.shifts[p.shift].tz;
      counts.set(tz, (counts.get(tz) ?? 0) + 1);
    }
  }
  let best = 'UTC', n = 0;
  for (const [tz, c] of counts) if (c > n) { best = tz; n = c; }
  return best;
}

export function eventBody(ev: DesiredEvent, effectiveSince: string) {
  const members = ev.members.map((u) => ({ type: 'user_member', user_id: u }));
  return {
    name: ev.name,
    recurrence: ev.recurrence,
    start_time: { date_time: ev.start, time_zone: ev.tz },
    end_time: { date_time: ev.end, time_zone: ev.tz },
    effective_since: effectiveSince,
    assignment_strategy: ev.shiftsPerTurn
      ? { type: 'rotating_member_assignment_strategy', shifts_per_member: ev.shiftsPerTurn, members }
      : { type: 'every_member_assignment_strategy', members },
  };
}

type Key = [string, string[], string, string, string, string[], number | null | string];

export function desiredKey(ev: DesiredEvent): Key {
  return [ev.name, ev.recurrence, ev.start, ev.end, ev.tz, ev.members, ev.shiftsPerTurn];
}

/** The same identity for an event read back from PagerDuty. */
export function pdEventKey(ev: any): Key {
  const st = ev.start_time ?? {}, en = ev.end_time ?? {};
  const strat = ev.assignment_strategy ?? {};
  const members: string[] = (strat.members ?? []).map((m: any) => m.user_id);
  const norm = (s: string | undefined) => (s ? iso(parseISO(s)) : (s as any));
  const base: [string, string[], string, string, string] =
    [ev.name, ev.recurrence ?? [], norm(st.date_time), norm(en.date_time), st.time_zone];
  if (strat.type === 'every_member_assignment_strategy') return [...base, [...members].sort(), null];
  if (strat.type === 'rotating_member_assignment_strategy') return [...base, members, strat.shifts_per_member];
  return [...base, members, 'other-strategy'];
}

export const keyStr = (k: Key) => JSON.stringify(k);

/** Is PagerDuty event `have` the desired event? For "together" shifts an event starting a whole
 * number of cycles earlier or later is the same; for "take turns" the start fixes whose turn it is. */
export function sameEvent(want: DesiredEvent, have: any): boolean {
  const wk = desiredKey(want), hk = pdEventKey(have);
  if (keyStr(wk) === keyStr(hk)) return true;
  if (want.shiftsPerTurn || keyStr(wk.slice(0, 2) as any) !== keyStr(hk.slice(0, 2) as any)
    || keyStr(wk.slice(4) as any) !== keyStr(hk.slice(4) as any) || !hk[2] || !hk[3]) return false;
  const tz = want.tz;
  const ws = parseISO(wk[2]).setZone(tz), we = parseISO(wk[3]).setZone(tz);
  const hs = parseISO(hk[2]).setZone(tz), he = parseISO(hk[3]).setZone(tz);
  const sameTime = hs.hour === ws.hour && hs.minute === ws.minute && hs.second === ws.second;
  const sameLen = he.diff(hs).as('milliseconds') === we.diff(ws).as('milliseconds');
  const dayDiff = Math.round(hs.startOf('day').diff(ws.startOf('day'), 'days').days);
  return sameTime && sameLen && mod(dayDiff, want.periodDays) === 0;
}

// ------------------------------------------------------------------ overrides
export interface WantedOverride {
  row: number; event: string; rotationId: string | null;
  start: DateTime; end: DateTime; inProgress: boolean;
  overridden: string; overriddenName: string;
  overriding: string | null; overridingName: string;
}

/** From the shift's start on firstDay to its end on the shift that starts on lastDay. */
export function shiftWindow(sh: Shift, firstDay: Day, lastDay: Day): [DateTime, DateTime] {
  return [zoned(firstDay, sh.start!, sh.tz), zonedPlus(lastDay, sh.start!, shiftLength(sh), sh.tz)];
}

export function desiredOverrides(rota: Rota, level: string, events: DesiredEvent[],
  rotIds: Record<string, string | null>, now: DateTime): WantedOverride[] {
  const out: WantedOverride[] = [];
  for (const l of rota.leave) {
    for (const p of rota.people) {
      if (p.name !== l.name || p.level !== level || !p.userId) continue;
      const sh = rota.shifts[p.shift];
      const [st, en] = shiftWindow(sh, l.from, l.to);
      if (en <= now) continue;
      let cover = l.cover;
      if (cover && !cover.userId) cover = null; // left out by --skip-unmatched
      const pat = rota.patterns[sh.pattern];
      const days: Day[] = [];
      for (let d = l.from; d <= l.to; d++) days.push(d);
      for (const ev of events) {
        if (ev.group[0] !== level || ev.group[1] !== p.shift) continue;
        if (!days.some((d) => mod(floorDiv(d - pat.cycleStart!, 7), pat.weeks) === ev.week && onDuty(rota, p, d))) continue;
        out.push({
          row: l.row, event: ev.name, rotationId: rotIds[ev.name] ?? null,
          start: st < now ? now : st, end: en, inProgress: st < now,
          overridden: p.userId, overriddenName: p.name,
          overriding: cover ? cover.userId : null, overridingName: cover ? cover.name : 'nobody',
        });
      }
    }
  }
  return out;
}

export function overrideMatches(want: WantedOverride, have: any): boolean {
  const ov = have.overriding_member ?? {};
  const haveOverriding = ov.type === 'user_member' ? ov.user_id : null;
  if (ov.type !== 'user_member' && ov.type !== 'empty_member') return false;
  if (have.rotation_id !== want.rotationId || (have.overridden_member ?? {}).user_id !== want.overridden
    || haveOverriding !== want.overriding || iso(parseISO(have.end_time)) !== iso(want.end)) return false;
  const haveStart = parseISO(have.start_time);
  return want.inProgress ? haveStart <= want.start : iso(haveStart) === iso(want.start);
}

// ------------------------------------------------------------------ expected shifts, gaps
/** Shifts (user, start, end) the workbook implies that lie fully inside [since, until). With
 * leave: the person on leave drops out and their cover (if any) takes the shift. */
export function expectedShifts(rota: Rota, level: string, since: DateTime, until: DateTime, withLeave = true): Set<string> {
  const out = new Set<string>();
  const sinceDay = Math.floor(since.toUTC().toSeconds() / 86400) - 2;
  const untilDay = Math.floor(until.toUTC().toSeconds() / 86400) + 1;
  for (const p of rota.people) {
    if (p.level !== level || !p.userId) continue;
    const sh = rota.shifts[p.shift];
    for (let d = sinceDay; d <= untilDay; d++) {
      if (!onDuty(rota, p, d)) continue;
      const st = zoned(d, sh.start!, sh.tz);
      const en = zonedPlus(d, sh.start!, shiftLength(sh), sh.tz);
      if (st >= since && en <= until) {
        let who: string | null = p.userId;
        const l = withLeave ? leaveOn(rota, p, d) : null;
        if (l) who = l.cover ? l.cover.userId : null;
        if (who) out.add(`${who}|${iso(st)}|${iso(en)}`);
      }
    }
  }
  return out;
}

export function shiftIntervals(shifts: Set<string>): [number, number][] {
  return [...shifts].map((s) => {
    const [, a, b] = s.split('|');
    return [parseISO(a).toMillis(), parseISO(b).toMillis()] as [number, number];
  });
}

/** Periods in [since, until) when nobody at `level` is on call (after leave and cover). */
export function coverageGaps(rota: Rota, level: string, since: DateTime, until: DateTime): [number, number][] {
  const iv = shiftIntervals(expectedShifts(rota, level, since.minus({ days: 2 }), until.plus({ days: 2 })))
    .sort((a, b) => a[0] - b[0]);
  const gaps: [number, number][] = [];
  let t = since.toMillis();
  const end = until.toMillis();
  for (const [a, b] of iv) {
    if (b <= t) continue;
    if (a > t) gaps.push([t, Math.min(a, end)]);
    t = Math.max(t, b);
    if (t >= end) break;
  }
  if (t < end) gaps.push([t, end]);
  return gaps.filter(([a, b]) => b > a);
}

/** Periods when leave leaves `level` with nobody on call that weren't gaps anyway (15-minute steps, as in Python). */
export function leaveGaps(rota: Rota, level: string, now: DateTime): [DateTime, DateTime][] {
  const onLevel = rota.leave.some((l) => rota.people.some((p) => p.name === l.name && p.level === level));
  if (!onLevel) return [];
  const start = now.toUTC().startOf('hour');
  const last = Math.max(...rota.leave.map((l) => l.to));
  const until = zoned(last + 3, 0, 'UTC');
  const since = start.minus({ days: 2 });
  const before = shiftIntervals(expectedShifts(rota, level, since, until, false));
  const after = shiftIntervals(expectedShifts(rota, level, since, until, true));
  const at = (ms: number) => DateTime.fromMillis(ms, { zone: 'utc' });
  const gaps: [DateTime, DateTime][] = [];
  const stepMs = 15 * 60_000, stop = until.minus({ days: 2 }).toMillis();
  const covered = (iv: [number, number][], x: number) => iv.some(([a, b]) => a <= x && x < b);
  let t = start.toMillis(), openAt: number | null = null;
  while (t < stop) {
    const gap = covered(before, t) && !covered(after, t);
    if (gap && openAt === null) openAt = t;
    if (!gap && openAt !== null) { gaps.push([at(openAt), at(t)]); openAt = null; }
    t += stepMs;
  }
  if (openAt !== null) gaps.push([at(openAt), at(t)]);
  return gaps;
}
