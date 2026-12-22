/**
 * Candidate list upload (Name*, Email*, Roll Number, College, Branch, Phone) and personal-link export.
 * Pure functions over file bytes and DTOs — no database access.
 */
import type { Candidate, CandidateAttemptState, CandidateImportPreview } from '../../../shared/types';
import type { UploadedFile } from './upload';

export async function buildCandidateTemplate(): Promise<Buffer> {
  throw new Error('not implemented'); // TODO(importer: candidates)
}

export interface ParseCandidateOptions {
  /** Lower-cased emails already registered for the test: such rows get a warning ("will be skipped"). */
  existingEmails?: ReadonlySet<string>;
}

/** Parses and validates an uploaded .xlsx or .csv candidate list. Never throws for bad content. */
export async function parseCandidateFile(
  _file: UploadedFile,
  _options: ParseCandidateOptions = {},
): Promise<CandidateImportPreview> {
  throw new Error('not implemented'); // TODO(importer: candidates)
}

export interface CandidateLinkRow {
  candidate: Candidate;
  status: CandidateAttemptState;
}

/** Workbook with one row per candidate and their personal link, ready for a mail merge. */
export async function buildCandidateLinksExport(_input: {
  testTitle: string;
  durationMinutes: number;
  rows: CandidateLinkRow[];
}): Promise<Buffer> {
  throw new Error('not implemented'); // TODO(importer: candidates)
}
