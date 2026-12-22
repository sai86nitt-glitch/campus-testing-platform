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
  print_attempt: {
    severity: 'warning',
    source: 'client',
    label: 'Print or screenshot key',
    description:
      'Pressed the print shortcut (blocked) or the Print Screen key (a page cannot block or confirm a screenshot).',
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
  network_offline: {
    severity: 'info',
    source: 'client',
    label: 'Computer went offline',
    description:
      "The candidate's browser reported that the computer had no network connection. The test keeps running and answers are sent when the connection returns.",
    episode: true,
  },
  page_stalled: {
    severity: 'info',
    source: 'client',
    label: 'Test page stopped running',
    description:
      'The test page was open and visible but did not run for a while: the computer slept, the browser was suspended, or the page was paused.',
    episode: true,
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
  session_moved: {
    severity: 'warning',
    source: 'server',
    label: 'Continued in another browser or device',
    description:
      'The test was resumed in a different browser or on a different device after the previous session had gone quiet.',
    episode: false,
  },
  session_resumed: {
    severity: 'info',
    source: 'server',
    label: 'Session resumed',
    description:
      'The test was opened again in the same browser, or after the previous session had gone quiet.',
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
  /** How often the test page checks that it is still running. */
  stallPollMs: 2_000,
  /** A visible test page whose timers did not run for this long was asleep or suspended (page_stalled). */
  stallMinMs: 15_000,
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
    // Printing or capturing the paper takes it out of the test, like copying. With the rule off the keys are
    // still cancelled and noted as shortcut_blocked.
    print_attempt: 'blockCopyPaste',
  };

export function isEventEnabled(type: ProctorEventType, proctoring: ProctoringSettings): boolean {
  const rule = EVENT_RULE[type];
  return rule ? proctoring[rule] : true;
}

/**
 * The only ways a later record of an episode may change the type of the stored event. An episode is sent when
 * it starts and again when more is known: a focus loss during which the page was hidden at some point IS a
 * tab switch (SPEC §7). Never the other way round, so a delayed older record cannot undo it. Both sides of
 * an entry must have the same severity and the same rule, because the violation was counted once already.
 */
export const EVENT_TYPE_UPGRADES: Partial<Record<ProctorEventType, readonly ProctorEventType[]>> = {
  focus_lost: ['tab_switch'],
};

export function canUpgradeEventType(from: ProctorEventType, to: ProctorEventType): boolean {
  return EVENT_TYPE_UPGRADES[from]?.includes(to) ?? false;
}

/** Client episode types: stored when they start (duration unknown) and completed when they end. */
export const CLIENT_EPISODE_TYPES = PROCTOR_EVENT_TYPES.filter(
  (t) => PROCTOR_EVENTS[t].source === 'client' && PROCTOR_EVENTS[t].episode,
) as ProctorEventType[];

/**
 * Why the SERVER ended an episode that the candidate's browser had left open (stored in the event's
 * `meta.closedBy`). The duration then runs up to that moment, so time during which the test was over or
 * was running in another page is never counted as time away:
 * - attempt_end: the attempt was submitted (by anyone) while the episode was open: "did not return".
 * - new_session: the test was started again through the personal link; the page that reported the episode
 *   can no longer report its end.
 * - page_reload: a new page load of the test reported in; the page that reported the episode is gone.
 */
export const EPISODE_CLOSED_BY = ['attempt_end', 'new_session', 'page_reload'] as const;
export type EpisodeClosedBy = (typeof EPISODE_CLOSED_BY)[number];

/** `meta.closedBy` of an event when the server ended its episode, else null. */
export function episodeClosedBy(meta: Record<string, unknown> | null | undefined): EpisodeClosedBy | null {
  const value = meta?.closedBy;
  return (EPISODE_CLOSED_BY as readonly unknown[]).includes(value) ? (value as EpisodeClosedBy) : null;
}
