/**
 * Small helpers shared by everything that writes .xlsx files (question/candidate exports, the results
 * report). Behaviour was verified against ExcelJS 4.4.0, LibreOffice and openpyxl.
 */

/** Excel refuses more than 32,767 characters in one cell. */
export const EXCEL_CELL_CHAR_LIMIT = 32767;

/**
 * Removes characters that are illegal in XML 1.0 and normalises line endings to "\n". ExcelJS already
 * drops C0 control characters but not U+FFFE / U+FFFF, and a lone surrogate would corrupt the sheet XML.
 */
export function sanitizeForXlsx(text: string): string {
  return (
    text
      .replace(/\r\n?/g, '\n')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
  );
}

/**
 * Text that is safe to put in one cell: sanitised, and cut to the cell limit with a visible marker (so a
 * reader of the sheet knows the full text is in the admin console) instead of producing a broken file.
 */
export function truncateForCell(text: string, limit: number = EXCEL_CELL_CHAR_LIMIT): string {
  const clean = sanitizeForXlsx(text);
  if (clean.length <= limit) return clean;
  const marker = `\n… [TRUNCATED: ${clean.length.toLocaleString('en-US')} characters in total - open the admin console for the full text]`;
  let cut = Math.max(0, limit - marker.length);
  // Do not cut a surrogate pair in half.
  if (cut > 0 && /[\uD800-\uDBFF]/.test(clean.charAt(cut - 1))) cut -= 1;
  return clean.slice(0, cut) + marker;
}

/**
 * Text ready to be assigned to a cell: sanitised, cut to the cell limit, and with literal "_xHHHH_" sequences
 * escaped. Excel (and ExcelJS when reading) decodes "_x0041_" in a shared string to "A", so text that merely
 * looks like such an escape must be protected with "_x005F_".
 */
export function xlsxCellText(text: string, limit: number = EXCEL_CELL_CHAR_LIMIT): string {
  return truncateForCell(text, limit).replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_');
}

/** True when `timeZone` is an IANA zone this server's ICU data knows (the value comes from a browser). */
export function isValidTimeZone(timeZone: string): boolean {
  if (typeof timeZone !== 'string' || timeZone.length === 0 || timeZone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

// Constructing an Intl.DateTimeFormat is slow (~45 µs); a report converts thousands of timestamps.
const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

/**
 * ExcelJS writes a JS Date using its UTC fields, and Excel itself has no notion of time zones. To make a
 * cell SHOW the wall-clock time of `timeZone`, shift the instant so that its UTC fields equal the local
 * fields in that zone (daylight saving is resolved per timestamp by Intl). Milliseconds are dropped
 * because Excel rounds them inconsistently when displaying hh:mm:ss.
 */
export function toExcelDateInTimeZone(epochMs: number, timeZone: string): Date {
  let formatter = zoneFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    zoneFormatters.set(timeZone, formatter);
  }
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(epochMs))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return new Date(
    Date.UTC(
      parts.year ?? 1970,
      (parts.month ?? 1) - 1,
      parts.day ?? 1,
      parts.hour ?? 0,
      parts.minute ?? 0,
      parts.second ?? 0,
    ),
  );
}

/** Offset of a zone at a given instant, e.g. "UTC+05:30" (for labels such as "All times in …"). */
export function utcOffsetLabel(epochMs: number, timeZone: string): string {
  const shifted = toExcelDateInTimeZone(epochMs, timeZone).getTime();
  const base = Math.floor(epochMs / 1000) * 1000;
  const minutes = Math.round((shifted - base) / 60000);
  const abs = Math.abs(minutes);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `UTC${minutes < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}
