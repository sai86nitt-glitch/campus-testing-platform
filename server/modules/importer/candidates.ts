/**
 * Candidate list upload (Name*, Email*, Roll Number, College, Branch, Phone) and personal-link export.
 * Pure functions over file bytes and DTOs — no database access.
 */
import { LIMITS } from '../../../shared/constants';
import { emailSchema } from '../../../shared/schemas';
import type {
  Candidate,
  CandidateAttemptState,
  CandidateImportPreview,
  CandidateInput,
} from '../../../shared/types';
import { cleanKey, excerpt } from './cells';
import { openSource, type SourceSheet } from './source';
import {
  addDataSheet,
  BORDER,
  cellText,
  DocumentationSheet,
  LINK_FONT,
  newWorkbook,
  styleHeader,
  toBuffer,
  type RowValues,
} from './styles';
import {
  countWithinBytes,
  describeColumns,
  findHeader,
  isDocumentationSheet,
  IssueList,
  readTable,
  RowReader,
  type SheetDef,
} from './table';
import type { UploadedFile } from './upload';

const EXAMPLE_MARKER = '[EXAMPLE]';

const CANDIDATE_SHEET: SheetDef = {
  name: 'Candidates',
  isExample: (text) => /^\s*\[\s*example\s*\]/i.test(text('name')),
  repeatedColumns: 'warn',
  columns: [
    {
      key: 'name',
      header: 'Name',
      required: true,
      aliases: [
        'student name',
        'full name',
        'candidate name',
        'name of student',
        'name of the student',
        'name of candidate',
        'name of the candidate',
        'student',
        'candidate',
        'student full name',
        'names',
      ],
      kind: 'line',
      width: 28,
      note: 'Required. The full name of the candidate.',
    },
    {
      key: 'email',
      header: 'Email',
      required: true,
      aliases: [
        'email id',
        'email address',
        'emails',
        'e mail',
        'e mail id',
        'e mail address',
        'mail',
        'mail id',
        'mail address',
        'student email',
        'student email id',
        'candidate email',
        'candidate email id',
        'gmail',
        'gmail id',
      ],
      kind: 'line',
      width: 34,
      note: 'Required. Every candidate needs a different email address.',
    },
    {
      key: 'rollNumber',
      header: 'Roll Number',
      aliases: [
        'roll no',
        'roll',
        'rollno',
        'rollnumber',
        'roll num',
        'university roll no',
        'university roll number',
        'enrollment no',
        'enrollment number',
        'enrollment',
        'enrolment no',
        'enrolment number',
        'registration no',
        'registration number',
        'reg no',
        'reg number',
        'regd no',
        'hall ticket no',
        'hall ticket number',
        'admission no',
        'admission number',
        'student id',
        'usn',
        'prn',
      ],
      kind: 'line',
      width: 18,
      note: 'Optional. Roll, enrollment or registration number. The column has the Text format, so leading zeros are kept.',
    },
    {
      key: 'college',
      header: 'College',
      aliases: [
        'college name',
        'name of college',
        'name of the college',
        'institute',
        'institute name',
        'institution',
        'institution name',
        'university',
        'university name',
        'campus',
      ],
      kind: 'line',
      width: 30,
      note: 'Optional. The name of the college.',
    },
    {
      key: 'branch',
      header: 'Branch',
      aliases: [
        'branch name',
        'department',
        'department name',
        'dept',
        'stream',
        'specialization',
        'specialisation',
        'discipline',
      ],
      kind: 'line',
      width: 22,
      note: 'Optional. Branch or department, for example "Computer Science".',
    },
    {
      key: 'phone',
      header: 'Phone',
      aliases: [
        'phone no',
        'phone number',
        'mobile',
        'mobile no',
        'mobile number',
        'mobile phone',
        'contact',
        'contact no',
        'contact number',
        'telephone',
        'whatsapp',
        'whatsapp no',
        'whatsapp number',
        'cell',
        'cell no',
      ],
      kind: 'line',
      width: 18,
      note: 'Optional. The column has the Text format, so a leading + or 0 is kept.',
    },
    {
      key: 'firstName',
      header: 'First Name',
      aliases: ['given name'],
      kind: 'line',
      width: 20,
      note: 'Used together with Last Name when there is no Name column.',
      extra: true,
    },
    {
      key: 'lastName',
      header: 'Last Name',
      aliases: ['surname', 'family name'],
      kind: 'line',
      width: 20,
      note: 'Used together with First Name when there is no Name column.',
      extra: true,
    },
  ],
};

/** For lists that split the name over two columns. */
const SPLIT_NAME_SHEET: SheetDef = {
  ...CANDIDATE_SHEET,
  isExample: (text) => /^\s*\[\s*example\s*\]/i.test(text('firstName')),
  columns: CANDIDATE_SHEET.columns
    .filter((c) => c.key !== 'name')
    .map((c) => (c.key === 'firstName' ? { ...c, required: true } : c)),
};

// ───────────────────────────── template ─────────────────────────────

const TEMPLATE_COLUMNS = CANDIDATE_SHEET.columns.filter((c) => !c.extra);

const EXAMPLES: RowValues[] = [
  {
    name: `${EXAMPLE_MARKER} Asha Verma`,
    email: 'asha.verma@example.com',
    rollNumber: '0021CS045',
    college: 'Example Institute of Technology',
    branch: 'Computer Science',
    phone: '+91 98765 43210',
  },
  {
    name: `${EXAMPLE_MARKER} Rahul Nair`,
    email: 'rahul.nair@example.com',
    rollNumber: '0021EC012',
    college: 'Example Institute of Technology',
    branch: 'Electronics',
    phone: '09876543211',
  },
];

export async function buildCandidateTemplate(): Promise<Buffer> {
  const workbook = newWorkbook();
  addDataSheet(workbook, {
    def: CANDIDATE_SHEET,
    columns: TEMPLATE_COLUMNS,
    rows: EXAMPLES,
    examples: true,
    freezeFirstColumn: true,
  });
  new DocumentationSheet(workbook, 'Instructions')
    .title('Candidate upload template')
    .text(
      'Fill in the "Candidates" sheet, one candidate per row, then upload the file in the admin console: open the test and choose Candidates > Bulk upload. You see a preview with any problems listed row by row before anything is saved.',
    )
    .heading('How to use this file')
    .text(
      '- Name and Email are required. Roll Number, College, Branch and Phone are optional. Columns may be in any order.',
      `- The coloured rows that start with ${EXAMPLE_MARKER} are examples. They are ignored when you upload the file, so you can keep them or delete them.`,
      '- Every candidate needs a different email address. Candidates whose email is already registered for the test are skipped, so you can upload a longer version of the same list again.',
      `- One file can hold up to ${LIMITS.maxCandidatesPerImport.toLocaleString('en-US')} candidates.`,
      `- Save the file as "Excel Workbook (*.xlsx)" or as "CSV UTF-8 (Comma delimited)". Files larger than ${LIMITS.uploadMaxBytes / 1024 / 1024} MB cannot be uploaded.`,
      '- If you use your own workbook instead of this file, give the Roll Number and Phone columns the Text format before you type (Home > Number > Text). Otherwise Excel drops leading zeros.',
      '- After the upload, "Export links" in the admin console gives you a workbook with the personal link of every candidate.',
    )
    .heading('Column reference')
    .columnReference([CANDIDATE_SHEET]);
  return toBuffer(workbook);
}

// ───────────────────────────── parser ─────────────────────────────

export interface ParseCandidateOptions {
  /** Lower-cased emails already registered for the test: such rows get a warning ("will be skipped"). */
  existingEmails?: ReadonlySet<string>;
  /** Size budget of the import request that will carry the preview back (default: the bulk-import limit). */
  maxBodyBytes?: number;
}

type Imported = CandidateImportPreview['candidates'][number];

/** Parses and validates an uploaded .xlsx or .csv candidate list. Never throws for bad content. */
export async function parseCandidateFile(
  file: UploadedFile,
  options: ParseCandidateOptions = {},
): Promise<CandidateImportPreview> {
  const issues = new IssueList();
  const candidates: Imported[] = [];
  const source = await openSource(file);
  if (source.ok) {
    for (const warning of source.warnings) issues.warn('', null, null, warning);
    readSheets(
      source.sheets,
      options.existingEmails ?? new Set(),
      candidates,
      issues,
      options.maxBodyBytes ?? LIMITS.adminBulkJsonBodyMaxBytes,
    );
  } else {
    issues.error('', null, null, source.problem);
  }
  return { fileName: file.name, candidates, ...issues.summary() };
}

function readSheets(
  sheets: SourceSheet[],
  existingEmails: ReadonlySet<string>,
  candidates: Imported[],
  issues: IssueList,
  maxBodyBytes: number,
): void {
  /** Lower-cased email → where it was first seen, over all sheets. */
  const seen = new Map<string, { sheet: string; row: number }>();
  const ignored: SourceSheet[] = [];
  let found = false;
  let examples = 0;
  let sourceRows = 0;
  for (const sheet of sheets) {
    if (sheet.rows.length === 0 || isDocumentationSheet(sheet.name)) continue;
    if (sheet.hidden) {
      issues.warn(
        sheet.name,
        null,
        null,
        `The sheet "${sheet.name}" is hidden and was ignored. Unhide it if it contains candidates.`,
      );
      continue;
    }
    // Headers of a list have the email, or at least two columns we know (then the email header is misspelt).
    const header = findHeader(
      CANDIDATE_SHEET,
      sheet,
      ({ columns }) => columns.has('email') || columns.size >= 2,
    );
    if (!header) {
      ignored.push(sheet);
      continue;
    }
    found = true;
    const splitName = !header.columns.has('name') && header.columns.has('firstName');
    const def = splitName ? SPLIT_NAME_SHEET : CANDIDATE_SHEET;
    const table = readTable(def, sheet, header, LIMITS.maxCandidatesPerImport, issues);
    if (!table) continue;
    examples += table.skippedExamples;
    sourceRows += table.rows.length;
    for (const row of table.rows) {
      const reader = new RowReader(table, row, issues);
      const candidate = readCandidate(reader, splitName);
      const first = candidate.email ? seen.get(candidate.email) : undefined;
      if (first) {
        const where = first.sheet === sheet.name ? '' : ` of the sheet "${first.sheet}"`;
        reader.error(
          'email',
          `"${excerpt(candidate.email, 80)}" is already in row ${first.row}${where} of this file.`,
        );
      } else if (candidate.email) {
        seen.set(candidate.email, { sheet: sheet.name, row: row.rowNumber });
      }
      if (reader.failed) continue;
      if (existingEmails.has(candidate.email)) {
        reader.warn(
          'email',
          `"${candidate.email}" is already registered for this test. This row will be skipped.`,
        );
      }
      candidates.push({ source: { row: row.rowNumber }, candidate });
    }
  }

  if (!found) {
    const first = sheets.length === 1 ? ignored[0] : undefined;
    issues.error(
      first?.name ?? '',
      first?.rows[0]?.rowNumber ?? null,
      null,
      ignored.length > 0
        ? `No candidate list was found in this file. The first row must contain the column names: ${describeColumns(CANDIDATE_SHEET)}.`
        : 'This file is empty. Add at least one candidate and upload it again.',
    );
    return;
  }
  for (const sheet of ignored) {
    issues.warn(
      sheet.name,
      null,
      null,
      `The sheet "${sheet.name}" does not look like a candidate list and was ignored.`,
    );
  }
  limitCount(candidates, issues, maxBodyBytes);
  if (sourceRows === 0 && issues.errorCount === 0) {
    if (examples > 0) {
      issues.warn(
        '',
        null,
        null,
        'This file only contains the example rows of the template, which are ignored. Add your candidates below them and upload it again.',
      );
    } else {
      issues.error(
        '',
        null,
        null,
        'No candidates were found. Add at least one below the header row and upload the file again.',
      );
    }
  }
}

/** Keeps what the bulk endpoint accepts in one request. */
function limitCount(candidates: Imported[], issues: IssueList, maxBodyBytes: number): void {
  const sendable = countWithinBytes(
    candidates.map((c) => c.candidate),
    maxBodyBytes * 0.95,
  );
  const kept = Math.min(sendable, LIMITS.maxCandidatesPerImport);
  const extra = candidates.length - kept;
  if (extra <= 0) return;
  issues.error(
    '',
    null,
    null,
    `This file has too many candidates to import at once. Only the first ${kept.toLocaleString('en-US')} are listed, the other ${extra.toLocaleString('en-US')} were left out. Put them in a second file.`,
  );
  candidates.length = kept;
}

const fieldLimit = { maxChars: LIMITS.candidateFieldMaxChars };

function readCandidate(r: RowReader, splitName: boolean): CandidateInput {
  const typedName = splitName
    ? [r.text('firstName', 'line', { required: true }), r.text('lastName', 'line')].filter(Boolean).join(' ')
    : r.text('name', 'line', { required: true });
  const name = typedName.replace(/\s+/g, ' ');
  if (name.length > LIMITS.nameMaxChars) {
    r.error(
      splitName ? 'firstName' : 'name',
      `The name has ${name.length.toLocaleString('en-US')} characters. The limit is ${LIMITS.nameMaxChars}.`,
    );
  }
  return {
    name,
    email: readEmail(r),
    rollNumber: readNumberLikeText(r, 'rollNumber', 'Roll Number'),
    college: r.text('college', 'line', fieldLimit),
    branch: r.text('branch', 'line', fieldLimit),
    phone: readNumberLikeText(r, 'phone', 'Phone'),
  };
}

function readEmail(r: RowReader): string {
  const typed = cleanKey(r.text('email', 'line', { required: true }));
  if (!typed) return '';
  const parsed = emailSchema.safeParse(typed);
  if (parsed.success) return parsed.data;
  r.error('email', `"${excerpt(typed, 80)}" is not a valid email address.`);
  return '';
}

/** Roll and phone numbers are text: digits are data here, so losing some is worth a warning. */
function readNumberLikeText(r: RowReader, key: string, label: string): string {
  const value = r.text(key, 'line', fieldLimit);
  if (/^\d(?:\.\d+)?E\+\d+$/i.test(value)) {
    r.warn(
      key,
      `${label} "${value}" was shortened by Excel and has lost digits. Format the column as Text, type the number again and save the file.`,
    );
  }
  return value;
}

// ───────────────────────────── personal links ─────────────────────────────

export interface CandidateLinkRow {
  candidate: Candidate;
  status: CandidateAttemptState;
}

const STATUS_LABELS: Record<CandidateAttemptState, string> = {
  not_started: 'Not started',
  in_progress: 'In progress',
  submitted: 'Submitted',
};

/**
 * Workbook with one row per candidate and their personal link, ready for a mail merge: Word reads the first
 * sheet and needs the field names in row 1, so the title and duration of the test are columns of every row
 * (usable as merge fields) and everything else is on a second sheet.
 */
export async function buildCandidateLinksExport(input: {
  testTitle: string;
  durationMinutes: number;
  rows: CandidateLinkRow[];
}): Promise<Buffer> {
  const workbook = newWorkbook();
  const columns: { header: string; width: number; value: (row: CandidateLinkRow) => string | number }[] = [
    { header: 'Name', width: 28, value: (r) => r.candidate.name },
    { header: 'Email', width: 34, value: (r) => r.candidate.email },
    { header: 'Roll Number', width: 18, value: (r) => r.candidate.rollNumber },
    { header: 'College', width: 30, value: (r) => r.candidate.college },
    { header: 'Branch', width: 22, value: (r) => r.candidate.branch },
    { header: 'Phone', width: 18, value: (r) => r.candidate.phone },
    { header: 'Status', width: 13, value: (r) => STATUS_LABELS[r.status] },
    { header: 'Personal Link', width: 62, value: (r) => r.candidate.inviteUrl },
    { header: 'Test', width: 34, value: () => input.testTitle },
    { header: 'Duration (minutes)', width: 12, value: () => input.durationMinutes },
  ];
  const ws = workbook.addWorksheet('Candidate Links', {
    views: [{ state: 'frozen', xSplit: 1, ySplit: 1, topLeftCell: 'B2', activeCell: 'A2' }],
  });
  columns.forEach(({ header, width }, i) => {
    ws.getColumn(i + 1).width = width;
    styleHeader(ws.getCell(1, i + 1), header, true);
  });
  ws.getRow(1).height = 32;
  input.rows.forEach((row, r) => {
    columns.forEach((column, c) => {
      const cell = ws.getCell(r + 2, c + 1);
      const value = column.value(row);
      cell.border = BORDER;
      if (typeof value === 'number') {
        cell.value = value;
        return;
      }
      // Text format: an edited roll or phone number keeps its leading zeros.
      cell.numFmt = '@';
      if (column.header === 'Personal Link') {
        cell.value = { text: value, hyperlink: value };
        cell.font = LINK_FONT;
      } else if (value !== '') {
        cell.value = cellText(value);
      }
    });
  });

  new DocumentationSheet(workbook, 'About')
    .title(`Personal links for "${input.testTitle}"`)
    .text(
      `Duration of the test: ${input.durationMinutes} minutes. Candidates in this file: ${input.rows.length.toLocaleString('en-US')}.`,
    )
    .important(
      'A personal link works like a password: whoever opens it takes the test as that candidate. Send every candidate only their own link.',
    )
    .heading('Sending the links with a mail merge')
    .text(
      '1. In Word, choose Mailings > Start Mail Merge > E-mail Messages, then Select Recipients > Use an Existing List and pick this file and the sheet "Candidate Links".',
      '2. Write the message and insert the fields Name, Personal_Link, Test and Duration_minutes where you need them.',
      '3. Choose Finish & Merge > Send E-mail Messages and select Email as the "To" field.',
    );
  return toBuffer(workbook);
}
