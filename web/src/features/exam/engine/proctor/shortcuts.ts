/**
 * Browser shortcuts the test page cancels. Each one was pressed for real in Chromium (see the README section
 * "What the browser allows"): the list only contains keys whose keydown reaches the page and can be cancelled.
 */
import type { AdapterEvent } from './types';

export interface ShortcutRule {
  combo: string;
  why: string;
  /** Only on this platform family; both when absent. */
  platform?: 'mac' | 'other';
}

/**
 * `Mod` is Ctrl on Windows, Linux and ChromeOS and Cmd on macOS. It is deliberately not "either": on macOS
 * Ctrl+F / P / D / H / O are Emacs-style caret keys in every text field and Option+Arrow moves by word, so
 * they must keep working.
 *
 * Not listed, because no page can cancel them: Alt+Tab, Alt+F4, Cmd+Q, Cmd+Tab, Cmd+H, the Windows key, F11
 * while in fullscreen, and the screenshot shortcuts of the operating system.
 */
export const BLOCKED_SHORTCUTS: ShortcutRule[] = [
  { combo: 'Mod+P', why: 'print' },
  { combo: 'Mod+S', why: 'save page' },
  { combo: 'Mod+U', why: 'view source' },
  { combo: 'Mod+O', why: 'open file' },
  { combo: 'Mod+F', why: 'find bar takes focus (would look like leaving the test)' },
  { combo: 'Mod+G', why: 'find next' },
  { combo: 'F3', why: 'find next' },
  { combo: 'Mod+L', why: 'address bar' },
  { combo: 'Alt+D', why: 'address bar', platform: 'other' },
  { combo: 'F6', why: 'address bar', platform: 'other' },
  { combo: 'Mod+J', why: 'downloads', platform: 'other' },
  { combo: 'Mod+H', why: 'history', platform: 'other' },
  { combo: 'Mod+D', why: 'bookmark' },
  { combo: 'Mod+R', why: 'reload' },
  { combo: 'Mod+Shift+R', why: 'hard reload' },
  { combo: 'F5', why: 'reload', platform: 'other' },
  { combo: 'Mod+F5', why: 'hard reload', platform: 'other' },
  { combo: 'F11', why: 'browser fullscreen', platform: 'other' },
  { combo: 'F12', why: 'developer tools', platform: 'other' },
  { combo: 'Mod+Shift+I', why: 'developer tools', platform: 'other' },
  { combo: 'Mod+Shift+J', why: 'developer tools', platform: 'other' },
  { combo: 'Mod+Shift+C', why: 'developer tools' },
  { combo: 'Mod+Alt+I', why: 'developer tools', platform: 'mac' },
  { combo: 'Mod+Alt+J', why: 'developer tools', platform: 'mac' },
  { combo: 'Mod+Alt+C', why: 'developer tools', platform: 'mac' },
  { combo: 'Mod+Alt+U', why: 'view source', platform: 'mac' },
  { combo: 'Mod+Shift+Delete', why: 'clear browsing data', platform: 'other' },
  { combo: 'Alt+ArrowLeft', why: 'history back', platform: 'other' },
  { combo: 'Alt+ArrowRight', why: 'history forward', platform: 'other' },
  { combo: 'Mod+[', why: 'history back', platform: 'mac' },
  { combo: 'Mod+]', why: 'history forward', platform: 'mac' },
  { combo: 'F1', why: 'help opens a new tab', platform: 'other' },
  { combo: 'F7', why: 'caret browsing prompt', platform: 'other' },
  { combo: 'Shift+Escape', why: 'browser task manager', platform: 'other' },
  // In a normal window the browser keeps the next group for itself and the page never sees the key, so only
  // the tab switch that follows is recorded. In element fullscreen Chromium does deliver them, and
  // preventDefault() cancels them.
  { combo: 'Mod+T', why: 'new tab' },
  { combo: 'Mod+N', why: 'new window' },
  { combo: 'Mod+Shift+N', why: 'new private window' },
  { combo: 'Mod+W', why: 'close tab' },
  { combo: 'Mod+F4', why: 'close tab', platform: 'other' },
  { combo: 'Mod+Shift+W', why: 'close window' },
  { combo: 'Mod+Shift+T', why: 'reopen closed tab' },
  { combo: 'Mod+Tab', why: 'next tab', platform: 'other' },
  { combo: 'Mod+Shift+Tab', why: 'previous tab', platform: 'other' },
  { combo: 'Ctrl+Tab', why: 'next tab', platform: 'mac' },
  { combo: 'Ctrl+Shift+Tab', why: 'previous tab', platform: 'mac' },
  { combo: 'Mod+PageDown', why: 'next tab', platform: 'other' },
  { combo: 'Mod+PageUp', why: 'previous tab', platform: 'other' },
  ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit): ShortcutRule => ({
    combo: `Mod+${digit}`,
    why: `select tab ${digit}`,
  })),
];

export function blockedCombos(isMac: boolean): Set<string> {
  const family = isMac ? 'mac' : 'other';
  return new Set(
    BLOCKED_SHORTCUTS.filter((rule) => !rule.platform || rule.platform === family).map((rule) => rule.combo),
  );
}

/**
 * The normalised name of a keydown: modifiers in the order Mod, Ctrl or Meta (the one that is not Mod), Alt,
 * Shift, then the key. Empty for a bare modifier key.
 */
export function comboOf(event: AdapterEvent, isMac: boolean): string {
  const key = event.key ?? '';
  if (key === 'Control' || key === 'Meta' || key === 'Alt' || key === 'Shift' || key === '') return '';
  const parts: string[] = [];
  if (isMac ? event.metaKey : event.ctrlKey) parts.push('Mod');
  if (isMac ? event.ctrlKey : event.metaKey) parts.push(isMac ? 'Ctrl' : 'Meta');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  // Letters and digits go by the physical key, so Shift, AltGr and non-Latin layouts do not change the name.
  const code = event.code ?? '';
  let name = key.length === 1 ? key.toUpperCase() : key;
  if (/^Key[A-Z]$/.test(code)) name = code.slice(3);
  else if (/^Digit[0-9]$/.test(code)) name = code.slice(5);
  else if (code === 'BracketLeft') name = '[';
  else if (code === 'BracketRight') name = ']';
  parts.push(name);
  return parts.join('+');
}
