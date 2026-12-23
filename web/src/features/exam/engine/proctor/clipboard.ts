/**
 * The internal clipboard of a test with `blockCopyPaste`: text copied inside the test stays in memory and can
 * be pasted inside the test; the system clipboard only ever receives a notice and a marker.
 */
import type { ClipboardPayload } from './types';

/** Custom clipboard format that says "the system clipboard was last written by the test page". */
export const CLIPBOARD_MARKER_MIME = 'application/x-ctp-clipboard';

/** The only text the test page writes to the system clipboard. */
export const CLIPBOARD_NOTICE = 'Copying text out of the test window is disabled during this test.';

const MARKER_PREFIX = 'ctp:';

export class InternalClipboard {
  text = '';
  /** CodeMirror copies the whole line when nothing is selected; pasting then inserts a line. */
  linewise = false;
  readonly marker: string;

  constructor(id: string) {
    this.marker = MARKER_PREFIX + id;
  }

  set(text: string, linewise = false): void {
    this.text = text;
    this.linewise = linewise;
  }

  has(): boolean {
    return this.text.length > 0;
  }

  clear(): void {
    this.text = '';
    this.linewise = false;
  }

  /** The system clipboard still holds what the test page wrote on its last copy or cut. */
  isOwn(payload: ClipboardPayload): boolean {
    if (payload.marker !== null) return payload.marker.startsWith(MARKER_PREFIX);
    // Clipboard managers and some remote sessions drop custom formats; the notice text is enough.
    return payload.text === CLIPBOARD_NOTICE;
  }

  /** Something else wrote the system clipboard (or the candidate never copied inside the test). */
  isExternal(payload: ClipboardPayload): boolean {
    if (this.isOwn(payload)) return false;
    return payload.text.length > 0 || payload.files > 0 || payload.types.length > 0;
  }
}
