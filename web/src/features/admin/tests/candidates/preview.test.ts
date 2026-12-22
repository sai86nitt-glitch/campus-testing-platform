import { expect, it } from 'vitest';
import type { CandidateImportPreview, ImportIssue } from '../../../../../../shared/types';
import { groupPreview } from './preview';

const issue = (level: ImportIssue['level'], row: number | null, column: string | null): ImportIssue => ({
  level,
  sheet: 'Candidates',
  row,
  column,
  message: `${level} in ${column}`,
});

const preview: CandidateImportPreview = {
  fileName: 'list.xlsx',
  candidates: [
    { source: { row: 2 }, candidate: { name: 'New', email: 'new@example.edu' } },
    { source: { row: 3 }, candidate: { name: 'Known', email: 'known@example.edu' } },
  ],
  issues: [
    issue('error', 4, 'Name'),
    issue('error', 4, 'Email'),
    issue('error', 5, 'Email'),
    issue('warning', 2, 'Phone'),
    issue('warning', 3, 'Email'),
    issue('warning', 3, 'Phone'),
    issue('warning', null, null),
  ],
  errorCount: 3,
  warningCount: 4,
};

it('separates new candidates, registered ones and rows with errors', () => {
  const groups = groupPreview(preview, new Set(['known@example.edu']));
  expect(groups.toAdd.map((c) => c.name)).toEqual(['New']);
  expect(groups.alreadyRegistered.map((c) => c.name)).toEqual(['Known']);
  expect(groups.rowsLeftOut).toBe(2);
});

it('drops only the note that a registered email is skipped, which has its own list', () => {
  const { issues } = groupPreview(preview, new Set(['known@example.edu']));
  expect(issues).toHaveLength(6);
  expect(issues).toContainEqual(issue('warning', 3, 'Phone'));
  expect(issues).not.toContainEqual(issue('warning', 3, 'Email'));
});
