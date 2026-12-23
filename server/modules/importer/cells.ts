/**
 * Cell-level helpers for the importers: turn any ExcelJS cell value into the text its author saw, clean
 * that text by the rules of its column, and normalise headers. Behaviour was verified against files written
 * by Excel, LibreOffice, openpyxl and ExcelJS 4.4.0.
 */
import type { Cell } from 'exceljs';

export type CellKind = 'empty' | 'string' | 'number' | 'boolean' | 'date' | 'error';

export interface NormCell {
  /** Text as the author saw it, with LF line breaks. Not trimmed: the column's rule is applied later. */
  text: string;
  kind: CellKind;
  /** The underlying number of number cells and of numeric formula results. */
  num?: number;
  /** The value is the cached result of a formula (kind 'empty' = the file holds no result). */
  fromFormula?: boolean;
  /** Lossy or surprising conversions, shown to the author as warnings. */
  notes: string[];
}

export const EMPTY_CELL: NormCell = Object.freeze({ text: '', kind: 'empty', notes: [] }) as NormCell;

export const isBlank = (cell: NormCell): boolean => cell.kind === 'empty' || cell.text.trim() === '';

// ───────────────────────────── text ─────────────────────────────

/**
 * CRLF / CR → LF. ExcelJS decodes the `_x000D_` escape of shared strings but not that of inline strings and
 * cached formula results, so a leftover escape is removed when it sits directly before a line feed, i.e.
 * when it is unmistakably half of a CRLF. A literal "_x000D_" elsewhere in a text survives.
 */
export function normalizeNewlines(s: string): string {
  if (!s.includes('\r') && !s.includes('_x000')) return s;
  return s.replace(/_x000[dD]_(?=\n)/g, '').replace(/\r\n?/g, '\n');
}

/** Zero-width characters that sneak in when text is pasted from web pages or Word. */
const INVISIBLE_RE = /[\u200B\u2060\uFEFF]/g;
/**
 * The zero-width (non-)joiners are only dropped from key-like cells: in running text they are part of
 * emoji sequences and of Indic scripts.
 */
const JOINER_RE = /[\u200C\u200D]/g;

/** For key-like cells (headers, Ref, Correct Answer, emails, numbers): NFKC, one kind of space, trimmed. */
export function cleanKey(s: string): string {
  return s.normalize('NFKC').replace(INVISIBLE_RE, '').replace(JOINER_RE, '').replace(/\s+/g, ' ').trim();
}

export type TextMode = 'text' | 'line' | 'code' | 'stdin' | 'expected';

/**
 * Trimming rules per kind of column:
 * - text: Markdown and options. Both ends are trimmed, the interior (code fences!) is kept.
 * - line: names and labels. Like text, but line breaks become spaces.
 * - code: leading blank lines and trailing white space are dropped, indentation is kept, one final newline.
 * - stdin: kept as typed; a missing final newline is added because it cannot be seen in a cell and
 *   programs that read line by line expect it.
 * - expected: trailing white space is dropped (the grader ignores it), leading white space is kept.
 */
export function cleanText(raw: string, mode: TextMode): string {
  const s = normalizeNewlines(raw).replace(INVISIBLE_RE, '');
  switch (mode) {
    case 'text':
      return s.trim();
    case 'line':
      return s
        .split('\n')
        .map((part) => part.trim())
        .filter(Boolean)
        .join(' ');
    case 'code': {
      const code = s.replace(/^(?:[ \t]*\n)+/, '').trimEnd();
      return code === '' ? '' : `${code}\n`;
    }
    case 'stdin':
      return s === '' || s.endsWith('\n') ? s : `${s}\n`;
    case 'expected':
      return s.trimEnd();
  }
}

/** Shortens text for use inside a message. */
export function excerpt(s: string, max = 40): string {
  const oneLine = s.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

/** Problems that Excel, Word and web copy-paste typically introduce into Python source. */
export function codeWarnings(code: string): string[] {
  const out: string[] = [];
  if (/[\u2018\u2019\u201C\u201D]/.test(code)) {
    out.push('contains curly quotes (“ ” ‘ ’). Python needs straight quotes');
  }
  if (code.includes('\u00A0')) {
    out.push('contains non-breaking spaces, which Python rejects. Retype those spaces');
  }
  const lines = code.split('\n');
  const tabs = lines.some((l) => /^\t+/.test(l));
  const spaces = lines.some((l) => /^ +\S/.test(l));
  const mixed = lines.some((l) => /^( +\t|\t+ )/.test(l));
  if ((tabs && spaces) || mixed) {
    out.push('mixes tabs and spaces for indentation, so Python may raise a TabError');
  }
  return out;
}

// ───────────────────────────── numbers and dates ─────────────────────────────

/** Removes binary floating point artefacts the way Excel does (15 significant digits). */
export function cleanFloat(n: number): number {
  return !Number.isFinite(n) || Number.isInteger(n) ? n : Number(n.toPrecision(15));
}

/** Excel's "General" display without its scientific notation: 3.0 → "3", 1e-7 → "0.0000001". */
export function formatGeneral(n: number): string {
  const clean = cleanFloat(n);
  if (Object.is(clean, -0)) return '0';
  const s = String(clean);
  if (!s.includes('e')) return s;
  if (Math.abs(clean) < 1e21 && Math.abs(clean) >= 1e-15) {
    return clean.toLocaleString('en-US', { useGrouping: false, maximumSignificantDigits: 15 });
  }
  return s.replace('e', 'E');
}

/**
 * Applies the simple number formats an author is likely to have used, so that the text matches what the
 * sheet shows: 0, 0.00, #,##0.00, 0%, 0000000000. Any other format falls back to General (`applied: false`).
 */
export function formatNumber(n: number, numFmt?: string | null): { text: string; applied: boolean } {
  if (!numFmt || numFmt === 'General' || numFmt === '@') return { text: formatGeneral(n), applied: true };
  const positive = (numFmt.split(';')[0] ?? '').replace(/\[[^\]]*]/g, '').trim();
  const m = /^(#,##)?(0{1,20})(?:\.(0{1,20}))?(%)?$/.exec(positive);
  if (!m) return { text: formatGeneral(n), applied: false };
  const [, grouping, integerDigits = '0', decimals = '', percent = ''] = m;
  const text = cleanFloat(percent ? n * 100 : n).toLocaleString('en-US', {
    useGrouping: Boolean(grouping),
    minimumIntegerDigits: integerDigits.length,
    minimumFractionDigits: decimals.length,
    maximumFractionDigits: decimals.length,
  });
  return { text: text + percent, applied: true };
}

/** ExcelJS returns dates whose UTC fields are the wall-clock time the author typed. */
function formatDate(d: Date): string {
  if (Number.isNaN(d.getTime())) return '';
  const [date = '', time = ''] = d.toISOString().slice(0, 19).split('T');
  // Serial 0 (1899-12-30) is a time of day without a date.
  if (date === '1899-12-30') return time;
  return time === '00:00:00' ? date : `${date} ${time}`;
}

export type NumberResult = { ok: true; value: number } | { ok: false; reason: string };

/** Accepts number cells and text that is a plain decimal; refuses "1,5", "2 marks", "50%", dates and booleans. */
export function parseNumberCell(cell: NormCell): NumberResult {
  if (cell.kind === 'number' && cell.num !== undefined) return { ok: true, value: cell.num };
  if (cell.kind === 'date') {
    return { ok: false, reason: `Excel turned this cell into a date ("${cell.text}"). Type a plain number` };
  }
  if (cell.kind === 'error') return { ok: false, reason: `the cell contains the Excel error ${cell.text}` };
  const t = cleanKey(cell.text);
  if (/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(t)) return { ok: true, value: cleanFloat(Number(t)) };
  if (/^[+-]?\d+,\d+$/.test(t)) {
    return {
      ok: false,
      reason: `"${t}" uses a comma. Use a dot for decimals, for example ${t.replace(',', '.')}`,
    };
  }
  return { ok: false, reason: `"${excerpt(t, 30)}" is not a number` };
}

export function hasAtMostDecimals(n: number, decimals: number): boolean {
  const scaled = n * 10 ** decimals;
  return Math.abs(Math.round(scaled) - scaled) < 1e-9;
}

// ───────────────────────────── cell values ─────────────────────────────

/**
 * Normalises a raw ExcelJS value. For formula cells pass `cell.result` as `result`: `cell.value.result`
 * drops falsy results (0, false) in ExcelJS 4.4.0.
 */
export function normalizeValue(value: unknown, numFmt?: string | null, result?: unknown): NormCell {
  if (value === null || value === undefined || value === '') return EMPTY_CELL;
  if (typeof value === 'string') return { text: normalizeNewlines(value), kind: 'string', notes: [] };
  if (typeof value === 'number') {
    const { text, applied } = formatNumber(value, numFmt);
    const notes = applied
      ? []
      : [`the number format "${numFmt}" was not applied, the plain number ${text} is used`];
    return { text, kind: 'number', num: cleanFloat(value), notes };
  }
  if (typeof value === 'boolean') return { text: value ? 'TRUE' : 'FALSE', kind: 'boolean', notes: [] };
  if (value instanceof Date) {
    const text = formatDate(value);
    const note = `Excel stored this cell as a date or time and it is read as "${text}". Format the cell as Text if you typed something else (such as 1/2 or 3-4)`;
    return { text, kind: 'date', notes: [note] };
  }
  const v = value as Record<string, unknown>;
  if (typeof v.error === 'string') return { text: v.error, kind: 'error', notes: [] };
  if (Array.isArray(v.richText)) {
    const runs = v.richText as { text?: unknown }[];
    return normalizeValue(runs.map((run) => (typeof run.text === 'string' ? run.text : '')).join(''));
  }
  if (v.formula !== undefined || v.sharedFormula !== undefined) {
    const inner = normalizeValue(result ?? v.result, numFmt);
    if (inner.kind !== 'empty') return { ...inner, fromFormula: true };
    const note =
      'the cell contains a formula without a saved result and is treated as empty. Type the value instead';
    return { text: '', kind: 'empty', fromFormula: true, notes: [note] };
  }
  if (typeof v.hyperlink === 'string' || v.text !== undefined) {
    const label = normalizeValue(v.text, numFmt);
    if (label.kind !== 'empty') return label;
    return normalizeValue(typeof v.hyperlink === 'string' ? v.hyperlink.replace(/^mailto:/i, '') : '');
  }
  return EMPTY_CELL;
}

export function normalizeCell(cell: Cell): NormCell {
  // ExcelJS reports the master's value for every cell of a merged block; only the top-left one holds it.
  if (cell.isMerged && cell.master.address !== cell.address) return EMPTY_CELL;
  return normalizeValue(cell.value, cell.numFmt, cell.result);
}

// ───────────────────────────── headers and sheet names ─────────────────────────────

/** " Correct  Answer* " → "correct answer", "Time Limit (sec)" → "time limit", "E-mail" → "e mail". */
export function normalizeHeader(raw: string): string {
  return cleanKey(raw)
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** "Coding Test Cases" / "coding_test-cases" → "codingtestcases" */
export function normalizeSheetName(raw: string): string {
  return cleanKey(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/** 1 → "A", 27 → "AA" */
export function columnLetter(index: number): string {
  let letters = '';
  for (let n = index; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

/** True when two header names differ by at most two typing mistakes (Levenshtein distance). */
export function isNearMiss(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 2) return false;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      current.push(Math.min(previous[j]! + 1, current[j - 1]! + 1, substitution));
    }
    previous = current;
  }
  return previous[b.length]! <= 2;
}
