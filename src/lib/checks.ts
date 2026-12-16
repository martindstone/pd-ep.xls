// Grouping the loader's problems for the screen, and the fixes the app can make.
import { DateTime } from 'luxon';
import type { Workbook } from './workbook';
import { readTab, setCell } from './workbook';
import type { LoadResult, PDUser, Rota } from './rota';
import { STAKEHOLDER_ROLES, loadRota, text } from './rota';
import { matchUser } from './users';
import { coverageGaps, leaveGaps } from './plan';
import { utcDay } from './time';

/** A 3 People row with no PagerDuty user: the build can still go ahead without them. */
export function isUnmatched(e: string): boolean {
  return e.startsWith('3 People') && (e.includes('email missing') || e.includes('not in PagerDuty'));
}

export function tabOf(msg: string): string {
  const m = /^(\d [A-Za-z]+|Lists|Users|0 Read Me)/.exec(msg);
  return m ? m[1] : 'Other';
}

/** Users that PagerDuty won't put on a schedule (stakeholders), by user id. */
export function stakeholderErrors(rota: Rota, users: PDUser[]): string[] {
  const byId = new Map(users.map((u) => [u.id, u]));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const p of rota.people) {
    if (!p.userId || seen.has(p.userId)) continue;
    seen.add(p.userId);
    const u = byId.get(p.userId);
    if (u && STAKEHOLDER_ROLES.has(u.role)) {
      const where = rota.people.filter((x) => x.userId === p.userId).map((x) => `3 People row ${x.row} (${x.name})`).join(', ');
      out.push(`${where}: ${p.userId} is a stakeholder (${u.role}); PagerDuty won't put stakeholders on schedules`);
    }
  }
  return out;
}

export interface EmailFix {
  rows: number[];
  name: string;
  current: string;
  user: PDUser | null;      // the confident match, if any
  how: string;              // why it matched, or why not
  candidates: PDUser[];     // when several match
}

/** People whose email is blank or isn't a user in this account, with what we'd fill in.
 * Port of refresh_users.fill_and_report: an email that IS a user here is never changed; all of a
 * person's rows get the same email. */
export function emailFixes(book: Workbook, users: PDUser[]): EmailFix[] {
  const byEmail = new Map(users.filter((u) => u.email).map((u) => [u.email.toLowerCase(), u]));
  const rows = readTab(book, '3 People').filter((p) => text(p['name']));
  const byName = new Map<string, { rows: number[]; emails: string[] }>();
  for (const p of rows) {
    const n = text(p['name']);
    if (!byName.has(n)) byName.set(n, { rows: [], emails: [] });
    byName.get(n)!.rows.push(p._row);
    byName.get(n)!.emails.push(text(p['email']));
  }
  const out: EmailFix[] = [];
  for (const [name, { rows: rs, emails }] of byName) {
    const valid = emails.find((e) => e && byEmail.has(e.toLowerCase()));
    const bad = rs.filter((_, i) => !(emails[i] && byEmail.has(emails[i].toLowerCase())));
    if (!bad.length) continue;
    const current = emails.find((e) => e) ?? '';
    if (valid) {
      out.push({ rows: bad, name, current, user: byEmail.get(valid.toLowerCase())!, how: 'same as their other row', candidates: [] });
      continue;
    }
    const m = matchUser(name, users);
    if (m.user) out.push({ rows: bad, name, current, user: m.user, how: m.how, candidates: [] });
    else out.push({ rows: bad, name, current, user: null, how: m.candidates.length ? 'several possible matches' : 'no match', candidates: m.candidates });
  }
  return out;
}

export function applyEmailFix(book: Workbook, fix: EmailFix, user: PDUser): void {
  for (const r of fix.rows) setCell(book, '3 People', r, 'email', user.email);
}

// ------------------------------------------------------------------ the whole check

export interface GapSummary { level: string; hours: number; patterns: { when: string; times: number }[]; leave: [string, string][] }

export interface Analysis extends LoadResult {
  stakeholders: string[];
  blocking: string[];        // must be fixed before building
  unmatched: string[];       // people with no PagerDuty user (can be left out)
  fixes: EmailFix[];
  gaps: GapSummary[];
}

const hhmm = (ms: number) => DateTime.fromMillis(ms, { zone: 'utc' }).toFormat('HH:mm');

/** Gaps over the next `days` days per level, grouped by time of day (UTC) so a daily hole shows once. */
export function summarizeGaps(lr: LoadResult, now: DateTime, days = 28): GapSummary[] {
  const since = now.toUTC().startOf('hour');
  return lr.rota.levels.map((level) => {
    if (!lr.rota.people.some((p) => p.level === level && p.userId)) return { level, hours: 0, patterns: [], leave: [] };
    const gaps = coverageGaps(lr.rota, level, since, since.plus({ days }));
    const counts = new Map<string, number>();
    let ms = 0;
    for (const [a, b] of gaps) {
      ms += b - a;
      const key = b - a >= 86_400_000 ? 'all day' : `${hhmm(a)}–${hhmm(b)} UTC`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const patterns = [...counts].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([when, times]) => ({ when, times }));
    const leave = leaveGaps(lr.rota, level, now).map(([a, b]) => [a.toISO()!, b.toISO()!] as [string, string]);
    return { level, hours: Math.round(ms / 36e5), patterns, leave };
  });
}

export function analyse(book: Workbook, users: PDUser[], now: DateTime = DateTime.utc()): Analysis {
  const lr = loadRota(book, {
    users, today: utcDay(now),
    refreshHint: 'ask whoever looks after your rota workbooks to refresh this one from the template; nothing typed in it is lost',
    noUsersError: 'Users: this PagerDuty account has no users with an email, so nobody can be matched',
  });
  const stakeholders = stakeholderErrors(lr.rota, users);
  const unmatched = lr.errors.filter(isUnmatched);
  const blocking = [...lr.errors.filter((e) => !isUnmatched(e)), ...stakeholders];
  const fixes = emailFixes(book, users);
  const gaps = blocking.length ? [] : summarizeGaps(lr, now);
  return { ...lr, stakeholders, blocking, unmatched, fixes, gaps };
}
