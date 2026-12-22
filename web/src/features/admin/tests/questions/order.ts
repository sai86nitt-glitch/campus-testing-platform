/** Pure helpers for the order of questions in a test. */

/** Moves the item at `from` so that it ends up at index `to`. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (from < 0 || from >= items.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, item!);
  return next;
}

export interface SectionGroup<T> {
  section: string;
  /** The same section already appeared above, with other questions in between. */
  continued: boolean;
  items: { question: T; index: number }[];
}

/** Neighbouring questions with the same section. The order of the questions is not changed. */
export function groupBySection<T extends { section: string }>(questions: readonly T[]): SectionGroup<T>[] {
  const groups: SectionGroup<T>[] = [];
  questions.forEach((question, index) => {
    let group = groups.at(-1);
    if (!group || group.section !== question.section) {
      const continued = groups.some((g) => g.section === question.section);
      group = { section: question.section, continued, items: [] };
      groups.push(group);
    }
    group.items.push({ question, index });
  });
  return groups;
}

/**
 * Where a question just added at the end belongs: after the last other question of its section. Null when it
 * is in the right place already, which includes a section nobody used before.
 */
export function placeInSection<T extends { id: number; section: string }>(
  questions: readonly T[],
  addedId: number,
): T[] | null {
  const from = questions.findIndex((q) => q.id === addedId);
  const added = questions[from];
  if (!added) return null;
  const last = questions.findLastIndex((q) => q.id !== addedId && q.section === added.section);
  if (last < 0 || last + 1 === from) return null;
  return moveItem(questions, from, last < from ? last + 1 : last);
}
