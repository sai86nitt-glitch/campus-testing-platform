import { describe, expect, it } from 'vitest';
import { LIMITS } from '../../../shared/constants';
import { bulkCandidatesSchema, candidateInputSchema } from '../../../shared/schemas';
import type { Candidate, CandidateImportPreview } from '../../../shared/types';
import {
  buildCandidateLinksExport,
  buildCandidateTemplate,
  parseCandidateFile,
  type ParseCandidateOptions,
} from './candidates';
import { csvFile, load, place, workbook, xlsxFile, type Cells } from './testing';

const HEADER = ['Name*', 'Email*', 'Roll Number', 'College', 'Branch', 'Phone'];

function check(preview: CandidateImportPreview): CandidateImportPreview {
  expect(preview.errorCount).toBe(preview.issues.filter((i) => i.level === 'error').length);
  expect(preview.warningCount).toBe(preview.issues.filter((i) => i.level === 'warning').length);
  for (const { candidate } of preview.candidates)
    expect(candidateInputSchema.parse(candidate)).toEqual(candidate);
  return preview;
}
const parse = async (sheets: Record<string, Cells>, options?: ParseCandidateOptions) =>
  check(await parseCandidateFile(await workbook(sheets), options));
const parseCsv = async (text: string) => check(await parseCandidateFile(csvFile(text)));
const places = (preview: CandidateImportPreview) => preview.issues.map(place);
const emails = (preview: CandidateImportPreview) => preview.candidates.map((c) => c.candidate.email);

describe('candidate template', () => {
  it('can be uploaded untouched: no candidates, no errors', async () => {
    const preview = await parseCandidateFile(xlsxFile(await buildCandidateTemplate()));
    expect(preview).toMatchObject({ candidates: [], errorCount: 0, warningCount: 1 });
  });

  it('has the columns of the spec, with the Text format for numbers with leading zeros', async () => {
    const wb = await load(await buildCandidateTemplate());
    const ws = wb.worksheets[0]!;
    expect((ws.getRow(1).values as string[]).slice(1)).toEqual(HEADER);
    expect(ws.getColumn(3).numFmt).toBe('@');
    expect(ws.getColumn(6).numFmt).toBe('@');
    ws.getRow(5).values = ['Asha', 'asha@college.edu', '007'];
    const preview = await parseCandidateFile(xlsxFile(Buffer.from(await wb.xlsx.writeBuffer())));
    expect(preview.candidates.map((c) => c.source.row)).toEqual([5]);
  });
});

describe('parseCandidateFile', () => {
  it('reads all fields; emails are lower-cased and links read as text', async () => {
    const preview = await parse({
      Candidates: [
        HEADER,
        ['  Asha   Verma ', ' Asha@College.EDU ', '0021', 'MIT', 'CSE', '+91 98765 43210'],
        ['Ravi', { text: 'ravi@x.com', hyperlink: 'mailto:ravi@x.com' }, 21045, null, null, 9876543210],
      ],
    });
    expect(preview.issues).toEqual([]);
    expect(preview.candidates).toEqual([
      {
        source: { row: 2 },
        candidate: {
          name: 'Asha Verma',
          email: 'asha@college.edu',
          rollNumber: '0021',
          college: 'MIT',
          branch: 'CSE',
          phone: '+91 98765 43210',
        },
      },
      {
        source: { row: 3 },
        candidate: {
          name: 'Ravi',
          email: 'ravi@x.com',
          rollNumber: '21045',
          college: '',
          branch: '',
          phone: '9876543210',
        },
      },
    ]);
  });

  it('knows the headers that colleges use, in any order and in any sheet', async () => {
    const preview = await parse({
      Sheet1: [
        ['Placement drive'],
        ['S.No', 'E-mail ID', 'Student Name', 'Enrollment No.', 'Dept', 'Mobile No'],
        [1, 'a@x.com', 'A', 'E1', 'ECE', '123'],
      ],
    });
    expect(preview.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(preview.candidates).toEqual([
      {
        source: { row: 3 },
        candidate: {
          name: 'A',
          email: 'a@x.com',
          rollNumber: 'E1',
          college: '',
          branch: 'ECE',
          phone: '123',
        },
      },
    ]);
  });

  it('joins First Name and Last Name', async () => {
    const preview = await parse({
      List: [
        ['First Name', 'Last Name', 'Email'],
        ['Asha', 'Verma', 'a@x.com'],
        ['Ravi', null, 'r@x.com'],
        [null, 'Nair', 'n@x.com'],
      ],
    });
    expect(preview.candidates.map((c) => c.candidate.name)).toEqual(['Asha Verma', 'Ravi']);
    expect(places(preview)).toEqual(['error List!4 First Name']);
  });

  it.each<[string, unknown[], string, RegExp]>([
    ['no name', [null, 'a@x.com'], 'Name', /required/],
    ['no email', ['A', null], 'Email', /required/],
    ['a bad email', ['A', 'not-an-email'], 'Email', /"not-an-email" is not a valid email/],
    ['a long name', ['x'.repeat(LIMITS.nameMaxChars + 1), 'a@x.com'], 'Name', /The limit is/],
    [
      'a long college',
      ['A', 'a@x.com', '', 'x'.repeat(LIMITS.candidateFieldMaxChars + 1)],
      'College',
      /limit is 120/,
    ],
  ])('refuses %s', async (_name, row, column, message) => {
    const preview = await parse({ Candidates: [HEADER, row, ['Good', 'good@x.com']] });
    expect(places(preview)).toEqual([`error Candidates!2 ${column}`]);
    expect(preview.issues[0]!.message).toMatch(message);
    expect(emails(preview)).toEqual(['good@x.com']);
  });

  it('refuses an email that is already in the file, in any case and on any sheet', async () => {
    const preview = await parse({
      CSE: [HEADER, ['A', 'a@x.com'], ['A again', 'A@X.com']],
      ECE: [HEADER, ['A once more', 'a@x.com'], ['B', 'b@x.com']],
    });
    expect(places(preview)).toEqual(['error CSE!3 Email', 'error ECE!2 Email']);
    expect(preview.issues[0]!.message).toContain('row 2 of this file');
    expect(preview.issues[1]!.message).toContain('row 2 of the sheet "CSE"');
    expect(emails(preview)).toEqual(['a@x.com', 'b@x.com']);
  });

  it('warns about candidates who are already registered', async () => {
    const preview = await parse(
      { Candidates: [HEADER, ['A', 'A@x.com'], ['B', 'b@x.com']] },
      { existingEmails: new Set(['a@x.com']) },
    );
    expect(places(preview)).toEqual(['warning Candidates!2 Email']);
    expect(preview.issues[0]!.message).toContain('will be skipped');
    expect(emails(preview)).toEqual(['a@x.com', 'b@x.com']);
  });

  it('warns about numbers that Excel has shortened', async () => {
    const preview = await parseCsv('Name,Email,Phone\nA,a@x.com,9.87654E+11\nB,b@x.com,0987\n');
    expect(places(preview)).toEqual(['warning CSV!2 Phone']);
    expect(preview.candidates[1]!.candidate.phone).toBe('0987');
  });

  it('reads CSV files', async () => {
    const preview = await parseCsv('Name;Email;College\r\n"Verma; Asha";a@x.com;MIT, Pune\r\n');
    expect(preview.issues).toEqual([]);
    expect(preview.candidates[0]!.candidate).toMatchObject({ name: 'Verma; Asha', college: 'MIT, Pune' });
  });

  it('explains a missing Email column, an unrelated file and an empty list', async () => {
    const noEmail = await parse({
      Candidates: [
        ['Name', 'College'],
        ['A', 'MIT'],
      ],
    });
    expect(places(noEmail)).toEqual(['error Candidates!1 Email']);
    const other = await parse({
      Data: [
        ['Product', 'Price'],
        ['Pen', 10],
      ],
    });
    expect(other.issues[0]!.message).toContain('Name*, Email*');
    expect(other.errorCount).toBe(1);
    const empty = await parse({ Candidates: [HEADER] });
    expect(empty.issues[0]!.message).toMatch(/No candidates were found/);
  });

  it('returns at most what one bulk request accepts', async () => {
    const row = (i: number) => [`Candidate ${i}`, `c${i}@example.com`];
    const max = LIMITS.maxCandidatesPerImport;
    const preview = await parse({
      Candidates: [HEADER, ...Array.from({ length: max + 2 }, (_, i) => row(i))],
    });
    expect(preview.candidates).toHaveLength(max);
    expect(preview.errorCount).toBe(1);

    const wide = 'x'.repeat(LIMITS.candidateFieldMaxChars);
    const sheets = {
      Candidates: [HEADER, ...Array.from({ length: max }, (_, i) => [...row(i), wide, wide, wide, wide])],
    };
    const maxBodyBytes = 2 * 1024 * 1024;
    const large = await parse(sheets, { maxBodyBytes });
    const body = { candidates: large.candidates.map((c) => c.candidate) };
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(maxBodyBytes);
    expect(bulkCandidatesSchema.safeParse(body).success).toBe(true);
    expect(large.issues[0]!.message).toMatch(/too many candidates to import at once/);
    // With the real limit of the bulk-import route the largest allowed list fits completely.
    const whole = await parse(sheets);
    expect(whole.candidates).toHaveLength(max);
    expect(whole.errorCount).toBe(0);
  });
});

describe('personal links export', () => {
  const candidate = (over: Partial<Candidate> = {}): Candidate => ({
    id: 1,
    testId: 1,
    name: 'Asha',
    email: 'asha@x.com',
    rollNumber: '007',
    college: 'MIT',
    branch: 'CSE',
    phone: '+91 1',
    source: 'invited',
    inviteUrl: 'https://tests.example.com/c/abc?x=1&y=2',
    createdAt: 0,
    ...over,
  });

  it('is ready for a mail merge: field names in row 1, one candidate per row, links to click', async () => {
    const data = await buildCandidateLinksExport({
      testTitle: 'Campus 2026',
      durationMinutes: 90,
      rows: [
        { candidate: candidate(), status: 'not_started' },
        { candidate: candidate({ name: '=cmd()', email: 'b@x.com' }), status: 'submitted' },
      ],
    });
    const ws = (await load(data)).worksheets[0]!;
    expect((ws.getRow(1).values as string[]).slice(1)).toEqual([
      'Name',
      'Email',
      'Roll Number',
      'College',
      'Branch',
      'Phone',
      'Status',
      'Personal Link',
      'Test',
      'Duration (minutes)',
    ]);
    expect(ws.rowCount).toBe(3);
    expect(ws.getCell('H2').value).toMatchObject({
      text: 'https://tests.example.com/c/abc?x=1&y=2',
      hyperlink: 'https://tests.example.com/c/abc?x=1&y=2',
    });
    expect([ws.getCell('C2').value, ws.getCell('G2').value, ws.getCell('G3').value]).toEqual([
      '007',
      'Not started',
      'Submitted',
    ]);
    expect(ws.getCell('A3').value).toBe('=cmd()');
    expect([ws.getCell('I2').value, ws.getCell('J2').value]).toEqual(['Campus 2026', 90]);
  });

  it('can be uploaded as a candidate list, for example for the next test', async () => {
    const data = await buildCandidateLinksExport({
      testTitle: 'T',
      durationMinutes: 60,
      rows: [{ candidate: candidate(), status: 'submitted' }],
    });
    const preview = check(await parseCandidateFile(xlsxFile(data)));
    expect(preview.errorCount).toBe(0);
    expect(preview.candidates[0]!.candidate).toEqual({
      name: 'Asha',
      email: 'asha@x.com',
      rollNumber: '007',
      college: 'MIT',
      branch: 'CSE',
      phone: '+91 1',
    });
  });

  it('works for a test without candidates', async () => {
    const data = await buildCandidateLinksExport({ testTitle: 'T', durationMinutes: 60, rows: [] });
    expect((await load(data)).worksheets[0]!.rowCount).toBe(1);
  });
});
