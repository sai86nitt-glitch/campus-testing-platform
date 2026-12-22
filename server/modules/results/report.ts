/**
 * Excel results report (docs/SPEC.md §9 "Excel report"). A pure function over DTOs: it does not touch the
 * database, so it can be tested with hand-built fixtures. The results router loads the data and calls it.
 */
import type { AttemptReport, Question, ResultRow, TestDetail } from '../../../shared/types';

export interface ReportInput {
  appName: string;
  test: TestDetail;
  /** The test's questions in canonical order. */
  questions: Question[];
  /** One row per candidate of the test, including those who never started (attempt = null). */
  rows: ResultRow[];
  /** Full reports for every candidate that has an attempt, in any order (match by candidate.id). */
  reports: AttemptReport[];
  /** IANA time zone used for every date-time cell, e.g. 'Asia/Kolkata'. Already validated. */
  timeZone: string;
  generatedAt: number;
  generatedBy: string;
}

/** Builds the .xlsx workbook and returns its bytes. */
export async function buildReportWorkbook(_input: ReportInput): Promise<Buffer> {
  throw new Error('not implemented'); // TODO(report)
}
