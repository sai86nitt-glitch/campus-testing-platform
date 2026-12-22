/**
 * Question bulk-upload format (docs/SPEC.md §5 "Bulk upload format"): template, parser and export.
 * Pure functions over file bytes and DTOs — no database access.
 */
import type { Question, QuestionImportPreview } from '../../../shared/types';
import type { UploadedFile } from './upload';

/** The downloadable template: Instructions sheet + MCQ / Subjective / Coding / Coding Test Cases with examples. */
export async function buildQuestionTemplate(): Promise<Buffer> {
  throw new Error('not implemented'); // TODO(importer: questions)
}

/** Parses and validates an uploaded .xlsx (all types) or .csv (MCQ only). Never throws for bad content. */
export async function parseQuestionFile(_file: UploadedFile): Promise<QuestionImportPreview> {
  throw new Error('not implemented'); // TODO(importer: questions)
}

/** Writes questions in the template's format so the file can be edited and re-imported (round trip). */
export async function buildQuestionsExport(_questions: Question[], _meta: { testTitle: string }): Promise<Buffer> {
  throw new Error('not implemented'); // TODO(importer: questions)
}
