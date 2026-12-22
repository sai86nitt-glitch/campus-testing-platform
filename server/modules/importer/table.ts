/**
 * From sheets to rows of named columns: finds the header row, matches headers to columns, reports layout
 * problems and offers typed readers that turn a bad cell into an issue on its row and column.
 */
import type { ImportIssue } from '../../../shared/types';
import {
  cleanKey,
  cleanText,
  columnLetter,
  EMPTY_CELL,
  excerpt,
  hasAtMostDecimals,
  isBlank,
  isNearMiss,
  normalizeHeader,
  normalizeSheetName,
  parseNumberCell,
  type NormCell,
  type TextMode,
} from './cells';
import type { SourceRow, SourceSheet } from './source';

export interface ColumnDef {
  key: string;
  /** Header text in the template, without the asterisk of required columns. */
  header: string;
  required?: boolean;
  /** Other accepted spellings. Case, spacing, punctuation and text in parentheses never matter. */
  aliases: string[];
  kind: 'text' | 'line' | 'code' | 'number' | 'choice';
  /** Values of the drop-down of a `choice` column. */
  choices?: string[];
  width: number;
  /** Guidance shown as a comment on the header cell and in the Instructions sheet. */
  note: string;
  /** Understood when present but not part of the template. */
  extra?: boolean;
}

export interface SheetDef {
  name: string;
  columns: ColumnDef[];
  /** Whether a row is one of the template's marked examples; `text` returns a cell's text by column key. */
  isExample(text: (key: string) => string): boolean;
  /**
   * What to do when two headers mean the same optional column ("Roll No" and "Enrollment No"): refuse the
   * sheet (default), or use one of them, preferably the one spelled like the template, and warn.
   */
  repeatedColumns?: 'refuse' | 'warn';
}

// ───────────────────────────── issues ─────────────────────────────

export class IssueList {
  private readonly errors: ImportIssue[] = [];
  private readonly warnings: ImportIssue[] = [];

  error(sheet: string, row: number | null, column: string | null, message: string): void {
    this.errors.push({ level: 'error', sheet, row, column, message });
  }
  warn(sheet: string, row: number | null, column: string | null, message: string): void {
    this.warnings.push({ level: 'warning', sheet, row, column, message });
  }
  get errorCount(): number {
    return this.errors.length;
  }
  /** Errors first, each group in the order of discovery (sheet by sheet, top to bottom). */
  summary(): { issues: ImportIssue[]; errorCount: number; warningCount: number } {
    return {
      issues: [...this.errors, ...this.warnings],
      errorCount: this.errors.length,
      warningCount: this.warnings.length,
    };
  }
}

// ───────────────────────────── header row ─────────────────────────────

/** Title rows above the header are common, so the header may be in any of the first rows. */
const HEADER_SCAN_ROWS = 10;

/** Serial-number columns are part of almost every hand-made list and not worth a warning. */
const SILENTLY_IGNORED_HEADERS = new Set([
  '',
  's no',
  'sno',
  'sl no',
  'slno',
  'sr no',
  'srno',
  'serial no',
  'serial number',
  'no',
]);

/** Sheets that are never read and never reported. */
const DOCUMENTATION_SHEETS = new Set([
  'instructions',
  'instruction',
  'readme',
  'help',
  'howto',
  'guide',
  'notes',
  'lists',
  'about',
]);
export const isDocumentationSheet = (name: string): boolean =>
  DOCUMENTATION_SHEETS.has(normalizeSheetName(name));

export interface HeaderMatch {
  row: number;
  /** Column key → 1-based column number. */
  columns: Map<string, number>;
  unknown: { column: number; text: string }[];
  repeated: { def: ColumnDef; used: number; other: number }[];
}

const headerLookups = new WeakMap<SheetDef, Map<string, ColumnDef>>();

/** Normalised header → column. */
export function headerLookup(def: SheetDef): Map<string, ColumnDef> {
  let lookup = headerLookups.get(def);
  if (!lookup) {
    lookup = new Map();
    for (const column of def.columns) {
      for (const spelling of [column.header, ...column.aliases])
        lookup.set(normalizeHeader(spelling), column);
    }
    headerLookups.set(def, lookup);
  }
  return lookup;
}

function matchHeader(def: SheetDef, row: SourceRow): HeaderMatch {
  const lookup = headerLookup(def);
  const match: HeaderMatch = { row: row.rowNumber, columns: new Map(), unknown: [], repeated: [] };
  for (const { column, cell } of row.filled()) {
    const text = cleanKey(cell.text);
    if (!text) continue;
    const normalized = normalizeHeader(text);
    const known = lookup.get(normalized);
    if (!known) {
      if (!SILENTLY_IGNORED_HEADERS.has(normalized)) match.unknown.push({ column, text });
      continue;
    }
    const used = match.columns.get(known.key);
    if (used === undefined) {
      match.columns.set(known.key, column);
    } else if (def.repeatedColumns === 'warn' && normalized === normalizeHeader(known.header)) {
      match.columns.set(known.key, column);
      match.repeated.push({ def: known, used: column, other: used });
    } else {
      match.repeated.push({ def: known, used, other: column });
    }
  }
  return match;
}

/** The first row near the top of the sheet that `accept` takes for a header row. */
export function findHeader(
  def: SheetDef,
  sheet: SourceSheet,
  accept: (match: HeaderMatch) => boolean,
): HeaderMatch | null {
  for (const row of sheet.rows) {
    if (row.rowNumber > HEADER_SCAN_ROWS) break;
    const match = matchHeader(def, row);
    if (accept(match)) return match;
  }
  return null;
}

/** The template's header row in words, for messages about a missing header. */
export function describeColumns(def: SheetDef): string {
  return def.columns
    .filter((c) => !c.extra)
    .map((c) => (c.required ? `${c.header}*` : c.header))
    .join(', ');
}

/** Reports missing, repeated and unknown columns. Returns false when the sheet cannot be read. */
function checkHeader(def: SheetDef, sheet: string, header: HeaderMatch, issues: IssueList): boolean {
  let usable = true;
  const { row, unknown } = header;
  for (const { def: column, used, other } of header.repeated) {
    if (def.repeatedColumns === 'warn' && !column.required) {
      issues.warn(
        sheet,
        row,
        column.header,
        `Columns ${columnLetter(used)} and ${columnLetter(other)} both look like "${column.header}". Column ${columnLetter(used)} was used.`,
      );
      continue;
    }
    const where = `columns ${columnLetter(used)} and ${columnLetter(other)}`;
    issues.error(
      sheet,
      row,
      column.header,
      `The column "${column.header}" appears twice (${where}). Remove or rename one of them.`,
    );
    usable = false;
  }
  const explained = new Set<number>();
  for (const column of def.columns) {
    if (!column.required || header.columns.has(column.key)) continue;
    const near = unknown.find((u) => isNearMiss(normalizeHeader(u.text), normalizeHeader(column.header)));
    if (near) explained.add(near.column);
    const hint = near
      ? ` Column ${columnLetter(near.column)} is named "${excerpt(near.text)}". Did you mean "${column.header}"?`
      : '';
    issues.error(
      sheet,
      row,
      column.header,
      `The required column "${column.header}" is missing from the header row (row ${row}).${hint}`,
    );
    usable = false;
  }
  const ignored = unknown.filter((u) => !explained.has(u.column));
  if (ignored.length > 0) {
    const names = ignored.slice(0, 8).map((u) => `"${excerpt(u.text)}" (${columnLetter(u.column)})`);
    const more = ignored.length > names.length ? ` and ${ignored.length - names.length} more` : '';
    issues.warn(sheet, row, null, `These columns are not used and were ignored: ${names.join(', ')}${more}.`);
  }
  return usable;
}

// ───────────────────────────── rows ─────────────────────────────

export interface Table {
  sheet: string;
  def: SheetDef;
  columns: Map<string, number>;
  rows: SourceRow[];
  skippedExamples: number;
}

const listRows = (rows: number[]) => `${rows.slice(0, 5).join(', ')}${rows.length > 5 ? ', …' : ''}`;

/** The data rows below the header, or null when the header has problems. At most `maxRows` are returned. */
export function readTable(
  def: SheetDef,
  sheet: SourceSheet,
  header: HeaderMatch,
  maxRows: number,
  issues: IssueList,
): Table | null {
  const { name } = sheet;
  if (header.row > 1 && sheet.rows[0]!.rowNumber < header.row) {
    issues.warn(
      name,
      header.row,
      null,
      `The column headers were found in row ${header.row}. The rows above were ignored.`,
    );
  }
  const usable = checkHeader(def, name, header, issues);
  const merges = sheet.merges.filter((range) => Number(/(\d+)$/.exec(range)?.[1] ?? 0) > header.row);
  if (merges.length > 0) {
    issues.warn(
      name,
      null,
      null,
      `This sheet has merged cells (${merges.slice(0, 3).join(', ')}${merges.length > 3 ? ', …' : ''}). Only the top-left cell of a merged block has a value, the others are read as empty. Unmerge them and fill in every row.`,
    );
  }
  if (!usable) return null;

  const table: Table = { sheet: name, def, columns: header.columns, rows: [], skippedExamples: 0 };
  const lookup = headerLookup(def);
  const hiddenRows: number[] = [];
  for (const row of sheet.rows) {
    if (row.rowNumber <= header.row) continue;
    const text = (key: string) => {
      const column = header.columns.get(key);
      return column === undefined ? '' : row.cell(column).text;
    };
    const filled = [...header.columns.keys()].filter((key) => text(key).trim() !== '');
    if (filled.length === 0) continue;
    if (def.isExample(text)) {
      table.skippedExamples += 1;
      continue;
    }
    if (filled.length > 1 && filled.every((key) => lookup.get(normalizeHeader(text(key)))?.key === key)) {
      issues.warn(name, row.rowNumber, null, 'This row repeats the column headers and was skipped.');
      continue;
    }
    if (table.rows.length >= maxRows) {
      issues.error(
        name,
        row.rowNumber,
        null,
        `This sheet has more than ${maxRows.toLocaleString('en-US')} filled rows. This row and everything below it were left out. Put them in a second file.`,
      );
      break;
    }
    if (row.hidden) hiddenRows.push(row.rowNumber);
    table.rows.push(row);
  }
  if (hiddenRows.length > 0) {
    issues.warn(
      name,
      null,
      null,
      `Hidden rows were read as well (rows ${listRows(hiddenRows)}). Delete them from the file if you do not want them.`,
    );
  }
  return table;
}

export interface NumberRule {
  required?: boolean;
  min?: number;
  /** The value must be greater than this. */
  above?: number;
  max?: number;
  integer?: boolean;
  decimals?: number;
}

/** Marker that truncateForCell (server/lib/xlsx.ts) leaves in cells that were too long for Excel. */
const TRUNCATED_RE = /\n… \[TRUNCATED: [\d,]+ characters in total[^\]]*\]$/;

/** Reads the cells of one row. Each problem becomes an issue on the cell and sets `failed`. */
export class RowReader {
  failed = false;

  constructor(
    private readonly table: Table,
    private readonly row: SourceRow,
    private readonly issues: IssueList,
  ) {}

  get rowNumber(): number {
    return this.row.rowNumber;
  }

  cell(key: string): NormCell {
    const column = this.table.columns.get(key);
    return column === undefined ? EMPTY_CELL : this.row.cell(column);
  }

  private header(key: string): string {
    return this.table.def.columns.find((c) => c.key === key)!.header;
  }

  error(key: string | null, message: string): void {
    this.failed = true;
    this.issues.error(this.table.sheet, this.rowNumber, key && this.header(key), message);
  }

  warn(key: string | null, message: string): void {
    this.issues.warn(this.table.sheet, this.rowNumber, key && this.header(key), message);
  }

  /** Text cleaned by the rule of `mode`; '' when the cell is empty or unusable. */
  text(
    key: string,
    mode: TextMode,
    options: { required?: boolean; maxChars?: number; maxBytes?: number } = {},
  ): string {
    const cell = this.cell(key);
    const header = this.header(key);
    if (cell.kind === 'error') {
      this.error(
        key,
        `${header} contains the Excel error ${cell.text}. Replace the formula with the actual text.`,
      );
      return '';
    }
    for (const note of cell.notes) this.warn(key, `${header}: ${note}.`);
    const value = cleanText(cell.text, mode);
    if (options.required && value.trim() === '') {
      this.error(key, `${header} is required but the cell is empty.`);
      return '';
    }
    if (TRUNCATED_RE.test(value.slice(-200).trimEnd())) {
      this.error(
        key,
        `${header} was cut off when it was exported, because an Excel cell cannot hold the full text. Edit this question in the admin console instead.`,
      );
    } else if (options.maxChars !== undefined && value.length > options.maxChars) {
      const limit = options.maxChars.toLocaleString('en-US');
      this.error(
        key,
        `${header} has ${value.length.toLocaleString('en-US')} characters. The limit is ${limit}.`,
      );
    } else if (options.maxBytes !== undefined && Buffer.byteLength(value) > options.maxBytes) {
      this.error(key, `${header} is larger than ${options.maxBytes / 1024} KB, which is the limit.`);
    }
    return value;
  }

  /** The number in a cell; null when it is empty or not acceptable (`failed` tells which). */
  number(key: string, rule: NumberRule): number | null {
    const cell = this.cell(key);
    const header = this.header(key);
    const reject = (message: string) => {
      this.error(key, message);
      return null;
    };
    // The author clearly meant to give a value, so do not fall back to a default.
    if (cell.fromFormula && cell.kind === 'empty') {
      return reject(
        `${header} contains a formula without a saved result. Type the number instead of a formula.`,
      );
    }
    if (isBlank(cell)) return rule.required ? reject(`${header} is required but the cell is empty.`) : null;
    const parsed = parseNumberCell(cell);
    if (!parsed.ok) return reject(`${header} must be a number: ${parsed.reason}.`);
    const { value } = parsed;
    const found = `(found ${excerpt(cell.text)})`;
    if (rule.above !== undefined && value <= rule.above) {
      return reject(`${header} must be greater than ${rule.above} ${found}.`);
    }
    if (rule.min !== undefined && value < rule.min)
      return reject(`${header} must be at least ${rule.min} ${found}.`);
    if (rule.max !== undefined && value > rule.max) {
      return reject(`${header} must be at most ${rule.max.toLocaleString('en-US')} ${found}.`);
    }
    if (rule.integer && !Number.isInteger(value)) return reject(`${header} must be a whole number ${found}.`);
    if (rule.decimals !== undefined && !hasAtMostDecimals(value, rule.decimals)) {
      return reject(`${header} can have at most ${rule.decimals} decimal places ${found}.`);
    }
    return value;
  }

  /** One of a fixed set of words (lower-case spelling → value); null when empty or not in the set. */
  choice<T>(key: string, accepted: Record<string, T>): T | null {
    const cell = this.cell(key);
    if (isBlank(cell)) return null;
    const word = cleanKey(cell.text).toLowerCase();
    if (Object.hasOwn(accepted, word)) return accepted[word]!;
    const { choices = [] } = this.table.def.columns.find((c) => c.key === key)!;
    this.error(
      key,
      `${this.header(key)} must be one of ${choices.join(', ')} (found "${excerpt(cell.text)}").`,
    );
    return null;
  }
}

/**
 * How many of the items can be sent back in one JSON request: the console posts the preview to the bulk
 * endpoints, which accept `maxBytes` at most.
 */
export function countWithinBytes(items: unknown[], maxBytes: number): number {
  let bytes = 0;
  const index = items.findIndex((item) => (bytes += Buffer.byteLength(JSON.stringify(item)) + 1) > maxBytes);
  return index < 0 ? items.length : index;
}
