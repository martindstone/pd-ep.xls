// Makes test/fixtures/newrota.xlsx the way "Start a new rota" does: the shipped blank template,
// filled by fillTemplate. make_fixtures.py then records what the Python builder computes from it,
// and parity.test.ts checks the app reads it the same way.
// Run: npx vite-node test/make_newrota.ts   (before python3 test/make_fixtures.py)
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { loadWorkbook, saveWorkbook } from '../src/lib/workbook';
import { usersFromTab } from '../src/lib/rota';
import { type NewRotaSpec, type ShiftSpec, fillTemplate, presetShifts } from '../src/lib/newRota';

const NEWROTA_NOW = DateTime.fromISO('2026-12-15T12:00:00Z', { zone: 'utc' });

async function makeNewRota(): Promise<Uint8Array> {
  const users = usersFromTab(await loadWorkbook(readFileSync(join(__dirname, 'fixtures/turns.xlsx')), 'turns.xlsx'));
  const u = (name: string) => {
    const x = users.find((p) => p.name === name);
    if (!x) throw new Error(`no user ${name}`);
    return x;
  };
  const ppl = (shifts: ShiftSpec[], ...names: string[][]) => shifts.map((sh, i) => ({ ...sh, people: names[i].map(u) }));
  const spec: NewRotaSpec = {
    name: 'Fresh Start',
    levels: [
      // three zones, take turns weekly in each
      { name: 'L1', shifts: ppl(presetShifts('follow-sun', 'Etc/UTC'),
        ['Abel Tuter', 'Adam Casciole'], ['Adela Cervantsz', 'Adrian Webberley', 'Adriana Novoa'], ['Alex Carter']) },
      // Sydney is not on the template's Lists tab (and has DST in January); the night shift runs
      // overnight; the day team hands over every shift
      { name: 'L2', shifts: ppl(presetShifts('day-night', 'Australia/Sydney').map((sh, i) => (i === 0 ? { ...sh, handoff: 'daily' as const } : sh)),
        ['Aileen Mottern', 'Abel Tuter'], ['Amit Barse', 'Alejandro Piza']) },
      // two groups on call together, alternate weeks (two-week patterns)
      { name: 'Ops Lead', shifts: ppl(presetShifts('alternate-weeks', 'Europe/London'),
        ['Alfonso Griglen', 'Adela Cervantsz'], ['Alex Carter', 'Adam Casciole']) },
      // different days; plus business hours everyone at once
      { name: 'L4', shifts: [...ppl(presetShifts('weekday-weekend', 'America/New_York'), ['Abel Tuter', 'Amit Barse'], ['Adriana Novoa']),
        ...ppl(presetShifts('business', 'America/New_York'), ['Aileen Mottern', 'Alejandro Piza'])] },
    ],
  };
  const book = await loadWorkbook(readFileSync(join(__dirname, '../public/blank-template.xlsx')), 'blank.xlsx');
  fillTemplate(book, spec, { users, account: 'example', now: NEWROTA_NOW });
  return saveWorkbook(book);
}

makeNewRota().then((bytes) => {
    writeFileSync(join(__dirname, 'fixtures/newrota.xlsx'), bytes);
    console.log('wrote test/fixtures/newrota.xlsx');
  });
