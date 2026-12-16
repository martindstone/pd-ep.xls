// Reading and writing the rota workbook with ExcelJS. Only input cells are read; the calculated
// tabs (Calendar, Coverage, _Work, _Hours) are never used, so no formula has to be evaluated.
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

export type CellVal = string | number | boolean | Date | null;
export type Row = Record<string, CellVal> & { _row: number };

export interface Workbook {
  wb: ExcelJS.Workbook;
  fileName: string;
  /** The file as loaded (after normalizeComments): saving copies some parts back from it. */
  original: Uint8Array;
  /** Made by "Start a new rota" in this session (not uploaded). */
  fresh?: boolean;
}

export async function loadWorkbook(data: ArrayBuffer | Uint8Array, fileName: string): Promise<Workbook> {
  const wb = new ExcelJS.Workbook();
  const normalized = await normalizeComments(data);
  await wb.xlsx.load(normalized as ArrayBuffer);
  return { wb, fileName, original: new Uint8Array(normalized as ArrayBuffer) };
}

const REL_COMMENTS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
const REL_VML = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing';

/** ExcelJS only finds cell comments stored as xl/commentsN.xml and xl/drawings/vmlDrawingN.vml,
 * linked by relative paths. openpyxl (which makes the template) stores them as
 * /xl/comments/commentN.xml and /xl/drawings/commentsDrawingN.vml, and ExcelJS then fails to open
 * the file. This renames those parts and rewrites the links; other files pass through unchanged. */
export async function normalizeComments(data: ArrayBuffer | Uint8Array): Promise<ArrayBuffer | Uint8Array> {
  const zip = await JSZip.loadAsync(data);
  const relFiles = Object.keys(zip.files).filter((n) => /^xl\/worksheets\/_rels\/[^/]+\.rels$/.test(n));
  const resolve = (target: string) => {
    if (target.startsWith('/')) return target.slice(1);
    const parts = ['xl', 'worksheets'];
    for (const seg of target.split('/')) {
      if (seg === '..') parts.pop();
      else if (seg !== '.') parts.push(seg);
    }
    return parts.join('/');
  };
  let n = 0;
  let changed = false;
  const taken = new Set(Object.keys(zip.files));
  const fresh = (make: (i: number) => string) => {
    let name;
    do name = make(++n); while (taken.has(name));
    taken.add(name);
    return name;
  };
  for (const rf of relFiles) {
    let xml = await zip.file(rf)!.async('string');
    let edited = false;
    xml = xml.replace(/<Relationship\b[^>]*\/>/g, (tag) => {
      const type = /Type="([^"]+)"/.exec(tag)?.[1];
      const target = /Target="([^"]+)"/.exec(tag)?.[1];
      if (!target || (type !== REL_COMMENTS && type !== REL_VML)) return tag;
      const path = resolve(target);
      const ok = type === REL_COMMENTS ? /^xl\/comments\d+\.xml$/ : /^xl\/drawings\/vmlDrawing\d+\.vml$/;
      if (ok.test(path) && !target.startsWith('/') || !zip.file(path)) return tag;
      const dest = ok.test(path) ? path
        : fresh((i) => (type === REL_COMMENTS ? `xl/comments${i}.xml` : `xl/drawings/vmlDrawing${i}.vml`));
      if (dest !== path) {
        zip.file(dest, zip.file(path)!.async('uint8array'));
        zip.remove(path);
      }
      edited = true;
      return tag.replace(/Target="[^"]+"/, `Target="../${dest.slice(3)}"`);
    });
    if (edited) {
      zip.file(rf, xml);
      changed = true;
    }
  }
  return changed ? zip.generateAsync({ type: 'uint8array' }) : data;
}

export async function saveWorkbook(book: Workbook): Promise<Uint8Array> {
  // Excel recalculates formulas on open, so the calculated tabs catch up with any edits.
  book.wb.calcProperties.fullCalcOnLoad = true;
  // ExcelJS writes dates as 25569 + ms/86400000, which turns 17:00 into 16.99999999997 hours:
  // enough to put a shift on the wrong side of an hour boundary in the Coverage formulas. Write
  // the exact serial number instead (whole days + seconds/86400), then put the dates back.
  const restore: [ExcelJS.Cell, Date][] = [];
  book.wb.eachSheet((ws) => ws.eachRow({ includeEmpty: false }, (row) => row.eachCell({ includeEmpty: false }, (cell) => {
    if (cell.value instanceof Date) {
      restore.push([cell, cell.value]);
      cell.value = excelSerial(cell.value);
    }
  })));
  try {
    const buf = await book.wb.xlsx.writeBuffer();
    return await restoreDataValidations(book.original, new Uint8Array(buf as ArrayBuffer));
  } finally {
    for (const [cell, d] of restore) cell.value = d;
  }
}

/** Map of tab name -> worksheet part path, from xl/workbook.xml and its relationships. */
async function sheetParts(zip: JSZip): Promise<Map<string, string>> {
  const wbXml = await zip.file('xl/workbook.xml')!.async('string');
  const relsXml = await zip.file('xl/_rels/workbook.xml.rels')!.async('string');
  const targets = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /Id="([^"]+)"/.exec(m[0])?.[1], t = /Target="([^"]+)"/.exec(m[0])?.[1];
    if (id && t) targets.set(id, t.startsWith('/') ? t.slice(1) : 'xl/' + t);
  }
  const out = new Map<string, string>();
  for (const m of wbXml.matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)) {
    const name = /\bname="([^"]+)"/.exec(m[0])?.[1], id = /\br:id="([^"]+)"/.exec(m[0])?.[1];
    if (name && id && targets.has(id)) out.set(decodeXml(name), targets.get(id)!);
  }
  return out;
}

const decodeXml = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const DV_BLOCK = /<dataValidations\b[^>]*?(?:\/>|>[\s\S]*?<\/dataValidations>)/;

/** ExcelJS rewrites dropdown rules with overlapping ranges (it sorts addresses as text, so C10
 * comes before C2), which Excel can report as damage. The app never changes dropdowns, so each
 * tab's rules are copied back from the file as it was loaded. */
export async function restoreDataValidations(original: Uint8Array, saved: Uint8Array): Promise<Uint8Array> {
  const [oz, sz] = await Promise.all([JSZip.loadAsync(original), JSZip.loadAsync(saved)]);
  const [op, sp] = await Promise.all([sheetParts(oz), sheetParts(sz)]);
  let changed = false;
  for (const [name, spath] of sp) {
    const opath = op.get(name);
    if (!opath || !oz.file(opath) || !sz.file(spath)) continue;
    const oxml = await oz.file(opath)!.async('string');
    let sxml = await sz.file(spath)!.async('string');
    const want = DV_BLOCK.exec(oxml)?.[0];
    const have = DV_BLOCK.exec(sxml)?.[0];
    if (want === have || !have) continue; // nothing written, or already identical
    sxml = sxml.replace(have, want ?? '');
    sz.file(spath, sxml);
    changed = true;
  }
  return changed ? sz.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) : saved;
}

/** Excel's serial number for a date/time read as UTC wall time, without rounding drift. */
export function excelSerial(d: Date): number {
  const ms = d.getTime();
  const days = Math.floor(ms / 86_400_000);
  const secs = Math.round((ms - days * 86_400_000) / 1000);
  return days + 25569 + secs / 86400;
}

/** A cell's typed value: formulas give their cached result, rich text its plain text. */
export function cellValue(v: ExcelJS.CellValue): CellVal {
  if (v === null || v === undefined) return null;
  if (v instanceof Date || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  const o = v as any;
  if ('formula' in o || 'sharedFormula' in o) return o.result === undefined ? null : cellValue(o.result);
  if ('richText' in o) return (o.richText as { text: string }[]).map((r) => r.text).join('');
  if ('text' in o) return String(o.text);
  if ('error' in o) return null;
  return null;
}

export function sheet(book: Workbook, name: string): ExcelJS.Worksheet {
  const ws = book.wb.getWorksheet(name);
  if (!ws) throw new Error(`the workbook has no "${name}" tab`);
  return ws;
}

export function hasSheet(book: Workbook, name: string): boolean {
  return !!book.wb.getWorksheet(name);
}

export function headers(ws: ExcelJS.Worksheet): (string | null)[] {
  const out: (string | null)[] = [];
  for (let c = 1; c <= ws.columnCount; c++) {
    const v = cellValue(ws.getCell(1, c).value);
    out.push(v === null || v === '' ? null : String(v).trim());
  }
  return out;
}

/** Every row from 2 down, keyed by the header in row 1 (like the Python read_tab). */
export function readTab(book: Workbook, name: string): Row[] {
  const ws = sheet(book, name);
  const hdr = headers(ws);
  const rows: Row[] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const rec = { _row: r } as Row;
    hdr.forEach((h, i) => {
      if (h) rec[h] = cellValue(ws.getCell(r, i + 1).value); // a later duplicate header wins, as in Python
    });
    rows.push(rec);
  }
  return rows;
}

export function columnOf(book: Workbook, tab: string, header: string): number {
  const i = headers(sheet(book, tab)).indexOf(header);
  if (i < 0) throw new Error(`${tab} has no "${header}" column`);
  return i + 1;
}

export function setCell(book: Workbook, tab: string, row: number, header: string, value: CellVal): void {
  sheet(book, tab).getCell(row, columnOf(book, tab, header)).value = value as ExcelJS.CellValue;
}

/** Counts formulas showing #REF! per tab (rows were deleted under old-style references). */
export function brokenFormulas(book: Workbook): Record<string, number> {
  const out: Record<string, number> = {};
  book.wb.eachSheet((ws) => {
    ws.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        const v = cell.value as any;
        const f = v && typeof v === 'object' ? (v.formula ?? v.sharedFormula) : null;
        if (typeof f === 'string' && f.includes('#REF!')) out[ws.name] = (out[ws.name] ?? 0) + 1;
      });
    });
  });
  return out;
}

export function rotaNameCell(book: Workbook): string {
  const v = cellValue(sheet(book, '0 Read Me').getCell('B4').value);
  return v === null ? '' : String(v).trim();
}
