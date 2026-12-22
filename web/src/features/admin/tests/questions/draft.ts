/**
 * A copy of the question being edited, kept in this browser tab. The editor asks before it discards
 * anything, but it cannot ask when the session expires (the console switches to the sign-in page), when the
 * browser crashes or when the tab is reloaded. After those, the Questions tab offers the copy.
 */
import type { QuestionForm } from './model';

export interface QuestionDraft {
  /** Null for a new question. */
  questionId: number | null;
  form: QuestionForm;
  savedAt: number;
}

const keyOf = (adminId: number, testId: number) => `question-draft:${adminId}:${testId}`;

export function saveDraft(adminId: number, testId: number, draft: QuestionDraft): void {
  try {
    sessionStorage.setItem(keyOf(adminId, testId), JSON.stringify(draft));
  } catch {
    // Storage is full or switched off. The form itself is unaffected; only this safety net is missing.
  }
}

export function clearDraft(adminId: number, testId: number): void {
  try {
    sessionStorage.removeItem(keyOf(adminId, testId));
  } catch {
    // Nothing was stored either.
  }
}

export function loadDraft(adminId: number, testId: number): QuestionDraft | null {
  try {
    const draft = JSON.parse(
      sessionStorage.getItem(keyOf(adminId, testId)) ?? 'null',
    ) as QuestionDraft | null;
    return draft && Array.isArray(draft.form?.options) && Array.isArray(draft.form.testCases) ? draft : null;
  } catch {
    return null;
  }
}
