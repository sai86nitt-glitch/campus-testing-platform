# Exam client engine

Everything the candidate's exam screens need that is not rendering: proctoring, answers, navigation, the
clock, saving, recovery after a reload, and the endings. Framework-free TypeScript; the screens subscribe to
one snapshot and call actions.

```
engine/
  index.ts              public API (import from here; it does not load CodeMirror)
  device.ts             collectClientInfo, runSystemCheck
  messages.ts           every candidate-facing text the engine produces
  session/
    session.ts          createExamSession: the store
    browser.ts          startExam / loadExam / openExamSession, token store, API transport
    mirror.ts           the localStorage backup of unsaved work
    types.ts            ExamSnapshot, ExamSession and friends
  proctor/
    proctor.ts          the proctoring state machine (no DOM access)
    browser-adapter.ts  the only file that touches window, document, navigator, screen
    cm-clipboard.ts     clipboard rules for the CodeMirror editor (import it directly, see below)
    clipboard.ts, shortcuts.ts, types.ts
  testing/              fakes for your own tests: FakeAdapter, FakeServer, createSessionHarness
```

## 1. Starting and resuming

Two screens are involved: the candidate's home page (`/c/:inviteToken`, with the system check and the Start
button) and the exam page.

```tsx
// Home page: system check, then Start.
import { runSystemCheck, requestFullscreen, startExam } from '../exam/engine';

const check = runSystemCheck(home.test.proctoring); // run again on "Check again"
// check.ok, check.items[] → { id, label, required, status: 'pass' | 'fail' | 'warning', message }

async function onStartClick() {
  // FIRST, in the click handler itself: fullscreen needs the user gesture, and it is gone after an await.
  if (home.test.proctoring.requireFullscreen) await requestFullscreen();
  try {
    await startExam(inviteToken); // POST /api/candidate/:inviteToken/start with collectClientInfo()
    navigate(examPath); // the exam page picks the result up with loadExam()
  } catch (error) {
    // ApiError (web/src/lib/api): requirements_not_met, test_not_available, invalid_attempt_state…
    // Show error.message; if fullscreen was entered above, leave it again.
  }
}
```

```tsx
// Exam page.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { loadExam, openExamSession, type ExamSession } from '../exam/engine';

function ExamPage({ inviteToken }: { inviteToken: string }) {
  const [session, setSession] = useState<ExamSession | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadExam(inviteToken).then(
      (handoff) => {
        if (cancelled) return;
        if (!handoff) return navigate(homePath); // no token in this tab: Start / Resume lives on the home page
        setSession(openExamSession(handoff, inviteToken));
      },
      (error) => showLoadError(error), // network or server problem: offer "Try again"
    );
    return () => {
      cancelled = true;
    };
  }, [inviteToken]);

  useEffect(() => {
    if (!session) return;
    session.start(); // listeners, timers, proctoring, first sync
    return () => session.destroy(); // detaches everything; the attempt itself goes on
  }, [session]);

  if (!session) return <LoadingScreen />;
  return <Exam session={session} />;
}

function Exam({ session }: { session: ExamSession }) {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  // …render from snapshot and session.exam
}

function Countdown({ session }: { session: ExamSession }) {
  // Its own store: only this component re-renders every second.
  const clock = useSyncExternalStore(session.subscribeClock, session.getClockSnapshot);
  return <span>{formatClock(clock.remainingMs)}</span>;
}
```

- `loadExam` returns the result of `startExam` once (kept in memory). After a reload of the exam page it asks
  `GET /api/attempt` with the token from sessionStorage, which does **not** rotate the token. It returns
  `null` when the tab has no usable token (a new tab, or the token was replaced): send the candidate to the
  home page, where Resume issues a new one.
- `start()` / `destroy()` may be called repeatedly (React StrictMode mounts twice). Create the session once per
  hand-over, not in render.
- The attempt token lives in memory and in sessionStorage only. Never put it in a URL, in localStorage or in
  React state that is logged. `openExamSession` clears it when the attempt has ended or was superseded.
- `session.exam` is the `ExamPayload` (questions, candidate, test title, rules). It does not change.

Without the helpers: `createExamSession({ exam, transport, adapter, storage, … })` takes any
`ExamTransport`, `ProctorAdapter` and `StorageLike`; that is how the tests run it.

## 2. The snapshot

`session.getSnapshot()` returns the same object until something changes; nested objects and each entry of
`answers` keep their identity while their content is the same, so `memo` components work.

| Field | Meaning |
| --- | --- |
| `status` | `active` · `submitting` (waiting for the server to confirm; can return to `active`, see section 4) · `submitted` (confirmed end, see `ended`) · `superseded` (opened elsewhere) · `failed` (the server refused for good, see `failure`) |
| `editable` | `false` whenever answers must not change (not active, or this is the blocked second tab). Disable inputs with it. |
| `answers[questionId]` | `{ questionId, response, flagged, visited, answered, saved }`. `answered` is `isAnswered` of shared/scoring (untouched starter code is not an answer). `saved`: the server has exactly this state. |
| `currentQuestionId`, `currentIndex` | The question on screen and its position in `session.exam.questions`. |
| `counts` | `{ total, answered, flagged, visited }` for the navigator and the submit dialog. |
| `save` | `{ state: 'saved' \| 'unsaved' \| 'saving' \| 'retrying', lastSavedAt, unsavedCount }`. `lastSavedAt` is the candidate's clock (epoch ms) at the last answered request. |
| `connection`, `connectionMessage` | `online` · `reconnecting` (a request failed, retrying) · `offline` (the browser reports no network). The message is ready for a banner; `null` while online. |
| `localBackup` | `false` when localStorage cannot be written. Unsaved work then lives in this tab only. |
| `deadlineAt` | Server time of the deadline. Moves when an admin extends the time. |
| `timeWarning` | `{ thresholdMs, message }` when 5 minutes / 1 minute (`EXAM.warnAtMs`) are left; `null` otherwise. |
| `violations` | `{ count, limit }`. `limit` 0 means the test only records. |
| `overlay` | `{ kind, title, message, actionLabel }` or `null`. While set, the test must be hidden (section 4). |
| `warning` | The violation dialog (section 4) or `null`. |
| `notice` | A short toast, e.g. after a blocked paste, or `null`. |
| `submit` | `{ state: 'idle' \| 'sending' \| 'retrying' \| 'confirmed', trigger: 'candidate' \| 'time_expired' \| null, attempts, error }`. |
| `ended` | `{ reason, submittedAt, answeredCount, questionCount, message }` once `status` is `submitted`. |
| `failure` | `{ code, message }` (the server's own message) once `status` is `failed`. |
| `supersededMessage` | Text for the "opened elsewhere" screen once `status` is `superseded`. |

The clock is a second store (`subscribeClock` / `getClockSnapshot`): `{ remainingSeconds, remainingMs,
expired }`, changing once a second. `remainingMs` is a whole number of seconds, rounded up like
`formatClock`. `session.getRemainingMs()` computes the exact value now. `session.getTimeSpentMs(id)` is the
time spent on a question so far (not part of the snapshot, because it changes all the time).

## 3. Actions

| Action | Notes |
| --- | --- |
| `start()`, `destroy()` | See section 1. |
| `goTo(id)`, `next()`, `previous()` | Navigation; marks the question as visited. `next`/`previous` stop at the ends. |
| `setResponse(id, response \| null)` | Returns `{ ok: true }` or `{ ok: false, reason, message }`. `too_long`: the answer exceeds the server's limit (20 000 characters, 64 KB of code) and was **not** stored: show the message next to the field. `read_only`: the test is not editable. Throws on a programming error (unknown question, wrong response type, two options for a single-choice question). |
| `selectOption(id, optionId, selected?)` | MCQ convenience: single choice selects, multiple choice toggles; `selected` forces the state. Option ids are stored in display order. |
| `clearResponse(id)` | "Clear answer". |
| `setFlagged(id, flagged)`, `toggleFlagged(id)` | Mark for review. |
| `submit()` | Sends the final answers and submits, at once (it does not wait for a retry delay). Idempotent; retried until the server confirms. Ask "are you sure" before calling it. |
| `syncNow()` | "Retry now": sends without waiting for the retry delay or the heartbeat. |
| `enterFullscreen()` | **Needs a user gesture.** Resolves `true` when fullscreen was entered. |
| `dismissWarning()`, `dismissNotice()`, `dismissTimeWarning()` | Close the corresponding element. |
| `suspendAwayDetection(ms)` | Call right before the app itself opens something that takes focus away (a native file dialog), so that it is not counted. |
| `editorClipboard` | Pass to `proctorClipboard()` for the code editor (section 5). |

Call every change through the session: controlled inputs render `snapshot.answers[id].response` and call
`setResponse` on each change. Choices and flags are sent at once, text `EXAM.typingDebounceMs` after the last
keystroke; you never trigger saving yourself.

### Calls that need a user gesture

Browsers only allow fullscreen from a click or key handler, and only for about five seconds after it.

- `requestFullscreen()` (before a session exists, for the Start button) and `session.enterFullscreen()` (the
  overlay's button) must be the first thing the handler does, before any `await`.
- Nothing else needs a gesture. The "Leave site?" question of the browser only appears once the candidate has
  interacted with the page; that is the browser's rule.

## 4. Overlay, warning, notice: what to show

**`snapshot.overlay`** — render a full-page cover with `title`, `message` and, when `actionLabel` is not
null, one button that calls `session.enterFullscreen()` directly from `onClick`. Use
`<Dialog dismissible={false}>` or an equivalent cover that makes the test **inert and unreadable** (do not
leave question text legible behind a translucent backdrop). The timer keeps running and stays visible.

| `kind` | Title | Button |
| --- | --- | --- |
| `fullscreen` (before the first entry) | Enter fullscreen to continue | Enter fullscreen |
| `fullscreen` (after leaving it) | Return to fullscreen to continue | Return to fullscreen |
| `multiple_monitors` | Disconnect your extra screen | none: it clears by itself when the screen is unplugged |
| `second_tab` | This test is already open in another tab | none: this tab takes over by itself when the other one is closed |

If `enterFullscreen()` resolves `false`, the browser refused; keep the overlay and tell the candidate to try
again or press F11.

**`snapshot.warning`** — a modal after a violation has ended (the candidate is back):
`{ id, type, durationMs, count, limit, title, message, consequence }`, for example title "Warning 2 of 5",
message "You left the test window for 12 seconds. Switching to another tab, window or app during the test is
not allowed. This has been recorded.", consequence "After 3 more violations your test will be submitted
automatically." (`null` when the test only records). One button, "I understand", calling
`dismissWarning()`. A new `id` is a new warning. If the overlay is up at the same time, the overlay wins.

**`snapshot.notice`** — a toast (`{ id, type, message }`) for blocked actions that are not violations: paste
from outside, copying question text, drag and drop, the context menu, a blocked shortcut, a second tab.
Auto-dismiss it after a few seconds with `dismissNotice()`.

**`snapshot.timeWarning`** — a toast or banner; `dismissTimeWarning()`. It disappears by itself when the time
is extended. Style the countdown itself from `clock.remainingMs` if you want it red at the end.

**Connection** — show `connectionMessage` as a banner while it is not null, `save.state` near the timer
("Saved", "Saving…", "Not saved yet: retrying"), and a "Retry now" button calling `syncNow()`. The candidate
keeps working while offline; nothing is lost while the page stays open (and, with `localBackup`, across a
reload).

**Endings** — switch the whole screen on `status`:

| `status` | Show |
| --- | --- |
| `submitting` | A blocking "Submitting your test…" state. With `submit.state === 'retrying'` show `submit.error` and keep the page open; it retries by itself. |
| `submitted` | `ended.message` (it names the reason: candidate, time is up, violation limit, organisers) and, when present, `ended.answeredCount` of `ended.questionCount`. Never a score. |
| `superseded` | `supersededMessage` and a link back to the candidate's home page, where Resume works. |
| `failed` | `failure.message` (the server's words) and a link back to the home page. Answers that were not saved stay in the local backup and are sent after a resume in this browser. |

When the clock reaches zero the session submits by itself (`submit.trigger === 'time_expired'`): it sends
the last answers, hears from the server that the deadline still stands, and then submits. If the organisers
extended the time in those last seconds, `status` goes from `submitting` **back to `active`** with the new
deadline. So treat `submitting` as a cover over the test, not as a one-way step: keep the exam mounted and
the candidate's place in it.

## 5. What the screens must do themselves

- **Render everything.** The engine produces state and texts, no DOM.
- **Hide the test behind the overlay** and keep it inert; restore focus to the question when the overlay
  closes. Move focus into the warning dialog and back.
- **Code editor**: pass the clipboard extension, memoised, or copy and paste inside the editor will not
  follow the rules of the test:

  ```tsx
  import { proctorClipboard } from '../exam/engine/proctor/cm-clipboard'; // not in index.ts: it loads CodeMirror

  const clipboard = useMemo(() => proctorClipboard(session.editorClipboard), [session]);
  <CodeEditor extensions={clipboard} … />
  ```

  It returns no extension when the test does not block copy and paste. Plain `<textarea>` and `<input>`
  fields need nothing: the document-level handlers cover them, and text copied in one field can be pasted in
  another (also into the editor) through the in-memory clipboard.
- **Question text**: `<Markdown links={false}>`; a followed link would count as leaving the test. No
  `target="_blank"`, no iframes that take focus, no `window.open`, no `alert` / `confirm` / `prompt`.
- **Focus**: anything of your own that moves focus out of the window (a native file picker) must be
  announced with `suspendAwayDetection(ms)` first. In-page dialogs, menus and tooltips are fine.
- **Keyboard**: the engine cancels the browser shortcuts listed in `BLOCKED_SHORTCUTS` unless your handler
  called `preventDefault()` first (the editor's own Ctrl/Cmd+F search keeps working). Do not bind your own
  actions to those keys elsewhere.
- **Leaving**: the session asks the browser's "Leave site?" while the test runs (`confirmLeave: false` in
  `openExamSession` switches it off). Do not add another `beforeunload` handler. Inside the SPA, block your
  own navigation away from the exam page while `status` is `active`.
- **Accessibility**: announce `notice`, `timeWarning` and connection changes in a live region.

## 6. System check

`runSystemCheck(proctoring, win?)` returns `{ ok, clientInfo, items }`. Items, in display order: `desktop`,
`browser`, `single_monitor`, `fullscreen` (each `required` only when the test has the rule; a rule the test
does not have always passes) and `storage` (never blocks: a `warning` that reloads are risky). The first
three come from `checkClientRequirements` of shared/device, which the server repeats on start; `fullscreen`
and `storage` can only be judged in the browser. `collectClientInfo(win?)` alone returns the `ClientInfo`
that `startExam` sends.

## 7. How saving works (for debugging)

- Every change raises the question's `seq` and is written to localStorage (`ctp:exam:<attemptId>`) at once.
- `POST /api/attempt/sync` goes out every `EXAM.heartbeatMs`, at once after a choice, a flag or a violation,
  and `EXAM.typingDebounceMs` after typing or navigation. It carries only answers the server has not
  acknowledged, cumulative time totals that grew, and unacknowledged proctor events.
- One request at a time. A body never exceeds 1 MiB, 50 events or 500 answers; the rest follows at once.
- Failures (network, 5xx, 429, 408, timeout after 20 s) are retried after 1 s, 2 s, 4 s … 30 s, each scaled
  to 50–100 %. `Retry-After` is respected. The browser's `online` event retries at once.
- On `pagehide` one last request is sent with `fetch(…, { keepalive: true })` (under 60 kB; larger answers
  stay in the local backup). It is the only request that may overlap another.
- On start or resume the backup is merged question by question: the higher `seq` wins, and whatever the
  server has not seen is sent with the first sync. A backup of another attempt, an unreadable one, or parts
  the server would reject are dropped. The backup is deleted when the server confirms the end.
- The clock: remaining time = server deadline − estimated server time. The estimate is re-measured with
  every response (middle of the round trip) and advances with the monotonic clock in between. The
  candidate's wall clock is only used to notice that the computer slept; the countdown is then corrected at
  once. The page never ends the test on its own count alone: at zero it first syncs, and submits only when
  the answer shows the same deadline. A request without an answer after 20 s is given up and repeated; if its
  answer arrives later it is ignored.

## 8. Proctoring: what is recorded

Rules come from `exam.test.proctoring`; a rule that is off is neither watched nor enforced.

| Rule | Behaviour | Events (`shared/proctor.ts`) |
| --- | --- | --- |
| `detectTabSwitch` | An episode runs from the moment the page is hidden or unfocused until it is visible and focused again. Shorter than `PROCTOR_TUNING.awayDebounceMs` is ignored. | `tab_switch` (the page was hidden at some point) or `focus_lost` |
| `requireFullscreen` | Overlay until fullscreen is entered; overlay again and an episode whenever it is left. Esc must be held to leave (Chromium). | `fullscreen_exit` |
| `blockMultipleMonitors` | Overlay and an episode while `screen.isExtended` is true. | `multiple_monitors` |
| `blockCopyPaste` | Paste from outside, copying or cutting page text, drag and drop and the context menu are cancelled. Copy and paste of the candidate's own text inside the test works through memory. | `paste_blocked`, `copy_blocked`, `cut_blocked`, `drop_blocked`, `context_menu_blocked` |
| always | Browser shortcuts (print, save, find, reload, developer tools, tab keys…) are cancelled. A second tab of the same attempt is blocked. A reload or resume is noted. | `shortcut_blocked`, `second_tab`, `page_reload` |

- An episode is sent twice under one id: when it is confirmed (`durationMs: null`, so that someone who never
  comes back is on record) and when it ends (with the duration). The server counts it once.
- Leaving fullscreen and switching away at the same time is **one** violation, not two: overlapping
  `tab_switch` / `focus_lost` / `fullscreen_exit` episodes share one event; `meta.also` names the other
  types. An extra screen is always its own event.
- Events never contain what was typed, copied or pasted, only lengths and data types.
- `desktopOnly` is enforced before the start (system check and server), not during the test.

## 9. What the browser allows

Browser proctoring deters and documents; it cannot prevent. Say so to whoever reads the reports.

- **Cannot be detected at all**: a second device (phone, another laptop), another person in the room, notes
  on paper, a virtual machine or remote-desktop viewer watching the screen, screen recording or screenshots
  by the operating system (Print Screen is only noted on Windows, after the fact), a second monitor that
  mirrors the first, browser extensions that read or change the page, and a candidate who modifies the page
  in developer tools. Every signal comes from the candidate's own browser and can be forged.
- **Cannot be blocked, only recorded**: Alt+Tab, Cmd+Tab, the Windows key, Alt+F4, Cmd+Q, Cmd+H and F11
  while in fullscreen never reach the page as cancellable keys. Leaving is recorded as `tab_switch` /
  `focus_lost` / `fullscreen_exit` with its duration. Tab and window shortcuts (Ctrl+T, Ctrl+N, Ctrl+W,
  Ctrl+Tab, Ctrl+1…9) can be cancelled only in fullscreen; in a normal window only the switch that follows
  is recorded.
- **Focus loss is not proof of cheating.** A system notification, a password manager prompt, a battery
  warning or an antivirus pop-up takes the focus as well. Short losses are filtered, the rest is recorded
  with its duration, and the report wording says "left the test window", not why.
- **Extra screens** are only visible in Chromium-based browsers (`screen.isExtended`). With the rule on,
  other browsers are refused at the system check. Screens connected through a hardware splitter are
  invisible.
- **Second tab** detection (Web Locks) works inside one browser profile. Another browser, a private window
  or another device is handled by the server instead: the newest session wins and the older one stops with
  "opened elsewhere".
- **Fullscreen** can only be entered from a user gesture, so after a reload the candidate has to click once
  more. Browsers show their own "press Esc to exit" hint.
- **Copy and paste**: the block covers the clipboard and drag and drop of this page. Typing from a second
  screen, or an extension that injects text, is not covered. Browsers without custom clipboard formats fall
  back to recognising the notice text.
- **Time away is measured by the candidate's browser.** The server stores it but cannot verify it; a long
  silence shows up separately as the server's own `connection_lost` event.
- **Closing the tab** cannot be prevented. The browser asks "Leave site?" (only after an interaction with
  the page), the last changes are sent with a keepalive request that browsers limit to 64 KiB, and the rest
  waits in localStorage on that computer. A crash loses at most the time-per-question accounting of the last
  seconds, no answers.
- **localStorage** holds the unsent answers of the running attempt in clear text until the server has them,
  and is removed on a confirmed end (leftovers of other attempts after two days). On a shared computer in
  private mode, or with storage blocked, there is no backup: the system check warns.
- **Mobile detection** (`desktopOnly`) is a usability gate built on user agent, touch and screen signals; a
  determined candidate can spoof it.

Verified in real Chromium during prototyping: event order on tab switches, fullscreen transitions, reloads,
`pagehide`, keepalive requests and the cancellable shortcuts. In this repository the engine is covered by
unit tests on fakes and jsdom; Playwright coverage of the assembled exam page belongs to `e2e/`.

## 10. Testing screens built on the engine

```ts
import { createSessionHarness } from '../exam/engine/testing/fakes';

const h = createSessionHarness({ proctoring: { detectTabSwitch: true, maxViolations: 3 } });
render(<Exam session={h.session} />);
h.session.start();
h.adapter.switchTabAway();          // FakeAdapter drives focus, visibility, fullscreen, screens, keys
h.adapter.advance(5_000);           // virtual time: no real timers
h.adapter.switchTabBack();
await h.run(1_000);                 // lets time pass and the FakeServer answer
expect(screen.getByText('Warning 1 of 3')).toBeVisible();
```

`h.transport` holds every request (`respond()`, `fail()`, `loseResponse()`), `h.server` is a small model of
the attempt API (`end('admin')`, `deadlineAt`, `answers`, `events`), `h.storage` an in-memory Storage, and
`reloadHarness(h)` simulates a reload. Wrap calls that change the snapshot in `act()` in component tests.
