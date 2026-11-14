import ExcelJS from 'exceljs';
import { formatRange } from '@/lib/format/time';

export type ExportRow = { startSec: number; endSec: number; description: string; vi: string; es: string; pt: string };

export const SHEET_NAME = 'Bình luận';
export const HEADERS = ['Thời gian', 'Mô tả', 'Bình luận (Tiếng Việt)', 'Bình luận (Tiếng Tây Ban Nha)', 'Bình luận (Tiếng Bồ Đào Nha)'];
const WIDTHS = [16, 40, 60, 60, 60];

/** Builds the export workbook. Every value is a text cell, so "=…", "+…", "-…" and "@…" are never read as formulas. */
export async function buildWorkbook(rows: ExportRow[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(SHEET_NAME, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = WIDTHS.map((width) => ({ width }));
  const put = (values: string[], bold: boolean) => {
    const r = ws.addRow([]);
    values.forEach((text, i) => {
      const c = r.getCell(i + 1);
      c.value = text;
      c.numFmt = '@';
      c.alignment = { wrapText: true, vertical: 'top' };
      if (bold) c.font = { bold: true };
    });
  };
  put(HEADERS, true);
  for (const r of rows) put([formatRange(r.startSec, r.endSec), r.description, r.vi, r.es, r.pt], false);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
