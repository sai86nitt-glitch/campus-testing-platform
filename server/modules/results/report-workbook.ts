/**
 * The table writer under the Excel results report: ExcelJS' streaming workbook, one look for every sheet,
 * and regular pauses for the event loop. The report is built inside the process that serves candidates who
 * are sitting a test at that moment, so building a large one may be slow but must never block.
 */
import { Readable, Writable } from 'node:stream';
import ExcelJS from 'exceljs';
import { truncateForCell, xlsxCellText } from '../../lib/xlsx';

export type CellValue = string | number | Date | null;
export type Tone = 'good' | 'caution' | 'bad' | 'muted';

export interface ReportColumn {
  header: string;
  /** In characters. Not 9: ExcelJS takes that for "no width set" and leaves it out of the file. */
  width: number;
  /** Dates get the date-time format even without this. */
  format?: NumberFormat;
  /** Wraps long text; only wrapped columns count towards the height of a row. */
  wrap?: boolean;
  align?: 'left' | 'center' | 'right';
  monospace?: boolean;
}

export interface SheetOptions {
  /** Columns that stay visible while scrolling sideways. */
  frozenColumns?: number;
  /** A row grows with its wrapped text up to this many lines (default 8). */
  maxLines?: number;
  autoFilter?: boolean;
  /** How many pages wide the sheet prints (default 1). */
  pagesWide?: number;
}

export const NUMBER_FORMATS = {
  integer: '0',
  score: '0.00',
  percent: '0.00%',
  duration: '[h]:mm:ss',
  dateTime: 'yyyy-mm-dd hh:mm:ss',
} as const;
export type NumberFormat = keyof typeof NUMBER_FORMATS;

/** Rows in one Excel sheet, header included. */
const MAX_SHEET_ROWS = 1_048_576;
const LINE_HEIGHT_POINTS = 15;
/** How long building may hold the event loop before other requests get their turn. */
const MAX_BUSY_MS = 10;
const SHARED_STRINGS_CHUNK_CHARS = 64 * 1024;

const solid = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const thinLine: Partial<ExcelJS.Border> = { style: 'thin', color: { argb: 'FFD9D9D9' } };

const HEADER_STYLE: Partial<ExcelJS.Style> = {
  font: { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } },
  fill: solid('FF1F3864'),
  alignment: { vertical: 'middle', horizontal: 'center', wrapText: true },
  border: { bottom: thinLine, right: thinLine },
};

const TONES: Record<Tone, { fill?: ExcelJS.Fill; color: string }> = {
  good: { fill: solid('FFE2F0D9'), color: 'FF375623' },
  caution: { fill: solid('FFFFF2CC'), color: 'FF7F6000' },
  bad: { fill: solid('FFF8D7DA'), color: 'FF842029' },
  muted: { color: 'FF6B6B6B' },
};

/** Durations are stored as fractions of a day, which is how Excel adds them up and averages them. */
export function excelDuration(ms: number | null | undefined): number | null {
  return ms == null ? null : Math.max(0, Math.round(ms / 1000)) / 86_400;
}

export class ReportWorkbook {
  private readonly chunks: Buffer[] = [];
  private readonly writer: ExcelJS.stream.xlsx.WorkbookWriter;
  private busySince = performance.now();

  constructor(properties: { creator: string; createdAt: number }) {
    const sink = new Writable({
      write: (chunk: Buffer, _encoding, done) => {
        this.chunks.push(chunk);
        done();
      },
    });
    const created = new Date(properties.createdAt);
    const creator = truncateForCell(properties.creator);
    this.writer = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: sink,
      // Without this the streaming writer silently drops every font, fill and number format.
      useStyles: true,
      useSharedStrings: true,
      creator,
      lastModifiedBy: creator,
      created,
      modified: created,
    } as Partial<ExcelJS.stream.xlsx.WorkbookStreamWriterOptions>);
    streamSharedStrings(this.writer);
  }

  addSheet(name: string, columns: ReportColumn[], options: SheetOptions = {}): ReportSheet {
    const sheet = this.writer.addWorksheet(name, {
      views: [{ state: 'frozen', xSplit: options.frozenColumns ?? 0, ySplit: 1 }],
      pageSetup: {
        orientation: 'landscape',
        paperSize: 9, // A4
        fitToPage: true,
        fitToWidth: options.pagesWide ?? 1,
        fitToHeight: 0,
        printTitlesRow: '1:1',
        margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
      },
      headerFooter: { oddFooter: '&L&A&RPage &P of &N' },
    });
    return new ReportSheet(sheet, columns, options, () => this.breathe());
  }

  /** Lets other requests run when this one has been busy for a while. */
  async breathe(): Promise<void> {
    if (performance.now() - this.busySince < MAX_BUSY_MS) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
    this.busySince = performance.now();
  }

  async finish(): Promise<Buffer> {
    await this.writer.commit();
    return Buffer.concat(this.chunks);
  }
}

export class ReportSheet {
  /** Rows that did not fit into the sheet. */
  omittedRows = 0;
  private rowCount = 1;
  private readonly styles: Map<string, Partial<ExcelJS.Style>>[];

  constructor(
    private readonly sheet: ExcelJS.Worksheet,
    private readonly columns: ReportColumn[],
    private readonly options: SheetOptions,
    private readonly breathe: () => Promise<void>,
  ) {
    this.styles = columns.map(() => new Map());
    sheet.columns = columns.map((column) => ({ width: column.width }));
    const header = sheet.addRow(columns.map((column) => truncateForCell(column.header)));
    header.eachCell((cell) => {
      cell.style = HEADER_STYLE;
    });
    const lines = Math.max(1, ...columns.map((c) => countLines(c.header, c.width - 4, 6)));
    // One spare line leaves room for the filter button.
    header.height = (lines + 1) * LINE_HEIGHT_POINTS;
    header.commit();
  }

  /** Appends one record; `tones` colours cells by column index. */
  async addRow(values: CellValue[], tones: Record<number, Tone | undefined> = {}): Promise<void> {
    if (this.rowCount >= MAX_SHEET_ROWS) {
      this.omittedRows += 1;
      return;
    }
    this.rowCount += 1;
    const maxLines = this.options.maxLines ?? 8;
    let lines = 1;
    const row = this.sheet.addRow([]);
    this.columns.forEach((column, index) => {
      const raw = values[index] ?? null;
      const value = typeof raw === 'string' ? cellText(raw) : raw;
      const cell = row.getCell(index + 1);
      cell.value = value;
      cell.style = this.styleFor(index, value instanceof Date ? 'dateTime' : undefined, tones[index]);
      if (column.wrap && typeof value === 'string' && lines < maxLines) {
        // Column widths count digits, and running text in Calibri is about a tenth narrower than digits.
        const charsPerLine = column.monospace ? column.width - 1 : column.width * 1.1 - 1;
        lines = Math.max(lines, countLines(value, charsPerLine, maxLines));
      }
    });
    // Always explicit: left to itself, Excel grows a row to its full text, and one long program would fill
    // several screens.
    row.height = lines * LINE_HEIGHT_POINTS;
    row.commit();
    await this.breathe();
  }

  finish(): void {
    if (this.options.autoFilter ?? true) {
      this.sheet.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: this.rowCount, column: this.columns.length },
      };
    }
    this.sheet.commit();
  }

  /** ExcelJS caches a style by object identity, so every cell of a kind has to share one object. */
  private styleFor(
    index: number,
    defaultFormat: NumberFormat | undefined,
    tone: Tone | undefined,
  ): Partial<ExcelJS.Style> {
    const column = this.columns[index]!;
    const format = column.format ?? defaultFormat;
    const cache = this.styles[index]!;
    const key = `${format} ${tone}`;
    let style = cache.get(key);
    if (!style) {
      style = cellStyle({ ...column, format }, tone);
      cache.set(key, style);
    }
    return style;
  }
}

function cellStyle(column: ReportColumn, tone?: Tone): Partial<ExcelJS.Style> {
  const look = tone ? TONES[tone] : undefined;
  const align = column.align ?? (column.format ? undefined : 'left');
  return {
    font: {
      name: column.monospace ? 'Consolas' : 'Calibri',
      size: column.monospace ? 10 : 11,
      ...(look ? { color: { argb: look.color } } : {}),
    },
    alignment: {
      vertical: 'top',
      wrapText: column.wrap ?? false,
      ...(align ? { horizontal: align } : {}),
      // Keeps text clear of a right-aligned number in the column before it.
      ...(align === 'left' ? { indent: 1 } : {}),
    },
    ...(column.format ? { numFmt: NUMBER_FORMATS[column.format] } : {}),
    ...(look?.fill ? { fill: look.fill } : {}),
  };
}

function cellText(text: string): string | null {
  return xlsxCellText(text) || null;
}

/** Lines a wrapped text takes at a column width given in characters, counted no further than `max`. */
export function countLines(text: string, width: number, max: number): number {
  let lines = 0;
  let start = 0;
  while (lines < max) {
    const end = text.indexOf('\n', start);
    const length = (end < 0 ? text.length : end) - start;
    lines += Math.max(1, Math.ceil(length / Math.max(1, width)));
    if (end < 0) break;
    start = end + 1;
  }
  return Math.min(lines, max);
}

/**
 * ExcelJS serialises the table of all distinct texts (every answer of every candidate) in one synchronous
 * step at the very end. This replaces that step with a stream which is only read as fast as it compresses.
 */
function streamSharedStrings(writer: ExcelJS.stream.xlsx.WorkbookWriter): void {
  const internals = writer as unknown as {
    sharedStrings: { count: number; totalRefs: number; values: string[] };
    zip: { append(source: Readable, entry: { name: string }): void };
  };
  writer.addSharedStrings = async () => {
    const { count, totalRefs, values } = internals.sharedStrings;
    // ExcelJS leaves the part out of the package's relationships when there are no texts.
    if (count === 0) return;
    internals.zip.append(Readable.from(sharedStringsXml(values, totalRefs), { objectMode: false }), {
      name: 'xl/sharedStrings.xml',
    });
  };
}

function* sharedStringsXml(values: string[], totalRefs: number): Generator<Buffer> {
  let xml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"' +
    ` count="${totalRefs}" uniqueCount="${values.length}">`;
  for (const value of values) {
    const escaped = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    xml += `<si><t xml:space="preserve">${escaped}</t></si>`;
    if (xml.length >= SHARED_STRINGS_CHUNK_CHARS) {
      yield Buffer.from(xml);
      xml = '';
    }
  }
  yield Buffer.from(`${xml}</sst>`);
}
