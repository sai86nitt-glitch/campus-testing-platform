/** Builders of upload files for the importer tests. Not used at runtime. */
import { readFileSync } from 'node:fs';
import { crc32, deflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import type { ImportIssue } from '../../../shared/types';
import { columnLetter } from './cells';
import type { UploadedFile } from './upload';

export const xlsxFile = (data: Buffer, name = 'upload.xlsx'): UploadedFile => ({ name, data, kind: 'xlsx' });
export const csvFile = (data: string | Buffer, name = 'upload.csv'): UploadedFile => ({
  name,
  data: Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'),
  kind: 'csv',
});
export const fixture = (name: string): Buffer => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

export type Cells = unknown[][];

/** A workbook written by ExcelJS: sheet name → rows. Null and undefined leave the cell out. */
export async function workbook(
  sheets: Record<string, Cells>,
  tweak?: (wb: ExcelJS.Workbook) => void,
): Promise<UploadedFile> {
  const wb = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = wb.addWorksheet(name);
    rows.forEach((row, r) => {
      row.forEach((value, c) => {
        if (value !== null && value !== undefined)
          ws.getCell(r + 1, c + 1).value = value as ExcelJS.CellValue;
      });
    });
  }
  tweak?.(wb);
  return xlsxFile(Buffer.from(await wb.xlsx.writeBuffer()));
}

export async function load(data: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as unknown as ArrayBuffer);
  return wb;
}

/** The parts of an issue that say where it is: "error MCQ!2 Marks". */
export const place = (issue: ImportIssue): string =>
  `${issue.level} ${issue.sheet}!${issue.row ?? '-'}${issue.column ? ` ${issue.column}` : ''}`;

// ───────────────────────────── hand-written files ─────────────────────────────

/** A ZIP archive with the given entries, for workbooks that no library would write. */
export function zip(entries: Record<string, string | Buffer>): Buffer {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const raw = Buffer.from(content);
    const packed = deflateRawSync(raw);
    const nameBytes = Buffer.from(name);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(8, 4);
    common.writeUInt32LE(crc32(raw), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(raw.length, 18);
    common.writeUInt16LE(nameBytes.length, 22);
    files.push(Buffer.from('PK\x03\x04', 'latin1'), common, nameBytes, packed);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, central, end]);
}

export const escapeXml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** <row> elements with inline strings, starting at row `from`. */
export function rowsXml(rows: Cells, from = 1): string {
  return rows
    .map((row, r) => {
      const cells = row.map((value, c) => {
        const ref = `${columnLetter(c + 1)}${from + r}`;
        if (value === null || value === undefined) return '';
        if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`;
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`;
      });
      return `<row r="${from + r}">${cells.join('')}</row>`;
    })
    .join('');
}

export interface RawSheet {
  name: string;
  /** Content of <sheetData>. */
  rows: string;
  /** XML after </sheetData>, such as data validations. */
  after?: string;
}

/** The entries of a minimal workbook with exactly the given sheet XML; style 1 is a cell with a border. */
export function rawWorkbookEntries(sheets: RawSheet[], sharedStrings: string[] = []): Record<string, string> {
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const packageRels = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const n = sheets.length;
  const entries: Record<string, string> = {
    '[Content_Types].xml': `${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${type}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="${type}.sharedStrings+xml"/></Types>`,
    '_rels/.rels': `${xml}<Relationships xmlns="${packageRels}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${xml}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets>${sheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${xml}<Relationships xmlns="${packageRels}">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${n + 1}" Type="${rel}/styles" Target="styles.xml"/><Relationship Id="rId${n + 2}" Type="${rel}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    'xl/styles.xml': `${xml}<styleSheet xmlns="${main}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0"/></cellXfs></styleSheet>`,
    'xl/sharedStrings.xml': `${xml}<sst xmlns="${main}">${sharedStrings.join('')}</sst>`,
  };
  sheets.forEach((sheet, i) => {
    entries[`xl/worksheets/sheet${i + 1}.xml`] =
      `${xml}<worksheet xmlns="${main}" xmlns:r="${rel}"><sheetData>${sheet.rows}</sheetData>${sheet.after ?? ''}</worksheet>`;
  });
  return entries;
}

export const rawWorkbook = (sheets: RawSheet[], sharedStrings?: string[]): UploadedFile =>
  xlsxFile(zip(rawWorkbookEntries(sheets, sharedStrings)));
