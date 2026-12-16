// The TypeScript port must compute what build_pagerduty.py computes. The expected results come
// from test/make_fixtures.py, which runs the Python builder on the same workbooks with the clock
// fixed at NOW.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { loadWorkbook } from '../src/lib/workbook';
import { loadRota, usersFromTab } from '../src/lib/rota';
import { desiredOverrides, desiredState, expectedShifts, leaveGaps, scheduleTz } from '../src/lib/plan';
import { matchUser } from '../src/lib/users';
import { iso, utcDay } from '../src/lib/time';
import { isUnmatched } from '../src/lib/checks';

const FIX = join(__dirname, 'fixtures');
const NOW = DateTime.fromISO('2026-12-15T12:00:00Z', { zone: 'utc' });

for (const name of ['wintel', 'patv2', 'turns', 'errors', 'newrota']) {
  const xlsx = join(FIX, `${name}.xlsx`);
  if (!existsSync(xlsx)) continue;
  describe(name, async () => {
    const want = JSON.parse(readFileSync(join(FIX, `${name}.expected.json`), 'utf8'));
    const book = await loadWorkbook(readFileSync(xlsx), `${name}.xlsx`);
    const users = usersFromTab(book);
    const { rota, errors, warnings } = loadRota(book, {
      users, today: utcDay(NOW), refreshHint: `python3 build_template.py --refresh ${xlsx}`,
    });

    it('finds the same problems', () => {
      expect(errors).toEqual(want.errors);
      expect(warnings.map((w) => w.replace(/\/[^ ]*fixtures\//, ''))).toEqual(
        want.warnings.map((w: string) => w.replace(/\/[^ ]*fixtures\//, '')));
    });

    if (!want.desired) return;
    const blocking = errors.filter((e) => !isUnmatched(e));
    expect(blocking).toEqual([]);
    const desired = desiredState(rota);

    it('plans the same rotations', () => {
      const got = Object.fromEntries(Object.entries(desired).map(([lvl, evs]) => [lvl, evs.map((ev) => ({
        name: ev.name, recurrence: ev.recurrence, start: ev.start, end: ev.end, tz: ev.tz, members: ev.members,
        member_names: ev.memberNames, shifts_per_turn: ev.shiftsPerTurn, period_days: ev.periodDays,
      }))]));
      expect(got).toEqual(want.desired);
    });

    it('picks the same schedule time zones', () => {
      expect(Object.fromEntries(rota.levels.map((l) => [l, scheduleTz(rota, l)]))).toEqual(want.schedule_tz);
    });

    it('expects the same shifts (incl. across DST changes)', () => {
      for (const [key, shifts] of Object.entries(want.expected as Record<string, string[]>)) {
        const [lvl, since, days] = key.split('|');
        const s = DateTime.fromISO(since, { zone: 'utc' });
        const got = [...expectedShifts(rota, lvl, s, s.plus({ days: Number(days) }))].sort();
        expect(got, key).toEqual(shifts);
      }
    });

    it('plans the same leave overrides', () => {
      for (const lvl of rota.levels) {
        const got = desiredOverrides(rota, lvl, desired[lvl], {}, NOW).map((o) => ({
          row: o.row, event: o.event, start: iso(o.start), end: iso(o.end), in_progress: o.inProgress,
          overridden: o.overridden, overriding: o.overriding,
        }));
        expect(got, lvl).toEqual(want.overrides[lvl]);
      }
    });

    it('finds the same leave gaps', () => {
      for (const lvl of rota.levels) {
        expect(leaveGaps(rota, lvl, NOW).map(([a, b]) => [iso(a), iso(b)]), lvl).toEqual(want.leave_gaps[lvl]);
      }
    });

    it('matches names to the same PagerDuty users', () => {
      for (const [n, exp] of Object.entries(want.matches as Record<string, string | string[]>)) {
        const m = matchUser(n, users);
        expect(m.user ? m.user.id : m.candidates.map((u) => u.id).sort(), n).toEqual(exp);
      }
    });
  });
}
