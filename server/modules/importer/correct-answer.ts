/** The grammar of the Correct Answer column. */
import { cleanKey, excerpt } from './cells';
import { OPTION_LETTERS } from './columns';

export type CorrectAnswer =
  { ok: true; letters: string[]; warnings: string[] } | { ok: false; message: string };

const isLetter = (token: string) => (OPTION_LETTERS as readonly string[]).includes(token);

/**
 * Accepted: one or more option letters in any case, separated by commas, semicolons, slashes, "|", "&", "+",
 * "and" or spaces, with decoration such as "(b)", "B." or "Option B". With a warning also a run of letters
 * ("AC") and the exact text of one option ("TRUE").
 *
 * Refused: numbers (2 may mean the second option or the option with the value 2), letters of empty options
 * and everything else.
 *
 * @param options option letter → option text ('' when the cell is empty)
 */
export function parseCorrectAnswer(cellText: string, options: Record<string, string>): CorrectAnswer {
  const raw = cleanKey(cellText);
  if (!raw) return { ok: false, message: 'Correct Answer is required but the cell is empty.' };
  const filled = OPTION_LETTERS.filter((letter) => options[letter]);
  const optionKey = (letter: string) => cleanKey(options[letter] ?? '').toLowerCase();
  const warnings: string[] = [];

  const tokens = raw
    .toUpperCase()
    .replace(/\b(?:OPTIONS?|ANSWERS?|ANS|CHOICES?|CORRECT)\b\s*[:=-]?\s*/g, ' ')
    .split(/[,;/|&+\s]+|\bAND\b/)
    .map((token) => token.replace(/^[([{]+|[)\]}.:]+$/g, ''))
    .filter(Boolean);

  let letters: string[];
  if (tokens.length > 0 && tokens.every(isLetter)) {
    letters = tokens;
    for (const letter of new Set(tokens)) {
      const clash = filled.find((other) => other !== letter && optionKey(other) === letter.toLowerCase());
      if (clash) {
        warnings.push(
          `"${letter}" was read as Option ${letter}, but the text of Option ${clash} is also "${letter}". Check that Option ${letter} is the correct one.`,
        );
      }
    }
  } else if (/^[+-]?\d+([.,]\d+)?$/.test(raw)) {
    return {
      ok: false,
      message: `Correct Answer "${raw}" is a number. Type the letter of the option instead (A for the first option, B for the second, and so on), because a number could mean the position or the text of an option.`,
    };
  } else {
    const sameText = filled.filter((letter) => optionKey(letter) === raw.toLowerCase());
    const run = tokens.length === 1 ? tokens[0]!.split('') : [];
    if (sameText.length === 1) {
      letters = sameText;
      warnings.push(
        `Correct Answer "${excerpt(raw)}" was matched to the text of Option ${sameText[0]}. Type the letter ${sameText[0]} to avoid this message.`,
      );
    } else if (sameText.length > 1) {
      return {
        ok: false,
        message: `Correct Answer "${excerpt(raw)}" is the text of several options (${sameText.join(', ')}). Type the letter of the correct one.`,
      };
    } else if (run.length > 1 && run.every(isLetter) && new Set(run).size === run.length) {
      letters = run;
      warnings.push(
        `Correct Answer "${raw}" was read as the options ${run.join(', ')}. Separate the letters with commas to avoid this message.`,
      );
    } else {
      const bad = tokens.find((token) => !isLetter(token));
      const detail = bad && tokens.some(isLetter) ? ` ("${excerpt(bad, 15)}" is not an option letter)` : '';
      return {
        ok: false,
        message: `Correct Answer "${excerpt(raw)}" is not valid${detail}. Type the letter of the correct option, for example B, or several letters separated by commas if more than one is correct, for example A,C.`,
      };
    }
  }

  const unique = [...new Set(letters)].sort();
  const missing = unique.filter((letter) => !(filled as string[]).includes(letter));
  if (missing.length > 0) {
    return {
      ok: false,
      message: `Correct Answer refers to Option ${missing.join(' and Option ')}, but ${missing.length > 1 ? 'those options are' : 'that option is'} empty.`,
    };
  }
  return { ok: true, letters: unique, warnings };
}
