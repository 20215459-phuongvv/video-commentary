import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { buildWorkbook, type ExportRow } from './excel';

const row = (o: Partial<ExportRow> = {}): ExportRow => ({ startSec: 28, endSec: 61.5, description: 'mô tả', vi: 'vi', es: 'es', pt: 'pt', ...o });
async function read(rows: ExportRow[]) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await buildWorkbook(rows)) as unknown as ArrayBuffer);
  return wb;
}

describe('buildWorkbook', () => {
  it('header row equals the five exact column names', async () => {
    const ws = (await read([row()])).worksheets[0];
    expect((ws.getRow(1).values as unknown[]).slice(1)).toEqual([
      'Thời gian', 'Mô tả', 'Bình luận (Tiếng Việt)', 'Bình luận (Tiếng Tây Ban Nha)', 'Bình luận (Tiếng Bồ Đào Nha)',
    ]);
  });
  it('time cell for 28.0–61.5 is "00:28–01:01"', async () => {
    const ws = (await read([row()])).worksheets[0];
    expect(ws.getCell('A2').value).toBe('00:28–01:01');
  });
  it('one row per segment in idx order', async () => {
    const ws = (await read([row({ vi: 'a' }), row({ vi: 'b', startSec: 70, endSec: 80 }), row({ vi: 'c' })])).worksheets[0];
    expect(ws.rowCount).toBe(4);
    expect([2, 3, 4].map((r) => ws.getCell(`C${r}`).value)).toEqual(['a', 'b', 'c']);
    expect(ws.getCell('A3').value).toBe('01:10–01:20');
  });
  it('text starting with "=" is written as a string, not a formula', async () => {
    const ws = (await read([row({ vi: '=1+1', es: '+cmd', pt: '@SUM(A1)', description: '-2' })])).worksheets[0];
    for (const [addr, text] of [['C2', '=1+1'], ['D2', '+cmd'], ['E2', '@SUM(A1)'], ['B2', '-2']] as const) {
      const c = ws.getCell(addr);
      expect(c.type).toBe(ExcelJS.ValueType.String);
      expect(c.value).toBe(text);
      expect(c.numFmt).toBe('@');
    }
  });
  it('uses sheet "Bình luận" with a bold frozen header and wrapped text', async () => {
    const ws = (await read([row()])).worksheets[0];
    expect(ws.name).toBe('Bình luận');
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect(ws.getCell('A1').font?.bold).toBe(true);
    expect(ws.getCell('C2').alignment?.wrapText).toBe(true);
    expect(ws.getColumn(3).width).toBeGreaterThan(20);
  });
});
