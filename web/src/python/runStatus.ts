/** Wording for run and test case outcomes, shared by every screen that shows them. */
import type { CaseStatus } from '../../../shared/types';
import type { Tone } from '../components/ui/Badge';
import type { BrowserRunStatus } from './runner';

export interface StatusWording {
  label: string;
  tone: Tone;
}

/** The outcome of one run without an expected output. */
export const RUN_STATUS: Record<BrowserRunStatus, StatusWording> = {
  ok: { label: 'Finished', tone: 'success' },
  runtime_error: { label: 'Ended with an error', tone: 'danger' },
  timeout: { label: 'Time limit reached', tone: 'warning' },
  memory_limit: { label: 'Memory limit reached', tone: 'warning' },
  output_limit: { label: 'Output limit reached', tone: 'warning' },
  internal_error: { label: 'Could not run', tone: 'danger' },
  cancelled: { label: 'Stopped', tone: 'neutral' },
};

/** The outcome of one test case. */
export const CASE_STATUS: Record<CaseStatus, StatusWording> = {
  passed: { label: 'Passed', tone: 'success' },
  wrong_answer: { label: 'Wrong output', tone: 'danger' },
  runtime_error: { label: 'Ended with an error', tone: 'danger' },
  timeout: { label: 'Time limit reached', tone: 'danger' },
  memory_limit: { label: 'Memory limit reached', tone: 'danger' },
  output_limit: { label: 'Output limit reached', tone: 'danger' },
  internal_error: { label: 'Could not run', tone: 'warning' },
  not_run: { label: 'Not run', tone: 'neutral' },
};
