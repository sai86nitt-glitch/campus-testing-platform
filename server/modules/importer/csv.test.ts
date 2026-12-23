import { describe, expect, it } from 'vitest';
import type { McqQuestionInput } from '../../../shared/types';
import { parseQuestionFile } from './questions';
import { MAX_SHEET_ROWS, sniffDelimiter } from './source';
import { csvFile, place } from './testing';

const HEADER =
  'Question,Option A,Option B,Option C,Option D,Correct Answer,Marks,Negative Marks,Section,Difficulty,Explanation';
const BASIC = `${HEADER}
What is 2 + 2?,3,4,5,22,B,1,0.25,Aptitude,Easy,Basic addition
"Which are prime? (select all)",4,5,7,9,"B,C",2,0,Aptitude,Medium,
`;

const parse = (data: string | Buffer, name?: string) => parseQuestionFile(csvFile(data, name));
const mcqs = (preview: Awaited<ReturnType<typeof parse>>) =>
  preview.questions.map((q) => q.question as McqQuestionInput);
const options = (q: McqQuestionInput | undefined) => q?.options.map((o) => o.text);

describe('CSV files', () => {
  it('reads MCQs with the row numbers Excel shows', async () => {
    const preview = await parse(BASIC);
    expect(preview.issues).toEqual([]);
    expect(preview.questions.map((q) => q.source)).toEqual([
      { sheet: 'CSV', row: 2 },
      { sheet: 'CSV', row: 3 },
    ]);
    const [first, second] = mcqs(preview);
    expect(first).toMatchObject({
      body: 'What is 2 + 2?',
      correctOptionIndexes: [1],
      marks: 1,
      negativeMarks: 0.25,
    });
    expect(options(first)).toEqual(['3', '4', '5', '22']);
    expect(second).toMatchObject({ correctOptionIndexes: [1, 2], multiSelect: true });
  });

  it('keeps multi-line cells, quotes, commas and values that Excel would change', async () => {
    const preview = await parse(`${HEADER}
"What does this print?

\`\`\`python
def f(x):
    return x * 2   # ""double""
print(f(21), ""ok"")
\`\`\`",42 ok,"42, ok","""42"" ok",error,A,2,0.5,"Python, basics",Hard,"Line 1
Line 2"
Leading zeros and friends,007,1/2,TRUE,3.50,D,1,0,,,
`);
    expect(preview.issues).toEqual([]);
    const [first, second] = mcqs(preview);
    expect(first).toMatchObject({
      body: 'What does this print?\n\n```python\ndef f(x):\n    return x * 2   # "double"\nprint(f(21), "ok")\n```',
      section: 'Python, basics',
      explanation: 'Line 1\nLine 2',
    });
    expect(options(first)).toEqual(['42 ok', '42, ok', '"42" ok', 'error']);
    expect(options(second)).toEqual(['007', '1/2', 'TRUE', '3.50']);
    // Counted in records, not in lines of text.
    expect(preview.questions[1]!.source.row).toBe(3);
  });

  it('accepts semicolons, tabs and the sep= hint of Excel', async () => {
    const semicolons = `${HEADER.replace(/,/g, ';')}
What is 2 + 2?;3;4;5;22;B;1;0.25;Aptitude;Easy;Basic addition
"Which are prime? (select all)";4;5;7;9;B,C;2;0;Aptitude;Medium;
`;
    const reference = mcqs(await parse(BASIC));
    expect(mcqs(await parse(semicolons))).toEqual(reference);
    const tabs = BASIC.replace('"B,C"', 'B;C').replace(/"/g, '').replace(/,/g, '\t');
    expect(mcqs(await parse(tabs, 'mcq.txt'))).toEqual(reference);
    const hinted = await parse(`sep=;\r\n${semicolons}`);
    expect(mcqs(hinted)).toEqual(reference);
    expect(hinted.questions[0]!.source.row).toBe(3);
  });

  it('explains decimal commas but keeps them in text', async () => {
    const preview = await parse(
      'Question;Option A;Option B;Correct Answer;Marks;Negative Marks\nKomma?;1,5;2,5;A;1;0,25\nOk?;1,5;2,5;A;1;0\n',
    );
    expect(preview.issues.map(place)).toEqual(['error CSV!2 Negative Marks']);
    expect(options(mcqs(preview)[0])).toEqual(['1,5', '2,5']);
  });

  it('reads UTF-8 with and without BOM, UTF-16 and, with a warning, Windows-1252', async () => {
    const body = 'What does “naïve” mean? Cost ₹50 — café';
    const text = `${HEADER}\n${body},simple,complex,,,A,1,0,,,\n`;
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text.replace(/\n/g, '\r\n'))]);
    const utf16 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(text.replace(/,/g, '\t'), 'utf16le'),
    ]);
    for (const data of [Buffer.from(text), bom, utf16]) {
      const preview = await parse(data);
      expect(preview.issues).toEqual([]);
      expect(mcqs(preview)[0]?.body).toBe(body);
    }
    const ansi = await parse(
      Buffer.from(`${HEADER}\nWhat does naïve mean?,simple,complex,,,A,1,0,,,\n`, 'latin1'),
    );
    expect(mcqs(ansi)[0]?.body).toBe('What does naïve mean?');
    expect(ansi.issues.map(place)).toEqual(['warning !-']);
    expect(ansi.issues[0]!.message).toContain('CSV UTF-8');
  });

  it('takes quotes inside an unquoted cell literally and tolerates short rows', async () => {
    const preview = await parse(`${HEADER}\nBad "quote" inside,a,b,,,A\nShort row,a,b\nOk row,a,b,,,B\n`);
    expect(mcqs(preview).map((q) => q.body)).toEqual(['Bad "quote" inside', 'Ok row']);
    expect(preview.issues.map(place)).toEqual(['error CSV!3 Correct Answer']);
  });

  it('skips example rows', async () => {
    const preview = await parse(
      'Question,Option A,Option B,Correct Answer\n[EXAMPLE] skipped,a,b,A\nReal,a,b,B\n',
    );
    expect(mcqs(preview).map((q) => q.body)).toEqual(['Real']);
  });

  it.each<[string, string | Buffer, string, RegExp]>([
    ['a quote that is never closed', `${HEADER}\n"Unclosed,a,b,,,A\nNext,a,b,,,A\n`, 'x.csv', /never closed/],
    ['other columns', 'Name,Email\nA,a@example.com\n', 'x.csv', /can only hold MCQs/],
    ['an empty file', '', 'x.csv', /empty/],
    ['blank lines only', '\n\n\n', 'x.csv', /No questions were found/],
    ['a header without rows', `${HEADER}\n\n\n`, 'x.csv', /No questions were found/],
    ['a CSV named .xlsx', BASIC, 'mcq.xlsx', /named \.xlsx but contains plain text/],
    ['a web page named .xls', '<html><body><table></table></body></html>', 'report.xls', /web page/],
    ['too many rows', `${HEADER}\n${'\n'.repeat(MAX_SHEET_ROWS + 5)}`, 'x.csv', /more than 20,000 rows/],
    ['one huge record', `${HEADER}\n"${'x\n'.repeat(1_100_000)}`, 'x.csv', /larger than 2 MB/],
  ])('gives one clear error for %s', async (_name, data, name, message) => {
    const preview = await parse(data, name);
    expect(preview).toMatchObject({ questions: [], errorCount: 1, warningCount: 0 });
    expect(preview.issues[0]!.message).toMatch(message);
  });
});

it('sniffDelimiter looks at the first line, outside quotes', () => {
  expect(sniffDelimiter('"a;b;c;d",x,y\n1;2;3;4;5\n')).toBe(',');
  expect(sniffDelimiter('a;b\n')).toBe(';');
  expect(sniffDelimiter('a\tb,\tc\n')).toBe('\t');
  expect(sniffDelimiter('Question\nfoo\n')).toBe(',');
});
