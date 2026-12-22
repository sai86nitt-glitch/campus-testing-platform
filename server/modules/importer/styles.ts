/** Look and mechanics shared by the workbooks this module writes (templates and exports). */
import ExcelJS from 'exceljs';
import { DEFAULT_APP_NAME } from '../../../shared/constants';
import { sanitizeForXlsx, truncateForCell, xlsxCellText } from '../../lib/xlsx';
import { columnLetter } from './cells';
import type { ColumnDef, SheetDef } from './table';

const COLOR = {
  dark: 'FF1F3864',
  pale: 'FFD9E1F2',
  white: 'FFFFFFFF',
  exampleFill: 'FFFFF8E1',
  exampleFont: 'FF7A6A3A',
  border: 'FFBFBFBF',
  link: 'FF0563C1',
} as const;

const FONT = 'Calibri';

const thin = { style: 'thin', color: { argb: COLOR.border } } as const;
export const BORDER: Partial<ExcelJS.Borders> = { top: thin, left: thin, bottom: thin, right: thin };
export const LINK_FONT: Partial<ExcelJS.Font> = {
  name: FONT,
  size: 11,
  color: { argb: COLOR.link },
  underline: true,
};
const solid = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const EXAMPLE_FILL = solid(COLOR.exampleFill);

/** Excel does not open rows taller than this. */
const MAX_ROW_HEIGHT = 409;

export function newWorkbook(): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = DEFAULT_APP_NAME;
  return workbook;
}

export async function toBuffer(workbook: ExcelJS.Workbook): Promise<Buffer> {
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/**
 * Text for one cell. Excel files write control characters as _xHHHH_, so a text that happens to contain such
 * a sequence (for example "_x0041_" in code) must have its underscore escaped or it is read back as "A".
 */
export function cellText(text: string): string {
  return xlsxCellText(text);
}

/** True when the text does not fit in one cell and `cellText` cuts it. */
export const isTooLongForCell = (text: string): boolean => truncateForCell(text) !== sanitizeForXlsx(text);

export function styleHeader(cell: ExcelJS.Cell, text: string, emphasized: boolean): void {
  cell.value = text;
  cell.font = { name: FONT, bold: true, size: 11, color: { argb: emphasized ? COLOR.white : COLOR.dark } };
  cell.fill = solid(emphasized ? COLOR.dark : COLOR.pale);
  cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
  cell.border = BORDER;
  cell.numFmt = 'General';
}

export type RowValues = Record<string, string | number | undefined>;

export interface DataSheetOptions {
  def: SheetDef;
  /** Columns to write, in order. */
  columns: ColumnDef[];
  rows: RowValues[];
  /** Marks all rows as examples by colour. */
  examples: boolean;
  /** Freeze the first column too (only sensible when it is narrow). */
  freezeFirstColumn?: boolean;
  /** Tallest row, in points: long texts are cut off visually but stay complete in the cell. */
  maxRowHeight?: number;
}

/** A sheet to fill in: styled and frozen header with comments, column formats and example or data rows. */
export function addDataSheet(workbook: ExcelJS.Workbook, options: DataSheetOptions): ExcelJS.Worksheet {
  const { def, columns, rows, examples } = options;
  const xSplit = options.freezeFirstColumn ? 1 : 0;
  const ws = workbook.addWorksheet(def.name, {
    views: [{ state: 'frozen', xSplit, ySplit: 1, topLeftCell: xSplit ? 'B2' : 'A2', activeCell: 'A2' }],
  });

  // Column styles first (ExcelJS copies them onto existing cells). They apply to every cell typed later.
  columns.forEach((column, i) => {
    const wsColumn = ws.getColumn(i + 1);
    wsColumn.width = column.width;
    wsColumn.alignment = { vertical: 'top', wrapText: true };
    // Text format stops Excel from turning 1/2 into a date, 007 into 7 and =x into a formula.
    if (isTextColumn(column)) wsColumn.numFmt = '@';
  });

  const header = ws.getRow(1);
  header.height = 32;
  columns.forEach((column, i) => {
    const cell = header.getCell(i + 1);
    styleHeader(cell, column.required ? `${column.header}*` : column.header, Boolean(column.required));
    cell.note = {
      texts: [
        { font: { bold: true, size: 9, name: FONT }, text: `${column.header}\n` },
        { font: { size: 9, name: FONT }, text: column.note },
      ],
    };
  });

  rows.forEach((values, r) => {
    const row = ws.getRow(r + 2);
    let lines = 1;
    columns.forEach((column, i) => {
      const value = values[column.key];
      const cell = row.getCell(i + 1);
      cell.alignment = { vertical: 'top', wrapText: true };
      cell.border = BORDER;
      if (isTextColumn(column)) cell.numFmt = '@';
      const color = examples ? { color: { argb: COLOR.exampleFont } } : {};
      if (column.kind === 'code') cell.font = { name: 'Consolas', size: 10, ...color };
      else if (examples) cell.font = { name: FONT, size: 11, italic: true, ...color };
      if (examples) cell.fill = EXAMPLE_FILL;
      if (typeof value === 'string' && value !== '') {
        cell.value = cellText(value);
        lines = Math.max(lines, wrappedLines(value, column.width - 2));
      } else if (typeof value === 'number') {
        cell.value = value;
      }
    });
    row.height = Math.min(options.maxRowHeight ?? MAX_ROW_HEIGHT, Math.max(18, lines * 14 + 4));
  });
  return ws;
}

const isTextColumn = (column: ColumnDef) => column.kind !== 'number' && column.kind !== 'choice';

function wrappedLines(text: string, charsPerLine: number): number {
  return text
    .split('\n')
    .reduce((n, line) => n + Math.max(1, Math.ceil(line.length / Math.max(charsPerLine, 8))), 0);
}

/** Adds a rule to rows 2 … lastRow of a column without creating those cells. */
export function addValidation(
  ws: ExcelJS.Worksheet,
  columnNumber: number,
  lastRow: number,
  rule: ExcelJS.DataValidation,
): void {
  const letter = columnLetter(columnNumber);
  // Worksheet.dataValidations is missing from the typings; cell.dataValidation would create every cell.
  const validations = (
    ws as unknown as { dataValidations: { add(range: string, rule: ExcelJS.DataValidation): void } }
  ).dataValidations;
  // Excel's own word for the blocking style is "stop"; "error" makes a file other programs refuse.
  validations.add(`${letter}2:${letter}${lastRow}`, {
    allowBlank: true,
    showErrorMessage: true,
    errorStyle: 'stop',
    ...rule,
  });
}

// ───────────────────────────── Instructions sheet ─────────────────────────────

/** Writes headings, paragraphs and a column reference onto a documentation sheet. */
export class DocumentationSheet {
  private readonly ws: ExcelJS.Worksheet;
  private row = 1;
  private static readonly WIDTHS = [22, 24, 11, 95];

  constructor(workbook: ExcelJS.Workbook, name: string) {
    this.ws = workbook.addWorksheet(name, {
      properties: { tabColor: { argb: 'FFFFC000' } },
      views: [{ showGridLines: false }],
    });
    DocumentationSheet.WIDTHS.forEach((width, i) => (this.ws.getColumn(i + 1).width = width));
  }

  private line(text: string, height: number, font: Partial<ExcelJS.Font>): ExcelJS.Cell {
    this.ws.mergeCells(this.row, 1, this.row, DocumentationSheet.WIDTHS.length);
    const cell = this.ws.getCell(this.row, 1);
    cell.value = cellText(text);
    cell.font = { name: FONT, ...font };
    cell.alignment = { wrapText: true, vertical: 'top' };
    this.ws.getRow(this.row).height = height;
    this.row += 1;
    return cell;
  }

  title(text: string): this {
    this.line(text, 26, { bold: true, size: 16, color: { argb: COLOR.dark } });
    return this;
  }

  heading(text: string): this {
    this.row += 1;
    const cell = this.line(text, 20, { bold: true, size: 12, color: { argb: COLOR.white } });
    cell.fill = solid(COLOR.dark);
    cell.alignment = { vertical: 'middle' };
    return this;
  }

  text(...paragraphs: string[]): this {
    for (const p of paragraphs) this.line(p, wrappedLines(p, 145) * 15 + 2, { size: 11 });
    return this;
  }

  important(text: string): this {
    this.line(text, wrappedLines(text, 135) * 15 + 2, { size: 11, bold: true });
    return this;
  }

  code(text: string): this {
    this.line(text, wrappedLines(text, 130) * 14 + 4, { name: 'Consolas', size: 10 });
    return this;
  }

  /** One line per column of the given sheets: which sheet, which column, required or not, what to enter. */
  columnReference(sheets: SheetDef[]): this {
    const writeRow = (values: string[], style: (cell: ExcelJS.Cell, value: string) => void) => {
      const row = this.ws.getRow(this.row);
      values.forEach((value, i) => style(row.getCell(i + 1), value));
      this.row += 1;
      return row;
    };
    writeRow(['Sheet', 'Column', 'Required?', 'What to enter'], (cell, value) =>
      styleHeader(cell, value, false),
    );
    for (const def of sheets) {
      for (const column of def.columns.filter((c) => !c.extra)) {
        const row = writeRow(
          [def.name, column.header, column.required ? 'Yes' : 'No', column.note],
          (cell, value) => {
            cell.value = value;
            cell.alignment = { wrapText: true, vertical: 'top' };
            cell.border = BORDER;
          },
        );
        row.height = wrappedLines(column.note, 95) * 15 + 2;
      }
    }
    return this;
  }
}
