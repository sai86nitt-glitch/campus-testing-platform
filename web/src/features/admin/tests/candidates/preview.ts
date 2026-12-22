import type { CandidateImportPreview, CandidateInput, ImportIssue } from '../../../../../../shared/types';

export interface PreviewGroups {
  toAdd: CandidateInput[];
  alreadyRegistered: CandidateInput[];
  /** File rows that are left out because of an error (one row can have several). */
  rowsLeftOut: number;
  /** Errors first, then warnings, without the notes about already registered emails. */
  issues: ImportIssue[];
}

/**
 * Sorts an import preview into what will happen to each row. The API lists candidates that are already
 * registered among the valid ones, with a warning at the Email column, and skips them on import;
 * `registered` has the emails of the test (lower case, as the API stores them).
 */
export function groupPreview(
  preview: CandidateImportPreview,
  registered: ReadonlySet<string>,
): PreviewGroups {
  const toAdd: CandidateInput[] = [];
  const alreadyRegistered: CandidateInput[] = [];
  const registeredRows = new Set<number>();
  for (const { source, candidate } of preview.candidates) {
    if (registered.has(candidate.email.toLowerCase())) {
      alreadyRegistered.push(candidate);
      registeredRows.add(source.row);
    } else toAdd.push(candidate);
  }

  const errorRows = new Set(
    preview.issues
      .filter((issue) => issue.level === 'error' && issue.row !== null)
      .map((issue) => `${issue.sheet}\n${issue.row}`),
  );
  return {
    toAdd,
    alreadyRegistered,
    rowsLeftOut: errorRows.size,
    issues: preview.issues.filter(
      (issue) =>
        !(
          issue.level === 'warning' &&
          issue.column === 'Email' &&
          issue.row !== null &&
          registeredRows.has(issue.row)
        ),
    ),
  };
}
