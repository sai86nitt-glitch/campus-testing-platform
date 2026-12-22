/**
 * What the coding screen remembers while the candidate visits other questions. Kept apart from
 * CodingQuestion.tsx so that the exam screen can create it without loading the editor.
 */
export interface CodingMemory {
  /** Share of the problem statement, in percent of the width. */
  statementShare: number;
  /** Share of the editor, in percent of the height of the right-hand side. */
  editorShare: number;
  /** Custom input per question. */
  stdin: Map<number, string>;
}

export const createCodingMemory = (): CodingMemory => ({
  statementShare: 44,
  editorShare: 58,
  stdin: new Map(),
});
