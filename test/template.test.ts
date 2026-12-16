// public/blank-template.xlsx (what "Start a new rota" fills in) must match what
// build_template.py --blank makes today. If this fails: npm run template.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadWorkbook } from '../src/lib/workbook';

const GEN = join(__dirname, '../../rota_template_v2/build_template.py');
const SHIPPED = join(__dirname, '../public/blank-template.xlsx');

function cells(wb: import('exceljs').Workbook): Map<string, string> {
  const out = new Map<string, string>();
  wb.eachSheet((ws) => ws.eachRow({ includeEmpty: false }, (row, r) => row.eachCell({ includeEmpty: false }, (c, col) => {
    if (ws.name === '0 Read Me' && r === 5 && col === 2) return; // calendar start: the day it was made
    const v = c.value as any;
    out.set(`${ws.name}!${r},${col}`, JSON.stringify(v && typeof v === 'object' && !(v instanceof Date) ? (v.formula ?? v.sharedFormula ?? v) : v));
  })));
  return out;
}

describe.skipIf(!existsSync(GEN))('blank template', () => {
  it('matches build_template.py --blank', async () => {
    const dir = join(__dirname, 'out');
    mkdirSync(dir, { recursive: true });
    const fresh = join(dir, 'blank-fresh.xlsx');
    rmSync(fresh, { force: true });
    execFileSync('python3', [GEN, '--blank', fresh], { stdio: 'ignore' });
    const a = cells((await loadWorkbook(readFileSync(SHIPPED), 'shipped.xlsx')).wb);
    const b = cells((await loadWorkbook(readFileSync(fresh), 'fresh.xlsx')).wb);
    const diff = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k));
    expect(diff.slice(0, 10), 'run: npm run template').toEqual([]);
  }, 120_000);
});
