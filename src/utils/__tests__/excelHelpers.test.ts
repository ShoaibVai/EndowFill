import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { formatExcelDate, parseExcelFile } from '../excelHelpers';

describe('formatExcelDate', () => {
  const nov9 = new Date(Date.UTC(2006, 10, 9)); // 2006-11-09T00:00:00.000Z

  it('formats Excel built-in short date (mm-dd-yy / numFmtId 14) as M/D/YYYY', () => {
    expect(formatExcelDate(nov9, 'mm-dd-yy')).toBe('11/9/2006');
  });

  it('falls back to M/D/YYYY when numFmt is empty or General', () => {
    expect(formatExcelDate(nov9)).toBe('11/9/2006');
    expect(formatExcelDate(nov9, 'General')).toBe('11/9/2006');
  });

  it('respects explicit Excel date formats using UTC components', () => {
    expect(formatExcelDate(nov9, 'm/d/yyyy')).toBe('11/9/2006');
    expect(formatExcelDate(nov9, 'mm/dd/yyyy')).toBe('11/09/2006');
    expect(formatExcelDate(nov9, 'd/m/yyyy')).toBe('9/11/2006');
    expect(formatExcelDate(nov9, 'dd/mm/yyyy')).toBe('09/11/2006');
    expect(formatExcelDate(nov9, 'yyyy-mm-dd')).toBe('2006-11-09');
    expect(formatExcelDate(nov9, 'd-mmm-yy')).toBe('9-Nov-06');
    expect(formatExcelDate(nov9, '[$-409]m/d/yyyy;@')).toBe('11/9/2006');
  });

  it('distinguishes minute tokens from month tokens', () => {
    const dt = new Date(Date.UTC(2006, 10, 9, 14, 5, 9));
    expect(formatExcelDate(dt, 'm/d/yyyy h:mm AM/PM')).toBe('11/9/2006 2:05 PM');
    expect(formatExcelDate(dt, 'yyyy-mm-dd hh:mm:ss')).toBe('2006-11-09 14:05:09');
  });
});

describe('parseExcelFile date cells', () => {
  it('outputs date cells as formatted date strings instead of Date.prototype.toString()', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Data');
    sheet.addRow(['DOB', 'ISO Date', 'Formula Date', 'Text Date']);
    const dataRow = sheet.addRow([
      new Date(Date.UTC(2006, 10, 9)),
      new Date(Date.UTC(2006, 10, 9)),
      { formula: 'DATE(2006,11,9)', result: new Date(Date.UTC(2006, 10, 9)) },
      '11/9/2006',
    ]);
    dataRow.getCell(1).numFmt = 'mm-dd-yy'; // Excel built-in numFmtId 14
    dataRow.getCell(2).numFmt = 'yyyy-mm-dd';
    dataRow.getCell(3).numFmt = 'm/d/yyyy';

    const buffer = await workbook.xlsx.writeBuffer();
    const arrayBuffer: ArrayBuffer =
      buffer instanceof ArrayBuffer
        ? buffer
        : (() => {
            const view = new Uint8Array(buffer);
            return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
          })();
    const file = new File([arrayBuffer], 'dates.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    // jsdom File may not always implement arrayBuffer in older environments
    if (typeof file.arrayBuffer !== 'function') {
      Object.defineProperty(file, 'arrayBuffer', {
        value: async () => arrayBuffer,
      });
    }

    const result = await parseExcelFile(file);

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]['DOB']).toBe('11/9/2006');
    expect(result.rows[0]['ISO Date']).toBe('2006-11-09');
    expect(result.rows[0]['Formula Date']).toBe('11/9/2006');
    expect(result.rows[0]['Text Date']).toBe('11/9/2006');
    expect(result.columns[0].inferredType).toBe('date');
  });
});
