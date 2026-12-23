import type { ResultRow } from '../../../../../../shared/types';

/** Where a candidate is, as the Candidates tab shows it. Scores and reasons belong to the Results tab. */
export const STATUSES = ['not_started', 'in_progress', 'submitted'] as const;
export type CandidateStatus = (typeof STATUSES)[number];

export const STATUS_LABELS: Record<CandidateStatus, string> = {
  not_started: 'Not started',
  in_progress: 'In progress',
  submitted: 'Submitted',
};

export const candidateStatus = (row: ResultRow): CandidateStatus => row.attempt?.status ?? 'not_started';
