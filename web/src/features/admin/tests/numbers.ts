/** Number fields keep what was typed; these turn the text into a value or a message for the field. */
import { LIMITS } from '../../../../../shared/constants';

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export function parseWhole(text: string, min: number, max: number, error: string): Parsed<number> {
  const value = text.trim() === '' ? NaN : Number(text);
  return Number.isInteger(value) && value >= min && value <= max ? { ok: true, value } : { ok: false, error };
}

export const parseDuration = (text: string) =>
  parseWhole(
    text,
    LIMITS.minDurationMinutes,
    LIMITS.maxDurationMinutes,
    `Enter a whole number of minutes from ${LIMITS.minDurationMinutes} to ${LIMITS.maxDurationMinutes}`,
  );

/** Empty means that the test has no pass mark. */
export function parsePassPercent(text: string): Parsed<number | null> {
  if (text.trim() === '') return { ok: true, value: null };
  const value = Number(text);
  return value >= 0 && value <= 100
    ? { ok: true, value }
    : { ok: false, error: 'Enter a number from 0 to 100, or leave it empty for no pass mark' };
}
