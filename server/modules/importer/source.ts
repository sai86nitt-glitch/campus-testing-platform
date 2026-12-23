/**
 * Opens an uploaded .xlsx or .csv file as a list of sheets with normalised cells. Whatever is wrong with
 * the file ends in a `problem` sentence for the admin, never in an exception, and the amount of data read is
 * bounded so that an honest but messy file cannot hang or exhaust the server.
 */
import ExcelJS from 'exceljs';
import { CsvError, parse as parseCsv } from 'csv-parse/sync';
import { EMPTY_CELL, normalizeCell, normalizeNewlines, type NormCell } from './cells';
import type { UploadedFile } from './upload';

export interface SourceRow {
  /** 1-based row number as Excel shows it. */
  rowNumber: number;
  hidden: boolean;
  /** Cell by 1-based column number. */
  cell(column: number): NormCell;
  /** The filled cells, for finding the header row. */
  filled(): { column: number; cell: NormCell }[];
}

export interface SourceSheet {
  name: string;
  hidden: boolean;
  /** Merged ranges such as "A2:A5". */
  merges: string[];
  /** Rows that hold at least one value (rows that only carry formatting are left out). */
  rows: SourceRow[];
}

export type SourceFile =
  { ok: true; sheets: SourceSheet[]; warnings: string[] } | { ok: false; problem: string };

/**
 * Rows read per sheet, including rows that only carry formatting. A file with 100,000 formatted but empty
 * rows would otherwise cost seconds of blocked event loop and 500+ MB.
 */
export const MAX_SHEET_ROWS = 20_000;
export const MAX_SHEET_COLUMNS = 200;
/** Size of the unzipped workbook, read from the ZIP directory before anything is inflated. */
export const MAX_UNZIPPED_BYTES = 100 * 1024 * 1024;
/** Size of the unzipped XML parts, which cost far more memory and time than images. */
export const MAX_UNZIPPED_XML_BYTES = 40 * 1024 * 1024;
const MAX_CSV_RECORD_CHARS = 2 * 1024 * 1024;
/** Sheet name used for CSV files, which have no sheets. */
export const CSV_SHEET_NAME = 'CSV';

const RESAVE = 'Open it in Excel, choose File > Save As > "Excel Workbook (*.xlsx)" and upload the new file.';
const mebibytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

export async function openSource(file: UploadedFile): Promise<SourceFile> {
  return file.kind === 'xlsx' ? openWorkbook(file.data) : openCsv(file);
}

// ───────────────────────────── .xlsx ─────────────────────────────

/**
 * Parts of the sheet XML the importers do not need. Skipping `dataValidations` is essential: ExcelJS expands
 * a validation range cell by cell, so a drop-down on whole columns made a 5 KB file take 4 s and 600 MB.
 * Merged cells and hyperlinks are needed and therefore not listed.
 */
const IGNORED_NODES = [
  'dataValidations',
  'conditionalFormatting',
  'extLst',
  'picture',
  'drawing',
  'tableParts',
  'autoFilter',
  'pageSetup',
  'headerFooter',
  'printOptions',
  'rowBreaks',
  'sheetProtection',
  'pageMargins',
];
// maxRows / maxCols are missing from the typings; load() rejects with "Max row count (N) exceeded".
const LOAD_OPTIONS = { ignoreNodes: IGNORED_NODES, maxRows: MAX_SHEET_ROWS, maxCols: MAX_SHEET_COLUMNS };

async function openWorkbook(data: Buffer): Promise<SourceFile> {
  const entries = readZipDirectory(data);
  const problem = workbookProblem(data, entries);
  if (problem) return { ok: false, problem };
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(data as unknown as ArrayBuffer, LOAD_OPTIONS);
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.startsWith('Max row count')) {
      return {
        ok: false,
        problem: `A sheet in this workbook has more than ${MAX_SHEET_ROWS.toLocaleString('en-US')} rows. Empty rows that only have formatting or borders count too. Select the unused rows below your data (click the first empty row number, then press Ctrl+Shift+Down), right-click > Delete, save the file and upload it again.`,
      };
    }
    if (message.startsWith('Max column count')) {
      return {
        ok: false,
        problem: `A row in this workbook has more than ${MAX_SHEET_COLUMNS} cells. Delete the unused columns to the right of your data, save the file and upload it again.`,
      };
    }
    return { ok: false, problem: `This workbook could not be read because it is damaged. ${RESAVE}` };
  }
  const hasMacros = entries?.some((entry) => entry.name.endsWith('xl/vbaProject.bin'));
  return {
    ok: true,
    sheets: workbook.worksheets.map(toSourceSheet),
    warnings: hasMacros
      ? ['This workbook contains macros. They are ignored, only the cell contents are read.']
      : [],
  };
}

function toSourceSheet(ws: ExcelJS.Worksheet): SourceSheet {
  const rows: SourceRow[] = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    rows.push({
      rowNumber,
      hidden: Boolean(row.hidden),
      cell: (column) => {
        // findCell, unlike getCell, does not create the cell (it is missing from the typings).
        const cell = (row as unknown as { findCell(n: number): ExcelJS.Cell | undefined }).findCell(column);
        return cell ? normalizeCell(cell) : EMPTY_CELL;
      },
      filled: () => {
        const cells: { column: number; cell: NormCell }[] = [];
        row.eachCell({ includeEmpty: false }, (cell, column) => {
          const normalized = normalizeCell(cell);
          if (normalized.kind !== 'empty') cells.push({ column, cell: normalized });
        });
        return cells;
      },
    });
  });
  return {
    name: ws.name,
    hidden: Boolean(ws.state) && ws.state !== 'visible',
    merges: ws.model.merges ?? [],
    rows,
  };
}

/** What can be told from the ZIP directory alone: not a workbook, or too large to open. */
function workbookProblem(data: Buffer, entries: ZipEntry[] | null): string | null {
  if (data.length >= 8 && data.readUInt32BE(0) === 0xd0cf11e0) {
    return data.includes(Buffer.from('EncryptedPackage', 'utf16le'))
      ? 'This workbook is protected with a password, so it cannot be read. Open it in Excel, remove the password (File > Info > Protect Workbook > Encrypt with Password), save it and upload it again.'
      : `This is an old-format Excel file (.xls). ${RESAVE}`;
  }
  if (!entries) return `This file is damaged or incomplete and cannot be opened. ${RESAVE}`;
  const names = new Set(entries.map((e) => e.name.replace(/^\//, '')));
  if (names.has('xl/workbook.bin')) return `This is an Excel Binary Workbook (.xlsb). ${RESAVE}`;
  if (names.has('content.xml')) {
    return 'This is an OpenDocument spreadsheet (.ods). Save it as "Excel 2007-365 (.xlsx)" and upload that file.';
  }
  if (!names.has('xl/workbook.xml')) {
    const what = names.has('word/document.xml')
      ? 'a Word document'
      : names.has('ppt/presentation.xml')
        ? 'a PowerPoint presentation'
        : 'a ZIP archive';
    return `This file is ${what}, not an Excel workbook. Upload the filled-in template (.xlsx).`;
  }
  let total = 0;
  let xml = 0;
  for (const entry of entries) {
    total += entry.size;
    if (!/^\/?xl\/media\//.test(entry.name)) xml += entry.size;
  }
  if (total > MAX_UNZIPPED_BYTES || xml > MAX_UNZIPPED_XML_BYTES) {
    return `This workbook is too large to process (${Number.isFinite(total) ? mebibytes(total) : 'several GB'} when unpacked). Delete images, unused sheets and unused rows, or split it into several files, and upload it again.`;
  }
  return null;
}

interface ZipEntry {
  name: string;
  /** Unpacked size in bytes. */
  size: number;
}

/** The central directory of the archive; null when there is none (truncated file, not a ZIP). */
function readZipDirectory(data: Buffer): ZipEntry[] | null {
  // The end record is the last thing in the file, followed only by a comment of at most 65,535 bytes.
  const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > data.length) return null;
  // Counting back from the end record also works for archives with bytes prepended to them.
  let at = end - data.readUInt32LE(end + 12);
  if (at < 0) return null;
  const entries: ZipEntry[] = [];
  while (at + 46 <= end && data.readUInt32LE(at) === 0x02014b50) {
    const size = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28);
    const tail = data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
    entries.push({
      name: data.toString('utf8', at + 46, at + 46 + nameLength),
      // All ones means "see the ZIP64 record", which is only needed for entries over 4 GB.
      size: size === 0xffffffff ? Infinity : size,
    });
    at += 46 + nameLength + tail;
  }
  return entries.length > 0 ? entries : null;
}

// ───────────────────────────── .csv ─────────────────────────────

/** UTF-8 (with or without BOM), UTF-16 with BOM, otherwise Windows-1252 (Excel's plain "CSV" format). */
export function decodeText(data: Buffer): { text: string; guessed: boolean } {
  const encoding =
    data[0] === 0xff && data[1] === 0xfe
      ? 'utf-16le'
      : data[0] === 0xfe && data[1] === 0xff
        ? 'utf-16be'
        : 'utf-8';
  try {
    // TextDecoder removes the byte order mark.
    return { text: new TextDecoder(encoding, { fatal: encoding === 'utf-8' }).decode(data), guessed: false };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(data), guessed: true };
  }
}

/** Picks the delimiter that occurs most often outside quotes in the first line. */
export function sniffDelimiter(text: string): string {
  const counts = new Map([
    [',', 0],
    [';', 0],
    ['\t', 0],
    ['|', 0],
  ]);
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (ch === '\n' || ch === '\r') break;
    else if (counts.has(ch)) counts.set(ch, counts.get(ch)! + 1);
  }
  let best = ',';
  for (const [ch, n] of counts) if (n > counts.get(best)!) best = ch;
  return best;
}

const CSV_PROBLEMS: Record<string, string> = {
  CSV_QUOTE_NOT_CLOSED: 'a quoted cell is never closed. Look for a missing or extra " character',
  CSV_INVALID_CLOSING_QUOTE:
    'a " character appears in the middle of a cell. Quotes inside a cell must be doubled ("")',
  CSV_MAX_RECORD_SIZE:
    'one row is larger than 2 MB. Look for a missing " character that makes many rows run together',
};

function openCsv(file: UploadedFile): SourceFile {
  if (file.data.length === 0)
    return { ok: false, problem: 'The file is empty. Upload the filled-in template.' };
  const extension = /\.(xlsx|xlsm|xls)$/i.exec(file.name)?.[0].toLowerCase();
  const decoded = decodeText(file.data);
  if (/^\s*<(?:!doctype html|html|table|\?xml)/i.test(decoded.text.slice(0, 512))) {
    return {
      ok: false,
      problem: `This file is a web page or XML export, not a real Excel workbook. ${RESAVE}`,
    };
  }
  if (extension) {
    return {
      ok: false,
      problem: `This file is named ${extension} but contains plain text (CSV). Renaming a file does not convert it. Give it the extension .csv, or open it in Excel and choose File > Save As > "Excel Workbook (*.xlsx)".`,
    };
  }
  const warnings =
    decoded.guessed && /[\u0080-\uffff]/.test(decoded.text)
      ? [
          'This CSV file is not saved as UTF-8, so accented letters and symbols (₹, “ ”) may be wrong. In Excel, choose "CSV UTF-8 (Comma delimited)" when saving.',
        ]
      : [];

  // Excel understands (and some tools write) a first line that names the delimiter.
  const hint = /^sep=(.)\r?\n/i.exec(decoded.text);
  const text = hint ? decoded.text.slice(hint[0].length) : decoded.text;
  const firstRow = hint ? 2 : 1;
  let records: string[][];
  try {
    records = parseCsv(text, {
      delimiter: hint?.[1] ?? sniffDelimiter(text),
      // Rows often lack their trailing empty columns, and Excel takes a quote inside an unquoted cell literally.
      relax_column_count: true,
      relax_quotes: true,
      max_record_size: MAX_CSV_RECORD_CHARS,
      to: MAX_SHEET_ROWS + 1,
    });
  } catch (err) {
    if (!(err instanceof CsvError)) throw err;
    const line = typeof err.lines === 'number' ? ` (around line ${err.lines + firstRow - 1})` : '';
    return {
      ok: false,
      problem: `The CSV file could not be read${line}: ${CSV_PROBLEMS[err.code] ?? 'it is not valid CSV'}. Saving the file from Excel as "CSV UTF-8 (Comma delimited)" avoids this.`,
    };
  }
  if (records.length > MAX_SHEET_ROWS) {
    return {
      ok: false,
      problem: `This file has more than ${MAX_SHEET_ROWS.toLocaleString('en-US')} rows. Delete the empty rows or split the file, and upload it again.`,
    };
  }
  const rows: SourceRow[] = [];
  records.forEach((record, i) => {
    if (record.every((value) => value.trim() === '')) return;
    const cell = (column: number) => textCell(record[column - 1]);
    rows.push({
      // The record number is the row Excel shows when it opens the file, even after multi-line cells.
      rowNumber: i + firstRow,
      hidden: false,
      cell,
      filled: () =>
        record
          .map((value, c) => ({ column: c + 1, cell: textCell(value) }))
          .filter((c) => c.cell.kind !== 'empty'),
    });
  });
  return { ok: true, sheets: [{ name: CSV_SHEET_NAME, hidden: false, merges: [], rows }], warnings };
}

function textCell(value: string | undefined): NormCell {
  return value ? { text: normalizeNewlines(value), kind: 'string', notes: [] } : EMPTY_CELL;
}
