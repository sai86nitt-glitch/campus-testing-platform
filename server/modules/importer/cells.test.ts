import type ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  cleanText,
  codeWarnings,
  columnLetter,
  formatNumber,
  isNearMiss,
  normalizeCell,
  normalizeHeader,
  normalizeNewlines,
  normalizeSheetName,
  normalizeValue,
  parseNumberCell,
} from './cells';
import { fixture, load } from './testing';

type Expected = [text: string, kind: string, extra?: { num?: number; fromFormula?: boolean; note?: boolean }];

/** Fixtures have a label in column A and the cell under test in column B. */
async function checkShapes(file: string, expected: Record<string, Expected>): Promise<ExcelJS.Worksheet> {
  const ws = (await load(fixture(file))).worksheets[0]!;
  const seen = new Set<string>();
  ws.eachRow((row) => {
    const label = String(row.getCell(1).value);
    const wanted = expected[label];
    if (!wanted) return;
    seen.add(label);
    const [text, kind, extra = {}] = wanted;
    const cell = normalizeCell(row.getCell(2));
    expect.soft({ label, text: cell.text, kind: cell.kind }).toEqual({ label, text, kind });
    if (extra.num !== undefined) expect.soft(cell.num, label).toBe(extra.num);
    if (extra.fromFormula !== undefined) expect.soft(cell.fromFormula, label).toBe(extra.fromFormula);
    if (extra.note !== undefined) expect.soft(cell.notes.length > 0, label).toBe(extra.note);
  });
  expect(Object.keys(expected).filter((label) => !seen.has(label))).toEqual([]);
  return ws;
}

describe('normalizeCell', () => {
  it('reads every cell shape of a hand-written workbook (shared strings, escapes, cached formulas)', async () => {
    const formula = { fromFormula: true };
    const ws = await checkShapes('shapes-raw.xlsx', {
      'ss plain': ['hello', 'string'],
      'ss CRLF as _x000D_ + LF (how Excel stores CRLF)': ['line1\nline2\n    indented\n', 'string'],
      'ss escaped literal _x005F_x000D_ (user typed _x000D_)': ['literal _x000D_ here', 'string'],
      'ss lowercase hex _x000d_': ['a\nb', 'string'],
      'ss tab as _x0009_': ['a\tb', 'string'],
      'ss numeric char refs &#13;&#10;': ['x\ny', 'string'],
      'ss rich text with _x000D_ in runs': ['Hello bold\ntail', 'string'],
      'ss with phonetic run (rPh) - Japanese Excel': ['東京', 'string'],
      'ss leading/trailing whitespace preserved': ['    def f():\n\treturn 1  ', 'string'],
      'ss whitespace only': ['   ', 'string'],
      'ss empty <t/>': ['', 'empty'],
      'ss xml entities': ['a < b && c > d "q"', 'string'],
      'inline plain': ['inline', 'string'],
      'inline with _x000D_ escape': ['line1\nline2', 'string'],
      'inline with &#13; char ref': ['line1\nline2', 'string'],
      'inline rich text': ['Hello bold', 'string'],
      'inline empty': ['', 'empty'],
      'inline xml entities': ['a < b & c', 'string'],
      'formula numeric cached': ['3', 'number', { num: 3, ...formula }],
      'formula string cached (t=str)': ['ab', 'string', formula],
      'formula string cached with _x000D_': ['a_x000D_b', 'string'],
      'formula bool cached': ['TRUE', 'boolean', formula],
      'formula error cached': ['#DIV/0!', 'error', formula],
      'formula no cached value': ['', 'empty', { ...formula, note: true }],
      'formula empty string result': ['', 'empty', { ...formula, note: true }],
      'formula zero result': ['0', 'number', { num: 0, ...formula }],
      'formula date result (date style)': ['2026-01-15', 'date', formula],
      'shared formula master': ['21', 'number', { num: 21 }],
      'shared formula slave': ['20', 'number', { num: 20, ...formula }],
      'array formula': ['3', 'number', { num: 3 }],
      'plain t=str without formula': ['str value', 'string'],
      'error value #DIV/0!': ['#DIV/0!', 'error'],
      'error value #N/A': ['#N/A', 'error'],
      'bool true': ['TRUE', 'boolean'],
      'bool false': ['FALSE', 'boolean'],
      'number 3': ['3', 'number', { num: 3 }],
      'number 3.0': ['3', 'number', { num: 3 }],
      'number 3.5 style 0.00': ['3.50', 'number', { num: 3.5 }],
      'number 3 style 0.00 (shown 3.00)': ['3.00', 'number', { num: 3 }],
      'number 2.5 style 0.000': ['2.500', 'number', { num: 2.5 }],
      'number 0.5 style 0%': ['50%', 'number', { num: 0.5 }],
      'number 42 style @ (text format)': ['42', 'number', { num: 42 }],
      'number 1.1000000000000001 (float artefact)': ['1.1', 'number', { num: 1.1 }],
      'number 0.30000000000000004': ['0.3', 'number', { num: 0.3 }],
      'number 1.0E-2 scientific': ['0.01', 'number', { num: 0.01 }],
      'number 1E+21': ['1E+21', 'number'],
      'number 123456789012 (phone-like)': ['123456789012', 'number'],
      'number -0': ['0', 'number'],
      'date serial 46037 style 14': ['2026-01-15', 'date', { note: true }],
      'datetime serial style custom': ['2026-01-15 09:30:00', 'date'],
      'time-only serial 0.5 style custom': ['12:00:00', 'date'],
      'styled empty cell': ['', 'empty'],
      'hyperlink on shared string': ['Docs link', 'string'],
      'hyperlink on rich text': ['Rich link', 'string'],
      'merge master (B:C x 2 rows)': ['merged master', 'string'],
      'merge slave row': ['', 'empty'],
    });
    // ExcelJS repeats the value over the merged block; only the top-left cell holds it.
    const right = ws.getCell(ws.actualRowCount - 1, 3);
    expect(right.value).toBe('merged master');
    expect(normalizeCell(right).kind).toBe('empty');
  });

  it('reads every cell shape of a workbook written by openpyxl (inline strings)', async () => {
    const ws = await checkShapes('shapes-openpyxl.xlsx', {
      'plain string': ['plain', 'string'],
      'int 3': ['3', 'number', { num: 3 }],
      'float 3.0': ['3', 'number', { num: 3 }],
      'float 3.5 fmt 0.00': ['3.50', 'number', { num: 3.5 }],
      'bool TRUE': ['TRUE', 'boolean'],
      'bool FALSE': ['FALSE', 'boolean'],
      datetime: ['2026-01-15 09:30:00', 'date'],
      date: ['2026-01-15', 'date'],
      time: ['14:05:00', 'date'],
      'rich text': ['Hello bold and\nsecond line', 'string'],
      hyperlink: ['Click here', 'string'],
      'formula no cache': ['', 'empty', { fromFormula: true, note: true }],
      'error #N/A': ['#N/A', 'error'],
      'CRLF text': ['line1\nline2\n    indented\n', 'string'],
      'lone CR text': ['a\nb', 'string'],
      'leading tab': ['\tx = 1', 'string'],
      'leading spaces': ['    return x', 'string'],
      padded: ['  padded  ', 'string'],
      'numeric string 007': ['007', 'string'],
      'float 0.1+0.2': ['0.3', 'number', { num: 0.3 }],
      'big int': ['12345678901234570000', 'number'],
      '1e21': ['1E+21', 'number'],
      'percent 0.5 fmt 0%': ['50%', 'number', { num: 0.5 }],
      unicode: ['naïve — “quotes” ₹ 你好 😀', 'string'],
      nbsp: ['a\u00a0b\u00a0', 'string'],
      'empty string': ['', 'empty'],
      'string TRUE': ['TRUE', 'string'],
      'literal _x000D_': ['keep _x000D_ literal', 'string'],
      negative: ['-2.5', 'number', { num: -2.5 }],
      small: ['0.000001234', 'number'],
      '3.50 fmt 0.00': ['3.50', 'number', { num: 3.5 }],
      'int 42 text fmt @': ['42', 'number', { num: 42 }],
      '1/3': ['0.333333333333333', 'number'],
      'long 32767': ['L'.repeat(32767), 'string'],
    });
    expect(normalizeCell(ws.getCell('D2')).text).toBe('merged value');
    for (const slave of ['E2', 'D3', 'G4'])
      expect(normalizeCell(ws.getCell(slave)).kind, slave).toBe('empty');
  });
});

describe('normalizeValue', () => {
  it('keeps the falsy formula results that ExcelJS drops from cell.value', () => {
    expect(normalizeValue({ formula: 'A1-1' }, undefined, 0).text).toBe('0');
    expect(normalizeValue({ formula: '1=2' }, undefined, false).text).toBe('FALSE');
    expect(normalizeValue({ sharedFormula: 'A1', result: 'x\r\ny' }).text).toBe('x\ny');
  });

  it('handles empty and odd shapes', () => {
    for (const value of [null, undefined, '', { richText: [] }, { unexpected: 1 }]) {
      expect(normalizeValue(value).kind).toBe('empty');
    }
    expect(normalizeValue({ text: '', hyperlink: 'mailto:hr@example.com' }).text).toBe('hr@example.com');
    expect(normalizeValue(new Date(NaN)).text).toBe('');
  });

  it('falls back to the plain number, with a note, for formats it does not know', () => {
    const cell = normalizeValue(1234.5, '"₹"#,##0.00');
    expect(cell.text).toBe('1234.5');
    expect(cell.notes).toHaveLength(1);
  });
});

describe('numbers', () => {
  it.each([
    [1234567.891, '#,##0.00', '1,234,567.89'],
    [0.12345, '0.00%', '12.35%'],
    [2.5, '0', '3'],
    [100, 'General', '100'],
    [1e-7, undefined, '0.0000001'],
    [2, '0.00;[Red]-0.00', '2.00'],
    [9876543210, '000000000000', '009876543210'],
  ])('formats %s as %s', (n, format, text) => {
    expect(formatNumber(n, format)).toEqual({ text, applied: true });
  });

  it.each(['2', ' 2.5 ', '.5', '+3', '-1.'])('accepts the text %j', (text) => {
    expect(parseNumberCell({ text, kind: 'string', notes: [] })).toEqual({ ok: true, value: Number(text) });
  });

  it.each(['1,5', '2 marks', '50%', '1e3', 'TRUE', ''])('refuses the text %j', (text) => {
    expect(parseNumberCell({ text, kind: 'string', notes: [] }).ok).toBe(false);
  });
});

describe('cleanText', () => {
  it('text: trims the ends, keeps the interior', () => {
    expect(cleanText('\n  Q?\r\n\r\n```python\r\nfor i in x:\r\n    print(i)\r\n```  \n\n', 'text')).toBe(
      'Q?\n\n```python\nfor i in x:\n    print(i)\n```',
    );
    expect(cleanText('line one  \nline two', 'text')).toBe('line one  \nline two');
  });

  it('line: trims, and turns line breaks into spaces', () => {
    expect(cleanText('\u00a0 Campus \n drive\u00a0', 'line')).toBe('Campus drive');
  });

  it('code: keeps indentation, drops blank lines at the top and white space at the end', () => {
    expect(cleanText('\n\n    def f():\r\n\treturn 1\n\n\n', 'code')).toBe('    def f():\n\treturn 1\n');
    expect(cleanText('  \n ', 'code')).toBe('');
  });

  it('stdin: is data, so only a missing final newline is added', () => {
    expect(cleanText('3\n4', 'stdin')).toBe('3\n4\n');
    expect(cleanText('  3 4 \r\n\r\n5\n', 'stdin')).toBe('  3 4 \n\n5\n');
    // Two empty strings as the last inputs: dropping the blank lines would make input() fail.
    expect(cleanText('2\n\n\n', 'stdin')).toBe('2\n\n\n');
    expect(cleanText('', 'stdin')).toBe('');
    expect(cleanText('   ', 'stdin')).toBe('   \n');
  });

  it('expected: keeps leading spaces, drops trailing white space', () => {
    expect(cleanText('  *\n ***\n\n \n', 'expected')).toBe('  *\n ***');
  });

  it('removes zero-width spaces but not the joiners of emoji and Indic scripts', () => {
    expect(cleanText('\u200bA\ufeff', 'line')).toBe('A');
    expect(cleanText('👨‍👩‍👧 क्‍ष', 'text')).toBe('👨‍👩‍👧 क्‍ष');
  });

  it('stays fast on a long run of spaces', () => {
    const text = `a${' '.repeat(200_000)}b`;
    const start = performance.now();
    for (const mode of ['text', 'line', 'code', 'stdin', 'expected'] as const) cleanText(text, mode);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

it('normalizeNewlines only removes _x000D_ that is half of a CRLF', () => {
  expect(normalizeNewlines('a\r\nb\rc')).toBe('a\nb\nc');
  expect(normalizeNewlines('a_x000D_\nb_x000d_\n')).toBe('a\nb\n');
  for (const literal of ['_x000D_', 'ends with _x000D_', 'a _x000D_ b']) {
    expect(normalizeNewlines(literal)).toBe(literal);
  }
});

it('codeWarnings finds what copy-paste does to Python', () => {
  expect(codeWarnings('def f():\n    x = “hi”\n\treturn x\n')).toHaveLength(2);
  expect(codeWarnings('x\u00a0= 1\n')).toHaveLength(1);
  expect(codeWarnings('def f():\n    return "ok"\n')).toEqual([]);
});

describe('headers and names', () => {
  it.each([
    [' Correct  Answer* ', 'correct answer'],
    ['Time Limit (sec)', 'time limit'],
    ['Neg. Marks', 'neg marks'],
    ['Ｏｐｔｉｏｎ\u00a0Ａ', 'option a'],
    ['E-mail', 'e mail'],
  ])('normalizeHeader(%j)', (raw, expected) => {
    expect(normalizeHeader(raw)).toBe(expected);
  });

  it('normalises sheet names and column letters', () => {
    expect(normalizeSheetName(' coding_Test-cases ')).toBe('codingtestcases');
    expect([1, 26, 27, 703].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AAA']);
  });

  it('isNearMiss allows two typing mistakes', () => {
    expect(isNearMiss('corect answer', 'correct answer')).toBe(true);
    expect(isNearMiss('answre', 'answer')).toBe(true);
    expect(isNearMiss('question', 'option a')).toBe(false);
  });
});
