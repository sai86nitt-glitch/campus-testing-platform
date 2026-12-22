/** The sentences candidates read, derived from the test's settings. */
import type { ProctoringSettings, PublicTestInfo, QuestionCounts } from '../../../../shared/types';
import { formatDateTimeZone, plural } from '../../lib/format';

export const totalQuestions = (counts: QuestionCounts) => counts.mcq + counts.subjective + counts.coding;

/** "6 multiple choice, 2 written answers and 2 Python coding problems". */
export function questionKinds({ mcq, subjective, coding }: QuestionCounts): string {
  const kinds = [
    mcq > 0 && `${mcq} multiple choice`,
    subjective > 0 && plural(subjective, 'written answer'),
    coding > 0 && plural(coding, 'Python coding problem'),
  ].filter((kind) => kind !== false);
  return joinList(kinds);
}

/** When the test can be started, or null when there is no window. */
export function windowText({ startsAt, endsAt }: Pick<PublicTestInfo, 'startsAt' | 'endsAt'>): string | null {
  if (startsAt != null && endsAt != null)
    return `Start between ${formatDateTimeZone(startsAt)} and ${formatDateTimeZone(endsAt)}`;
  if (startsAt != null) return `Opens on ${formatDateTimeZone(startsAt)}`;
  if (endsAt != null) return `Start before ${formatDateTimeZone(endsAt)}`;
  return null;
}

export function equipmentFact(p: ProctoringSettings): { label: string; value: string; detail: string } {
  const browser = p.blockMultipleMonitors
    ? 'Use a recent version of Google Chrome or Microsoft Edge, with one screen only.'
    : 'Use an up-to-date browser.';
  return {
    label: 'What you need',
    value: p.desktopOnly ? 'A laptop or desktop computer' : 'A laptop or desktop computer is best',
    detail: p.desktopOnly ? `${browser} Phones and tablets cannot be used for the test.` : browser,
  };
}

export interface Rule {
  id: string;
  title: string;
  text: string;
}

/** The rules this test imposes (SPEC §7), in plain words. A rule that is switched off is not mentioned. */
export function rulesOf(p: ProctoringSettings): Rule[] {
  const rules: Rule[] = [];
  if (p.requireFullscreen)
    rules.push({
      id: 'fullscreen',
      title: 'Stay in fullscreen',
      text: 'The test opens in fullscreen. If you leave it, the questions are hidden until you return, and it is recorded.',
    });
  if (p.detectTabSwitch)
    rules.push({
      id: 'window',
      title: 'Stay in the test window',
      text: 'Switching to another tab, window or app is recorded, together with how long you were away. Close other programs and turn off notifications before you start.',
    });
  if (p.blockMultipleMonitors)
    rules.push({
      id: 'monitors',
      title: 'Use one screen',
      text: 'The test cannot be started or continued while a second monitor or projector is connected. Connecting one during the test is recorded.',
    });
  if (p.blockCopyPaste)
    rules.push({
      id: 'clipboard',
      title: 'No copying in or out',
      text: 'You cannot paste text from outside or copy the questions, and attempts are recorded. Copying and pasting your own text inside the test works.',
    });
  if (p.desktopOnly)
    rules.push({
      id: 'desktop',
      title: 'Use a laptop or desktop computer',
      text: 'The test does not open on phones and tablets.',
    });
  const limit = violationRule(p);
  if (limit) rules.push(limit);
  return rules;
}

function violationRule(p: ProctoringSettings): Rule | null {
  // Only these count towards the limit; blocked copying and pasting is recorded but never ends a test.
  const counted = [
    p.requireFullscreen && 'leaving fullscreen',
    p.detectTabSwitch && 'leaving the test window',
    p.blockMultipleMonitors && 'connecting a second screen',
  ].filter((item) => item !== false);
  if (counted.length === 0) return null;
  const list = joinList(counted, 'or');
  const each = `${list.charAt(0).toUpperCase()}${list.slice(1)} counts as a violation`;
  if (p.maxViolations === 0)
    return {
      id: 'violations',
      title: 'Violations are recorded',
      text: `${each}. Violations do not end the test, but the organisers see each one.`,
    };
  if (p.maxViolations === 1)
    return {
      id: 'violations',
      title: 'The first violation ends the test',
      text: `${each}. After the first one, your test is submitted automatically and you cannot continue.`,
    };
  return {
    id: 'violations',
    title: `${p.maxViolations} violations end the test`,
    text: `${each}. You are warned after each one. At violation ${p.maxViolations}, your test is submitted automatically and you cannot continue.`,
  };
}

export function joinList(items: string[], word: 'and' | 'or' = 'and'): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} ${word} ${items[items.length - 1]}`;
}

/** "in 2 days", "in 3 h 5 min", "in less than a minute". */
export function waitText(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  if (minutes <= 1) return 'in less than a minute';
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `in ${hours} h` : `in ${hours} h ${minutes % 60} min`;
  return `in ${plural(Math.floor(hours / 24), 'day')}`;
}
