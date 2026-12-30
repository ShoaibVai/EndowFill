/**
 * excelHelpers.ts — Excel template generation and parsing utilities.
 *
 * Uses ExcelJS to:
 *  1. Generate a blank Excel template from pdfme schema fields
 *  2. Parse an uploaded Excel file to extract columns + sample rows
 */

import ExcelJS from 'exceljs';
import type { IExcelColumn, ISchemaField } from '../types/pdfme.types';

// ---------------------------------------------------------------------------
// Field type detection helpers
// ---------------------------------------------------------------------------

/** pdfme type names that map to a checkbox widget */
const CHECKBOX_TYPES = new Set(['checkbox']);

/** pdfme type names that represent image fields */
const IMAGE_TYPES = new Set(['image', 'signature']);

export function isCheckboxField(field: ISchemaField): boolean {
  return CHECKBOX_TYPES.has((field.type ?? '').toLowerCase());
}

export function isImageField(field: ISchemaField): boolean {
  return IMAGE_TYPES.has((field.type ?? '').toLowerCase());
}

/**
 * Normalise any truthy/falsy user input to the lowercase string
 * "true" or "false" expected by @pdfme/schemas checkbox plugin.
 */
export function normalizeCheckboxValue(raw: string): string {
  const v = raw.trim().toLowerCase();
  if (['true', 'yes', '1', 'checked', 'on', 'x'].includes(v)) return 'true';
  if (['false', 'no', '0', 'unchecked', 'off', ''].includes(v)) return 'false';
  // Anything else — treat as unchecked
  return 'false';
}

// ---------------------------------------------------------------------------
// Generate blank Excel template
// ---------------------------------------------------------------------------

/**
 * Create a downloadable .xlsx file with one column per pdfme schema field.
 *
 * - Row 1  = bold headers (field names). Checkbox columns get a teal header
 *            with a " ✓" suffix to signal they are boolean.
 * - Row 2  = a hint row showing the expected value format (grayed out italic).
 * - Row 3+ = empty data rows for the user to fill in.
 *
 * Checkbox columns also receive Excel Data Validation so users can pick
 * TRUE / FALSE from a dropdown instead of typing free text.
 */
export async function generateExcelTemplate(
  fields: ISchemaField[],
  filename = 'template_data.xlsx'
): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'EndowFill';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Data');

  // ── Row 1: headers ──────────────────────────────────────────────────────
  const headerValues = fields.map((f) =>
    isCheckboxField(f) ? `${f.name} (TRUE/FALSE)` : f.name
  );
  const headerRow = sheet.addRow(headerValues);
  headerRow.eachCell((cell, colIdx) => {
    const field = fields[colIdx - 1];
    const isCheckbox = field && isCheckboxField(field);

    cell.font = {
      bold: true,
      size: 11,
      color: { argb: isCheckbox ? 'FF065F46' : 'FF1E293B' },
    };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: isCheckbox ? 'FFD1FAE5' : 'FFF1F5F9' }, // teal for checkbox, slate for text
    };
    cell.border = {
      bottom: { style: 'thin', color: { argb: isCheckbox ? 'FF6EE7B7' : 'FFCBD5E1' } },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });

  // ── Row 2: hint row (italic, grayed out) ────────────────────────────────
  const hintValues = fields.map((f) => {
    if (isCheckboxField(f)) return 'TRUE or FALSE';
    if (isImageField(f)) return 'Google Drive image URL';
    return '(enter your data here)';
  });
  const hintRow = sheet.addRow(hintValues);
  hintRow.eachCell((cell, colIdx) => {
    const field = fields[colIdx - 1];
    const isCheckbox = field && isCheckboxField(field);
    cell.font = {
      italic: true,
      size: 10,
      color: { argb: isCheckbox ? 'FF059669' : 'FF94A3B8' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  hintRow.height = 16;

  // ── Auto-width columns ───────────────────────────────────────────────────
  fields.forEach((field, i) => {
    const col = sheet.getColumn(i + 1);
    const headerLen = isCheckboxField(field)
      ? field.name.length + 14 // account for " (TRUE/FALSE)" suffix
      : field.name.length + 4;
    col.width = Math.max(headerLen, 16);
  });

  // ── Data rows (rows 3-12) with Data Validation on checkbox columns ───────
  const DATA_ROWS = 10;
  for (let r = 0; r < DATA_ROWS; r++) {
    const row = sheet.addRow(fields.map(() => ''));

    // Apply dropdown validation to each checkbox cell in this row
    fields.forEach((field, colIdx) => {
      if (!isCheckboxField(field)) return;
      const cell = row.getCell(colIdx + 1);
      cell.dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"TRUE,FALSE"'],
        showErrorMessage: true,
        errorTitle: 'Invalid value',
        error: 'Please select TRUE or FALSE from the dropdown.',
      };
    });
  }

  // Freeze header rows so they stay visible while scrolling
  sheet.views = [{ state: 'frozen', ySplit: 2, xSplit: 0, activeCell: 'A3' }];

  // Trigger download
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// Date & cell text formatting helpers
// ---------------------------------------------------------------------------

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Format an ExcelJS UTC Date value according to the cell's number format.
 *
 * ExcelJS converts Excel date serials to Date objects at UTC midnight and its
 * `cell.text` calls `Date.prototype.toString()`, leaking local timezones like
 * "Thu Nov 09 2006 06:00:00 GMT+0600 (Bangladesh Standard Time)".
 * Using UTC getters preserves the exact calendar date across all timezones.
 */
export function formatExcelDate(date: Date, numFmt?: string): string {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours24 = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = date.getUTCSeconds();
  const dayOfWeek = date.getUTCDay();
  const fallback = `${month}/${day}/${year}`;

  const firstSection = (numFmt ?? '').split(';')[0]?.trim() ?? '';
  // Built-in Excel numFmtId 14 (default Short Date) is mapped by ExcelJS to
  // "mm-dd-yy", even though Excel displays it as "M/D/YYYY" (e.g. 11/9/2006).
  if (
    !firstSection ||
    /^general$/i.test(firstSection) ||
    firstSection === '@' ||
    firstSection.toLowerCase() === 'mm-dd-yy'
  ) {
    return fallback;
  }

  // Strip locale/color bracket tags like [$-409] or [Red] while keeping literals.
  const cleaned = firstSection.replace(/\[[^\]]*\]/g, '').trim();
  if (!cleaned) return fallback;

  type Token =
    | { kind: 'literal'; value: string }
    | { kind: 'fmt'; value: string; lower: string };

  const tokenRe =
    /"([^"]*)"|\\(.)|(AM\/PM|am\/pm|A\/P|a\/p|yyyy|yy|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s)/gi;

  const tokens: Token[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(cleaned)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ kind: 'literal', value: cleaned.slice(lastIndex, match.index) });
    }
    if (match[1] !== undefined) {
      tokens.push({ kind: 'literal', value: match[1] });
    } else if (match[2] !== undefined) {
      tokens.push({ kind: 'literal', value: match[2] });
    } else if (match[3] !== undefined) {
      tokens.push({ kind: 'fmt', value: match[3], lower: match[3].toLowerCase() });
    }
    lastIndex = tokenRe.lastIndex;
  }
  if (lastIndex < cleaned.length) {
    tokens.push({ kind: 'literal', value: cleaned.slice(lastIndex) });
  }

  const fmtTokens = tokens.filter((t): t is Extract<Token, { kind: 'fmt' }> => t.kind === 'fmt');
  if (fmtTokens.length === 0) return fallback;

  const hasAmPm = fmtTokens.some((t) => t.lower === 'am/pm' || t.lower === 'a/p');
  const displayHour = hasAmPm ? hours24 % 12 || 12 : hours24;

  // Map each format token to its adjacent format tokens (ignoring literals) so
  // "m"/"mm" is treated as minutes after "h" or before "s", and month otherwise.
  const isMinuteToken = new WeakSet<Token>();
  for (let i = 0; i < fmtTokens.length; i++) {
    const t = fmtTokens[i];
    if (t.lower !== 'm' && t.lower !== 'mm') continue;
    const prev = fmtTokens[i - 1]?.lower;
    const next = fmtTokens[i + 1]?.lower;
    if (prev === 'h' || prev === 'hh' || next === 's' || next === 'ss') {
      isMinuteToken.add(t);
    }
  }

  return tokens
    .map((token) => {
      if (token.kind === 'literal') return token.value;
      switch (token.lower) {
        case 'yyyy':
          return String(year);
        case 'yy':
          return String(year).slice(-2);
        case 'mmmm':
          return MONTHS_LONG[month - 1];
        case 'mmm':
          return MONTHS_SHORT[month - 1];
        case 'mm':
          return pad2(isMinuteToken.has(token) ? minutes : month);
        case 'm':
          return String(isMinuteToken.has(token) ? minutes : month);
        case 'dddd':
          return DAYS_LONG[dayOfWeek];
        case 'ddd':
          return DAYS_SHORT[dayOfWeek];
        case 'dd':
          return pad2(day);
        case 'd':
          return String(day);
        case 'hh':
          return pad2(displayHour);
        case 'h':
          return String(displayHour);
        case 'ss':
          return pad2(seconds);
        case 's':
          return String(seconds);
        case 'am/pm': {
          const isLower = token.value === token.lower;
          const period = hours24 < 12 ? 'AM' : 'PM';
          return isLower ? period.toLowerCase() : period;
        }
        case 'a/p': {
          const isLower = token.value === token.lower;
          const period = hours24 < 12 ? 'A' : 'P';
          return isLower ? period.toLowerCase() : period;
        }
        default:
          return token.value;
      }
    })
    .join('')
    .trim();
}

function extractDateValue(value: ExcelJS.CellValue): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (value && typeof value === 'object' && 'result' in value) {
    const result = (value as { result?: unknown }).result;
    if (result instanceof Date) {
      return Number.isNaN(result.getTime()) ? null : result;
    }
  }
  return null;
}

/** Read trimmed display text from an ExcelJS cell, formatting Date values cleanly. */
function getCellText(cell: ExcelJS.Cell): string {
  const dateValue = extractDateValue(cell.value);
  if (dateValue) {
    return formatExcelDate(dateValue, cell.numFmt);
  }
  return cell.text?.toString().trim() ?? '';
}

// ---------------------------------------------------------------------------
// Parse uploaded Excel
// ---------------------------------------------------------------------------

/**
 * Read an uploaded Excel file and extract:
 *  - Column headers (first row) — strips our " (TRUE/FALSE)" suffix if present
 *  - Inferred data types
 *  - Sample values (first 5 data rows)
 *  - All row data as key-value records
 *
 * Skips the hint row (row 2) that our generated templates include,
 * so only actual data rows are returned.
 */
export async function parseExcelFile(file: File): Promise<{
  columns: IExcelColumn[];
  rows: Record<string, string>[];
  totalRows: number;
}> {
  const buffer = await file.arrayBuffer();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error('No worksheets found in the Excel file.');

  // ── Row 1: headers ───────────────────────────────────────────────
  const rawHeaders: string[] = [];
  const firstRow = sheet.getRow(1);
  firstRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    rawHeaders[colNumber - 1] = getCellText(cell) || `Column ${colNumber}`;
  });

  // Strip the " (TRUE/FALSE)" suffix we add to checkbox columns so the header
  // matches the original pdfme field name used in fieldBindings.
  const headers = rawHeaders.map((h) => h.replace(/\s*\(TRUE\/FALSE\)\s*$/i, '').trim());

  // ── Detect hint row ─────────────────────────────────────────────────
  // Our generated templates add a hint row in row 2.  Detect it by checking
  // whether all non-empty cells in row 2 contain well-known hint strings.
  const HINT_STRINGS = new Set([
    'true or false',
    '(enter your data here)',
    'google drive image url',
  ]);
  const row2 = sheet.getRow(2);
  let isHintRow = false;
  const row2Cells: string[] = [];
  row2.eachCell({ includeEmpty: false }, (cell) => {
    row2Cells.push(cell.text?.toString().trim().toLowerCase() ?? '');
  });
  if (row2Cells.length > 0 && row2Cells.every((v) => HINT_STRINGS.has(v) || v === '')) {
    isHintRow = true;
  }
  const dataStartRow = isHintRow ? 3 : 2;

  // ── Collect data rows ────────────────────────────────────────────────
  const allRows: Record<string, string>[] = [];
  for (let rowNum = dataStartRow; rowNum <= sheet.rowCount; rowNum++) {
    const row = sheet.getRow(rowNum);
    const record: Record<string, string> = {};
    let hasData = false;
    headers.forEach((header, idx) => {
      const cell = row.getCell(idx + 1);
      const val = getCellText(cell);
      record[header] = val;
      if (val) hasData = true;
    });
    if (hasData) allRows.push(record);
  }

  // Build column metadata with type inference
  const columns: IExcelColumn[] = headers.map((header, index) => {
    const sampleValues = allRows.slice(0, 5).map((r) => r[header] || '');
    const inferredType = inferColumnType(sampleValues);
    return { index, header, inferredType, sampleValues };
  });

  return { columns, rows: allRows, totalRows: allRows.length };
}

// ---------------------------------------------------------------------------
// Type inference
// ---------------------------------------------------------------------------

function inferColumnType(
  samples: string[]
): 'text' | 'number' | 'date' | 'boolean' {
  const nonEmpty = samples.filter((s) => s.length > 0);
  if (nonEmpty.length === 0) return 'text';

  // Boolean check
  const boolVals = new Set(['true', 'false', 'yes', 'no', '0', '1']);
  if (nonEmpty.every((s) => boolVals.has(s.toLowerCase()))) return 'boolean';

  // Number check
  if (nonEmpty.every((s) => !isNaN(Number(s)) && s !== '')) return 'number';

  // Date check (simple heuristic)
  const datePattern = /^\d{1,4}[-/]\d{1,2}[-/]\d{1,4}$/;
  if (nonEmpty.every((s) => datePattern.test(s))) return 'date';

  return 'text';
}
