// "Start a new rota" and the build's clean-up after a failure.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { loadWorkbook } from '../src/lib/workbook';
import { loadRota, usersFromTab } from '../src/lib/rota';
import { fillTemplate, presetShifts } from '../src/lib/newRota';
import { PD, PDError } from '../src/lib/pd';
import { type BuildTarget, build } from '../src/lib/sync';
import { dayOf } from '../src/lib/time';

const FIX = join(__dirname, 'fixtures');

async function makeBook(now: DateTime) {
  const users = usersFromTab(await loadWorkbook(readFileSync(join(FIX, 'turns.xlsx')), 'turns.xlsx'));
  const people = users.filter((u) => u.email && !u.role.startsWith('read_only')).slice(0, 2);
  const book = await loadWorkbook(readFileSync(join(__dirname, '../public/blank-template.xlsx')), 'blank.xlsx');
  fillTemplate(book, { name: 'T', levels: [{ name: 'L1', shifts: [{ ...presetShifts('one-team', 'Asia/Tokyo')[0], people }] }] },
    { users, account: 'x', now });
  return { book, users };
}

describe('new rota', () => {
  it("starts the calendar on the user's own Monday, not UTC's", async () => {
    // Monday 08:30 in Tokyo is still Sunday in UTC.
    const { book } = await makeBook(DateTime.fromISO('2026-12-21T08:30:00', { zone: 'Asia/Tokyo' }));
    const start = book.wb.getWorksheet('0 Read Me')!.getCell('B5').value as Date;
    expect(start.toISOString().slice(0, 10)).toBe('2026-12-21');
  });
});

/** Answers like PagerDuty for a new schedule, then refuses the escalation policy. */
class FailingPD extends PD {
  calls: string[] = [];
  constructor() { super('fake', false); }
  async call(method: string, path: string): Promise<any> {
    this.calls.push(`${method} ${path.split('?')[0]}`);
    if (method === 'GET') return { more: false, overrides: [], rotations: [], schedule: { id: 'SNEW', name: 'T L1', time_zone: 'Asia/Tokyo', description: '' } };
    if (method === 'POST' && path === 'v3/schedules') return { schedule: { id: 'SNEW' } };
    if (method === 'POST' && path.startsWith('v3/schedules/')) return { rotation: { id: 'RNEW' } };
    if (method === 'POST' && path === 'escalation_policies') throw new PDError(400, method, path, '{"error":{"message":"Name has already been taken"}}');
    return {};
  }
}

describe('build', () => {
  it('removes schedules it just made when the policy step fails', async () => {
    const now = DateTime.fromISO('2026-12-15T12:00:00Z');
    const { book, users } = await makeBook(now);
    const { rota } = loadRota(book, { users, today: dayOf(2026, 12, 15) });
    const target: BuildTarget = {
      policy: { id: null, name: 'T', managed: false, ruleCount: 0 },
      levels: [{ level: 'L1', schedule: null, newName: 'T L1' }], unlinked: [], warnings: [], blockers: [],
    };
    const pd = new FailingPD();
    const log: string[] = [];
    await expect(build(pd, rota, { delay: 30, target, source: 'T.xlsx' }, (k, t) => log.push(`${k}: ${t}`))).rejects.toThrow();
    expect(pd.calls).toContain('DELETE v3/schedules/SNEW');
    expect(pd.calls.indexOf('DELETE v3/schedules/SNEW')).toBeGreaterThan(pd.calls.indexOf('POST escalation_policies'));
    expect(log.some((l) => l.includes('removed schedule SNEW'))).toBe(true);
  });
});
