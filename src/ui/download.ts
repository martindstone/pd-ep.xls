import { type Workbook, saveWorkbook } from '../lib/workbook';

/** Saves the page's copy of the workbook as a download. A workbook made here keeps its name; an
 * uploaded one that was fixed gets "-fixed" added. */
export async function downloadWorkbook(book: Workbook): Promise<void> {
  const bytes = await saveWorkbook(book);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = book.fresh ? book.fileName : book.fileName.replace(/(\.xlsx)?$/i, '').replace(/-fixed$/, '') + '-fixed.xlsx';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
