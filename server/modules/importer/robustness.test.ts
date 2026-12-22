import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseCandidateFile } from './candidates';
import { buildQuestionTemplate, parseQuestionFile } from './questions';
import { MAX_SHEET_ROWS } from './source';
import { place, rawWorkbook, rawWorkbookEntries, rowsXml, workbook, xlsxFile, zip } from './testing';

const HEADER = ['Question', 'Option A', 'Option B', 'Correct Answer'];
const QUESTION = ['Q?', 'yes', 'no', 'A'];
const MCQ = { name: 'MCQ', rows: rowsXml([HEADER, QUESTION]) };

/** Generous for slow CI machines; without the limits these files take many seconds or exhaust the memory. */
const MAX_MS = 5_000;

async function timed(data: Buffer) {
  const start = performance.now();
  const preview = await parseQuestionFile(xlsxFile(data));
  expect(performance.now() - start).toBeLessThan(MAX_MS);
  return preview;
}

async function expectRefused(data: Buffer, message: RegExp) {
  const questions = await timed(data);
  expect(questions).toMatchObject({ questions: [], errorCount: 1, counts: { total: 0 } });
  expect(questions.issues[0]).toMatchObject({ level: 'error', sheet: '', row: null, column: null });
  expect(questions.issues[0]!.message).toMatch(message);
  const candidates = await parseCandidateFile(xlsxFile(data));
  expect(candidates).toMatchObject({ candidates: [], errorCount: 1 });
  expect(candidates.issues[0]!.message).toMatch(message);
}

describe('files that are not usable workbooks', () => {
  const garbage = () => Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), randomBytes(4_000)]);
  const damagedXml = () => {
    const entries = rawWorkbookEntries([MCQ]);
    entries['xl/worksheets/sheet1.xml'] = '<worksheet><sheetData><row r="1"><c r="A1"';
    return zip(entries);
  };
  const ole = (text = '') =>
    Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(600), Buffer.from(text, 'utf16le')]);

  it.each<[string, () => Buffer | Promise<Buffer>, RegExp]>([
    ['random bytes after a ZIP signature', garbage, /damaged or incomplete/],
    [
      'a truncated workbook',
      async () => (await buildQuestionTemplate()).subarray(0, 6_000),
      /damaged or incomplete/,
    ],
    ['broken sheet XML', damagedXml, /damaged/],
    ['an old .xls file', () => ole(), /old-format Excel file/],
    ['a workbook with a password', () => ole('EncryptedPackage'), /password/],
    ['a Word document', () => zip({ 'word/document.xml': '<x/>' }), /Word document/],
    ['a presentation', () => zip({ 'ppt/presentation.xml': '<x/>' }), /PowerPoint/],
    ['a binary workbook', () => zip({ 'xl/workbook.bin': 'x' }), /\.xlsb/],
    [
      'an OpenDocument spreadsheet',
      () => zip({ mimetype: 'application/vnd.oasis.opendocument.spreadsheet', 'content.xml': '<x/>' }),
      /\.ods/,
    ],
    ['another ZIP archive', () => zip({ 'photo.txt': 'x' }), /ZIP archive/],
    [
      'a ZIP bomb',
      () => zip({ ...rawWorkbookEntries([MCQ]), 'xl/media/image1.png': Buffer.alloc(110 * 1024 * 1024) }),
      /too large to process/,
    ],
    [
      'sheet XML that is too large',
      () =>
        zip({
          ...rawWorkbookEntries([MCQ]),
          'xl/worksheets/sheet1.xml': Buffer.alloc(45 * 1024 * 1024, ' '),
        }),
      /too large to process/,
    ],
  ])('refuses %s with one clear error', async (_name, build, message) => {
    await expectRefused(await build(), message);
  });
});

describe('large sheets', () => {
  const emptyRows = (n: number) => {
    const rows: string[] = [];
    for (let r = 3; r < n + 3; r++) rows.push(`<row r="${r}"><c r="A${r}" s="1"/><c r="B${r}" s="1"/></row>`);
    return rows.join('');
  };

  it('refuses 100,000 rows that only have borders and says how to remove them', async () => {
    const file = rawWorkbook([{ name: 'MCQ', rows: MCQ.rows + emptyRows(100_000) }]);
    await expectRefused(file.data, /more than 20,000 rows.*only have formatting.*Delete/s);
  });

  it('refuses 50,000 real rows', async () => {
    const rows = rowsXml([HEADER, ...Array.from({ length: 50_000 }, () => QUESTION)]);
    await expectRefused(rawWorkbook([{ name: 'MCQ', rows }]).data, /more than 20,000 rows/);
  });

  it('reads a sheet with fewer formatted empty rows', async () => {
    const preview = await timed(
      rawWorkbook([{ name: 'MCQ', rows: MCQ.rows + emptyRows(MAX_SHEET_ROWS - 10) }]).data,
    );
    expect(preview.issues).toEqual([]);
    expect(preview.counts.total).toBe(1);
  });

  it('reads a stray value in the last row of Excel at its real position', async () => {
    const rows = MCQ.rows + rowsXml([['stray']], 1_048_576);
    const preview = await timed(rawWorkbook([{ name: 'MCQ', rows }]).data);
    expect(preview.counts.total).toBe(1);
    expect(preview.issues.map(place)).toContain('error MCQ!1048576 Option A');
  });

  it('refuses rows with far too many columns', async () => {
    const rows = rowsXml([HEADER, [...QUESTION, ...Array.from({ length: 500 }, () => 'x')]]);
    await expectRefused(rawWorkbook([{ name: 'MCQ', rows }]).data, /more than 200 cells/);
  });

  it('is not slowed down by a drop-down on a whole column', async () => {
    const after =
      '<dataValidations count="1"><dataValidation type="list" sqref="A1:Z1048576"><formula1>"a,b"</formula1></dataValidation></dataValidations>';
    const preview = await timed(rawWorkbook([{ ...MCQ, after }]).data);
    expect(preview.issues).toEqual([]);
    expect(preview.counts.total).toBe(1);
  });
});

describe('extras in a workbook', () => {
  it('ignores filters, comments, images and formatting', async () => {
    const file = await workbook({ MCQ: [HEADER, QUESTION] }, (wb) => {
      const ws = wb.getWorksheet('MCQ')!;
      ws.autoFilter = 'A1:D2';
      ws.getCell('A2').note = 'A comment';
      ws.getCell('B2').font = { bold: true, strike: true };
      const pixel =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      ws.addImage(wb.addImage({ base64: pixel, extension: 'png' }), 'F2:G4');
    });
    const preview = await parseQuestionFile(file);
    expect(preview.issues).toEqual([]);
    expect(preview.questions[0]!.question).toMatchObject({
      body: 'Q?',
      options: [{ text: 'yes' }, { text: 'no' }],
    });
  });

  it('reads a workbook with macros and says that they are ignored', async () => {
    const data = zip({ ...rawWorkbookEntries([MCQ]), 'xl/vbaProject.bin': 'macro' });
    const preview = await parseQuestionFile(xlsxFile(data, 'questions.xlsm'));
    expect(preview.counts.total).toBe(1);
    expect(preview.issues.map((i) => i.message)).toEqual([expect.stringContaining('macros')]);
  });

  it('gives the same result for the same file every time', async () => {
    const file = rawWorkbook([MCQ]);
    expect(await parseQuestionFile(file)).toEqual(await parseQuestionFile(file));
  });
});
