import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatDateTime,
  formatMinutes,
  fromDateTimeInput,
  plural,
  toDateTimeInput,
} from './format';

describe('format', () => {
  it('converts datetime-local values both ways in the viewer’s zone', () => {
    const ms = new Date(2026, 11, 5, 9, 7).getTime();
    expect(toDateTimeInput(ms)).toBe('2026-12-05T09:07');
    expect(fromDateTimeInput('2026-12-05T09:07')).toBe(ms);
    expect(toDateTimeInput(null)).toBe('');
    expect(fromDateTimeInput('')).toBeNull();
    expect(fromDateTimeInput('nonsense')).toBeNull();
  });

  it('shows a dash for missing dates, including but not only null', () => {
    expect(formatDateTime(null)).toBe('–');
    expect(formatDateTime(undefined)).toBe('–');
    expect(formatDateTime(0)).not.toBe('–');
  });

  it('formats counts, durations and sizes', () => {
    expect(plural(1, 'question')).toBe('1 question');
    expect(plural(0, 'entry', 'entries')).toBe('0 entries');
    expect([45, 60, 90].map(formatMinutes)).toEqual(['45 min', '1 h', '1 h 30 min']);
    expect(formatBytes(10 * 1024 * 1024)).toBe('10 MB');
  });
});
