import type { Request, RequestHandler } from 'express';
import multer from 'multer';
import { LIMITS } from '../../../shared/constants';
import { badRequest, HttpError } from '../../lib/errors';

export interface UploadedFile {
  /** Original file name (UTF-8). */
  name: string;
  data: Buffer;
  /** Detected from the content, not from the extension. */
  kind: 'xlsx' | 'csv';
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: LIMITS.uploadMaxBytes, files: 1, fields: 10, parts: 12 },
});

/** Accepts one multipart file in the field `file` (size-capped, kept in memory). */
export const singleFileUpload: RequestHandler = upload.single('file');

/** multer decodes file names as latin1; browsers send UTF-8. */
function decodeFileName(raw: string): string {
  const decoded = Buffer.from(raw, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? raw : decoded;
}

/** Looks at the first bytes: .xlsx files are ZIP archives; anything that is valid text is treated as CSV. */
export function detectFileKind(name: string, data: Buffer): 'xlsx' | 'csv' {
  if (data.length === 0) throw badRequest('The uploaded file is empty.');
  if (data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04)
    return 'xlsx';
  if (data.length >= 8 && data.readUInt32BE(0) === 0xd0cf11e0) {
    throw new HttpError(
      'unsupported_file',
      'This looks like an old-format Excel file (.xls) or a password-protected workbook. Save it as an Excel Workbook (.xlsx) without a password and upload it again.',
    );
  }
  const sample = data.subarray(0, Math.min(data.length, 8192));
  const isUtf16 =
    sample.length >= 2 &&
    ((sample[0] === 0xff && sample[1] === 0xfe) || (sample[0] === 0xfe && sample[1] === 0xff));
  if (!isUtf16 && sample.includes(0)) {
    throw new HttpError('unsupported_file', `"${name}" is not an Excel workbook (.xlsx) or a CSV file.`);
  }
  return 'csv';
}

export function uploadedFile(req: Request): UploadedFile {
  const file = req.file;
  if (!file) throw badRequest('Choose a file to upload (form field "file").');
  const name = decodeFileName(file.originalname || 'upload');
  return { name, data: file.buffer, kind: detectFileKind(name, file.buffer) };
}
