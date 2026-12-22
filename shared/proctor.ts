/** Proctoring event taxonomy. The server assigns severity from this table; clients cannot choose it. */
import type { ProctoringSettings } from './types';

export const SEVERITIES = ['violation', 'warning', 'info'] as const;
export type Severity = (typeof SEVERITIES)[number];

export interface ProctorEventDef {
  severity: Severity;
  /** Who may create the event. Client-sourced types are accepted in sync requests. */
  source: 'client' | 'server';
  /** Short label for tables and the Excel report. */
  label: string;
  /** One-line explanation for admins. */
  description: string;
  /** True when the event describes an episode with a duration (sent at start, updated at end). */
  episode: boolean;
}

export const PROCTOR_EVENTS = {
  tab_switch: {
    severity: 'violation',
    source: 'client',
    label: 'Switched tab or window',
    description: 'The test page was hidden: another tab, a minimised window or another desktop.',
    episode: true,
  },
  focus_lost: {
    severity: 'violation',
    source: 'client',
    label: 'Left the test window',
    description: 'The test window lost focus while still visible (another window or screen was used).',
    episode: true,
  },
  fullscreen_exit: {
    severity: 'violation',
    source: 'client',
    label: 'Exited fullscreen',
    description: 'Fullscreen mode was left during the test.',
    episode: true,
  },
  multiple_monitors: {
    severity: 'violation',
    source: 'client',
    label: 'Extra monitor connected',
    description: 'An extended display was detected during the test.',
    episode: true,
  },
  paste_blocked: {
    severity: 'warning',
    source: 'client',
    label: 'Paste blocked',
    description: 'Tried to paste text that did not come from inside the test.',
    episode: false,
  },
  copy_blocked: {
    severity: 'warning',
    source: 'client',
    label: 'Copy blocked',
    description: 'Tried to copy test content.',
    episode: false,
  },
  cut_blocked: {
    severity: 'warning',
    source: 'client',
    label: 'Cut blocked',
    description: 'Tried to cut test content.',
    episode: false,
  },
  drop_blocked: {
    severity: 'warning',
    source: 'client',
    label: 'Drag-and-drop blocked',
    description: 'Tried to drag content into or out of the test.',
    episode: false,
  },
  context_menu_blocked: {
    severity: 'info',
    source: 'client',
    label: 'Right-click blocked',
    description: 'Tried to open the context menu.',
    episode: false,
  },
  shortcut_blocked: {
    severity: 'info',
    source: 'client',
    label: 'Shortcut blocked',
    description: 'Pressed a blocked keyboard shortcut (print, save, view source, developer tools...).',
    episode: false,
  },
  second_tab: {
    severity: 'warning',
    source: 'client',
    label: 'Opened in a second tab',
    description: 'The same test was opened in another tab of the same browser.',
    episode: false,
  },
  page_reload: {
    severity: 'warning',
    source: 'client',
    label: 'Page reloaded',
    description: 'The exam page was reloaded or reopened.',
    episode: false,
  },
  connection_lost: {
    severity: 'warning',
    source: 'server',
    label: 'Connection lost',
    description: 'The server heard nothing from the test page for an extended period.',
    episode: true,
  },
  session_takeover: {
    severity: 'warning',
    source: 'server',
    label: 'Opened on another device or browser',
    description: 'The test was resumed elsewhere while the previous session was still active.',
    episode: false,
  },
  session_resumed: {
    severity: 'info',
    source: 'server',
    label: 'Session resumed',
    description: 'The test was resumed after the previous session had gone quiet.',
    episode: false,
  },
  ip_changed: {
    severity: 'info',
    source: 'server',
    label: 'IP address changed',
    description: 'The network address of the candidate changed during the test.',
    episode: false,
  },
  started: {
    severity: 'info',
    source: 'server',
    label: 'Test started',
    description: 'The candidate started the test.',
    episode: false,
  },
  submitted: {
    severity: 'info',
    source: 'server',
    label: 'Test submitted',
    description: 'The test was submitted.',
    episode: false,
  },
  time_extended: {
    severity: 'info',
    source: 'server',
    label: 'Time extended',
    description: 'An admin granted extra time.',
    episode: false,
  },
  reopened: {
    severity: 'info',
    source: 'server',
    label: 'Attempt reopened',
    description: 'An admin reopened the attempt after submission.',
    episode: false,
  },
} as const satisfies Record<string, ProctorEventDef>;

export type ProctorEventType = keyof typeof PROCTOR_EVENTS;

export const PROCTOR_EVENT_TYPES = Object.keys(PROCTOR_EVENTS) as ProctorEventType[];

export const CLIENT_EVENT_TYPES = PROCTOR_EVENT_TYPES.filter(
  (t) => PROCTOR_EVENTS[t].source === 'client',
) as ProctorEventType[];

export const VIOLATION_TYPES = PROCTOR_EVENT_TYPES.filter(
  (t) => PROCTOR_EVENTS[t].severity === 'violation',
) as ProctorEventType[];

export function eventDef(type: ProctorEventType): ProctorEventDef {
  return PROCTOR_EVENTS[type];
}

export function isClientEventType(type: string): type is ProctorEventType {
  return (CLIENT_EVENT_TYPES as string[]).includes(type);
}

/** Client-side thresholds (see docs/SPEC.md §7). */
export const PROCTOR_TUNING = {
  /** Away episodes shorter than this are ignored (spurious blur during fullscreen transitions etc.). */
  awayDebounceMs: 400,
  /** How often screen.isExtended is polled in addition to the change event. */
  monitorPollMs: 3_000,
} as const;

/** Types whose durations add up to "time away from the test". */
export const AWAY_TYPES: ProctorEventType[] = ['tab_switch', 'focus_lost', 'fullscreen_exit'];

/**
 * The proctoring rule a client event belongs to. When the rule is switched off for a test, the client does
 * not watch for the event and the server drops it if it arrives anyway. Types not listed are always on.
 */
export const EVENT_RULE: Partial<Record<ProctorEventType, keyof Omit<ProctoringSettings, 'maxViolations'>>> =
  {
    tab_switch: 'detectTabSwitch',
    focus_lost: 'detectTabSwitch',
    fullscreen_exit: 'requireFullscreen',
    multiple_monitors: 'blockMultipleMonitors',
    paste_blocked: 'blockCopyPaste',
    copy_blocked: 'blockCopyPaste',
    cut_blocked: 'blockCopyPaste',
    drop_blocked: 'blockCopyPaste',
    context_menu_blocked: 'blockCopyPaste',
  };

export function isEventEnabled(type: ProctorEventType, proctoring: ProctoringSettings): boolean {
  const rule = EVENT_RULE[type];
  return rule ? proctoring[rule] : true;
}
