// Fixes are written back into the workbook; everything else in it must survive the save.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadWorkbook, readTab, saveWorkbook, sheet } from '../src/lib/workbook';
import { loadRota, usersFromTab } from '../src/lib/rota';
import { applyEmailFix, emailFixes } from '../src/lib/checks';
import { sameEvent, desiredState } from '../src/lib/plan';
import { dayOf } from '../src/lib/time';

const FIX = join(__dirname, 'fixtures');
const OUT = join(__dirname, 'out');

describe('saving a fixed workbook', () => {
  for (const name of ['turns', 'wintel']) {
    it(`${name}: keeps inputs, formulas and dropdowns`, async () => {
      const before = await loadWorkbook(readFileSync(join(FIX, `${name}.xlsx`)), `${name}.xlsx`);
      const users = usersFromTab(before);
      const pe = readTab(before, '3 People');
      const victim = pe.find((p) => p['email'])!;
      before.wb.getWorksheet('3 People')!.getCell(victim._row, 2).value = null; // blank an email
      const fixes = emailFixes(before, users);
      expect(fixes.map((f) => f.name)).toContain(victim['name']);
      const fix = fixes.find((f) => f.name === victim['name'])!;
      expect(fix.user?.email).toBe(victim['email']);
      applyEmailFix(before, fix, fix.user!);

      const bytes = await saveWorkbook(before);
      mkdirSync(OUT, { recursive: true });
      writeFileSync(join(OUT, `${name}.saved.xlsx`), bytes);
      const after = await loadWorkbook(bytes, `${name}.xlsx`);
      for (const tab of ['1 Shifts', '2 Patterns', '3 People', '4 Leave', 'Lists', 'Users']) {
        expect(readTab(after, tab), tab).toEqual(readTab(before, tab));
      }
      const orig = await loadWorkbook(readFileSync(join(FIX, `${name}.xlsx`)), `${name}.xlsx`);
      for (const tab of ['5 Calendar', '6 Coverage', '3 People']) {
        const a = sheet(orig, tab), b = sheet(after, tab);
        let formulas = 0;
        a.eachRow((row, r) => row.eachCell((c, col) => {
          const f = (c.value as any)?.formula ?? (c.value as any)?.sharedFormula;
          if (f) {
            formulas++;
            const g = b.getCell(r, col).value as any;
            expect(g?.formula ?? g?.sharedFormula, `${tab}!${c.address}`).toBe(f);
          }
        }));
        expect(formulas, tab).toBeGreaterThan(0);
      }
      const dv = (wb: typeof orig) => Object.keys((sheet(wb, '3 People') as any).dataValidations.model).length;
      expect(dv(after)).toBe(dv(orig));
      const { errors } = loadRota(after, { users, today: dayOf(2026, 12, 15) });
      expect(errors).toEqual([]);
    });
  }
});

describe('sameEvent', async () => {
  const book = await loadWorkbook(readFileSync(join(FIX, 'turns.xlsx')), 'turns.xlsx');
  const { rota } = loadRota(book, { users: usersFromTab(book), today: dayOf(2026, 12, 15) });
  const evs = desiredState(rota);
  const pdShape = (ev: any, shiftDays: number) => {
    const move = (s: string) => new Date(Date.parse(s) + shiftDays * 86_400_000).toISOString().replace('.000', '');
    return {
      name: ev.name, recurrence: ev.recurrence,
      start_time: { date_time: move(ev.start), time_zone: ev.tz }, end_time: { date_time: move(ev.end), time_zone: ev.tz },
      assignment_strategy: ev.shiftsPerTurn
        ? { type: 'rotating_member_assignment_strategy', shifts_per_member: ev.shiftsPerTurn, members: ev.members.map((u: string) => ({ user_id: u })) }
        : { type: 'every_member_assignment_strategy', members: [...ev.members].reverse().map((u: string) => ({ user_id: u })) },
    };
  };
  it('keeps a "together" rotation that started whole cycles earlier', () => {
    const ev = evs['L2'].find((e) => e.name === 'MGR-UK L2')!;
    expect(sameEvent(ev, pdShape(ev, 0))).toBe(true);
    expect(sameEvent(ev, pdShape(ev, -7))).toBe(true);
    expect(sameEvent(ev, pdShape(ev, -3))).toBe(false);
    const alt = evs['L2'].find((e) => e.name === 'ALT-MX L2 wk1')!;
    expect(sameEvent(alt, pdShape(alt, -14))).toBe(true);
    expect(sameEvent(alt, pdShape(alt, -7))).toBe(false);
  });
  it('rebuilds a "take turns" rotation whose start moved (it decides whose turn it is)', () => {
    const ev = evs['L1'].find((e) => e.name === 'OPS-24 L1')!;
    expect(sameEvent(ev, pdShape(ev, 0))).toBe(true);
    expect(sameEvent(ev, pdShape(ev, -7))).toBe(false);
  });
});
