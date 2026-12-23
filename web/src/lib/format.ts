/** Display formatting. Dates use the viewer's language and time zone. */
export { formatClock, formatDuration, formatScore, optionLetter } from '../../../shared/format';

const EMPTY = '–';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const dateTimeSeconds = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const dateTimeZone = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const timeOnly = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });
const integer = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const upToTwoDecimals = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

type Ms = number | null | undefined;

/** "22 Dec 2026, 14:05" (order and clock follow the viewer's language). */
export const formatDateTime = (ms: Ms): string => (ms == null ? EMPTY : dateTime.format(ms));
/** With seconds, for event timelines. */
export const formatDateTimeSeconds = (ms: Ms): string => (ms == null ? EMPTY : dateTimeSeconds.format(ms));
/** With the zone name, for anything a candidate plans around (test windows). */
export const formatDateTimeZone = (ms: Ms): string => (ms == null ? EMPTY : dateTimeZone.format(ms));
export const formatDate = (ms: Ms): string => (ms == null ? EMPTY : dateOnly.format(ms));
export const formatTime = (ms: Ms): string => (ms == null ? EMPTY : timeOnly.format(ms));

export const formatNumber = (n: number | null | undefined): string => (n == null ? EMPTY : integer.format(n));
/** 72.5 → "72.5%". Takes a percentage, not a ratio. */
export const formatPercent = (n: number | null | undefined): string =>
  n == null ? EMPTY : `${upToTwoDecimals.format(n)}%`;

/** plural(1, 'question') → "1 question"; plural(3, 'entry', 'entries') → "3 entries". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${formatNumber(count)} ${count === 1 ? one : many}`;
}

/** 90 → "1 h 30 min"; 45 → "45 min". For test durations, which are whole minutes. */
export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${upToTwoDecimals.format(bytes / (1024 * 1024))} MB`;
}

/** IANA name, e.g. "Asia/Kolkata". */
export function viewerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** Epoch ms → value of `<input type="datetime-local">` in the viewer's time zone ('' for null). */
export function toDateTimeInput(ms: Ms): string {
  if (ms == null) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The reverse of toDateTimeInput; null for an empty or incomplete value. */
export function fromDateTimeInput(value: string): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : ms;
}
