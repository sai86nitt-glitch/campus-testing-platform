# Web app handbook

The React app: the admin console (`/admin…`), the candidate pages (`/t/…`, `/c/…`) and the exam
(`/c/…/exam`). Read the root `CLAUDE.md` first; this file covers what is specific to `web/`.

## Run it

```bash
npm run dev                                   # API on :3000 and web on :5173 → http://localhost:5173
API_PROXY_TARGET=http://localhost:3100 npx vite --port 5174 --strictPort   # web only, against another API
npx tsc -p web --noEmit                       # types
npx vitest run --project web                  # unit tests (add a path to run one file)
npx vite build                                # production bundle in dist/web
```

Sign in with `admin@example.com` / `admin12345` (development only).

The production server sends a strict CSP that the Vite dev server does not. Before you finish something that
loads a worker, WebAssembly, an image or a library that compiles code, check it once with `npx vite build` and
the API running with `NODE_ENV=production`.

## Layout and ownership

```
index.html, public/            entry page, favicon
src/main.tsx                   providers and router start-up
src/router.tsx                 every route (final: pages only replace file contents)
src/styles/index.css           design tokens (@theme) and base styles
src/lib/                       no UI: api, queryClient, session, forms, format, clipboard, cn, hooks
src/components/ui/             the UI kit, imported from '…/components/ui'
src/components/                shared pieces above the kit: Markdown, StatusBadges, RootLayout, error pages
src/components/CodeEditor.tsx  code editor                           (Python runner engineer)
src/python/                    browser Python runner                 (Python runner engineer)
src/features/admin/            sign-in, console frame, account, team (foundation)
src/features/admin/tests/      dashboard and test workspace          (test workspace engineer)
src/features/admin/results/    results tab and candidate report      (results engineer)
src/features/candidate/        layout, landing page, candidate home  (candidate engineer)
src/features/exam/             exam UI                               (exam engineer)
src/test/                      setup, render helpers, API mock
```

- **A page file default-exports its component**; the router needs nothing else from it. Each page is its own
  chunk. Put helpers and sub-components in new files next to the page.
- Do not import from another feature's folder. The exam must not pull in admin code. If two features need the
  same thing, it belongs in `components/` or `lib/`.
- `lib/`, `components/ui/`, `router.tsx` and `styles/` are shared. Extend them additively and say so in your
  report. `components/Placeholder.tsx` goes away with the last placeholder page.

| Address | File | Frame |
|---|---|---|
| `/admin/login` | `features/admin/LoginPage.tsx` | none |
| `/admin` | `features/admin/tests/TestsPage.tsx` | AdminLayout |
| `/admin/tests/:testId` | `features/admin/tests/tabs/OverviewTab.tsx` | AdminLayout → TestWorkspace |
| `…/questions`, `…/candidates`, `…/settings` | `features/admin/tests/tabs/*Tab.tsx` | AdminLayout → TestWorkspace |
| `…/results` | `features/admin/results/ResultsTab.tsx` | AdminLayout → TestWorkspace |
| `…/attempts/:attemptId` | `features/admin/results/AttemptReportPage.tsx` | AdminLayout only (no tabs) |
| `/admin/account`, `/admin/team` | `features/admin/{Account,Team}Page.tsx` | AdminLayout |
| `/t/:shareToken`, `/c/:inviteToken` | `features/candidate/{Landing,CandidateHome}Page.tsx` | CandidateLayout |
| `/c/:inviteToken/exam` | `features/exam/ExamPage.tsx` | none: render your own `<main>` and `<h1>` |

AdminLayout and CandidateLayout already render `<main>` with padding and a maximum width. Import routing from
`react-router`. An error thrown while rendering shows `RouteErrorPage` inside the frame.

## Calling the API

`lib/api.ts` is typed by the route map in `shared/api.ts`. The key decides which options are required.

```ts
import { api, uploadFile, downloadUrls, isApiError } from '../../../lib/api';

const { test } = await api('GET /api/admin/tests/:id', { params: { id } });
await api('POST /api/admin/tests/:id/status', { params: { id }, body: { status: 'published' } });
await api('POST /api/attempt/sync', { token: attemptToken, body, keepalive: true });
const preview = await uploadFile('POST /api/admin/tests/:id/questions/import/preview', { id }, file);
<Button href={downloadUrls.report(id)} download>Download Excel report</Button>
```

Options: `params`, `body`, `token` (Bearer, for `/api/attempt`), `signal`, `keepalive` (browsers refuse
keepalive bodies over 64 KiB in total, which surfaces as `network_error`).

Failures reject with `ApiError { status, code, message, details, retryAfterMs }`:

| Case | `status` | `code` |
|---|---|---|
| Error from the API | HTTP status | a code from `ERROR_CODES` |
| No response: offline, server down, `AbortSignal.timeout()` | 0 | `network_error` |
| Response that is not the API's JSON (proxy error page) | HTTP status | `unexpected_response` |
| Cancelled through `signal` | – | not an `ApiError`: the browser's `AbortError` |

`message` is written for people; show it. Branch on `code` with `isApiError(error, 'has_attempts')`.

### Queries

```ts
const query = useQuery({
  queryKey: queryKeys.tests.detail(testId),
  queryFn: ({ signal }) => api('GET /api/admin/tests/:id', { params: { id: testId }, signal }),
  select: (data) => data.test,
});
if (query.data) …            // check data first: a failed background refresh keeps the old data
else if (query.isError) return <ErrorState title="Could not load the test" error={query.error} onRetry={() => query.refetch()} />;
else return <LoadingArea />;
```

- **Keys come from `queryKeys` in `lib/queryClient.ts`**, never inline. The cached value is the whole response
  (`{ test }`), so every user of a key sees the same shape; unwrap with `select`.
- Prefixes nest: invalidate `queryKeys.tests.one(id)` after a change inside a test and `queryKeys.tests.all`
  after one that also shows on the dashboard. Admin keys must start with `'admin'`: signing in or out drops
  them all.
- Defaults: fresh for 15 s, two retries for network errors and 502–504, none for other errors, no refetch on
  window focus. Mutations never retry. Use `refetchInterval` for live data.

```ts
const publish = useMutation({
  mutationFn: () => api('POST /api/admin/tests/:id/status', { params: { id }, body: { status: 'published' } }),
  onSuccess: () => { void queryClient.invalidateQueries({ queryKey: queryKeys.tests.all }); toast.success('Test published'); },
  onError: (error) => toast.error('Could not publish the test', { description: errorMessage(error) }),
});
```

### Session

Inside AdminLayout, `useCurrentAdmin()` returns `{ admin, appName }`. When any admin request answers 401
`unauthenticated`, the user goes to `/admin/login?next=<current address>`; pages do nothing for it. Outside the
console, `useAppName()` gives the app name.

## Forms

Keep values in state, check them on submit, show errors at the fields. `AccountPage.tsx` is a page form and
`AddAdminDialog` in `TeamPage.tsx` a dialog form; copy the closest one.

```tsx
const [errors, setErrors] = useState<FieldErrors>({});           // { email: 'Enter a valid email address' }
const [formError, setFormError] = useState<string | null>(null); // everything without a field

const submit = (event: FormEvent) => {
  event.preventDefault();
  const checked = validate(candidateInputSchema, form);          // zod schema from shared/schemas.ts
  setErrors(checked.errors);
  setFormError(null);
  if (checked.ok) save.mutate(checked.data);
  else focusFirstInvalid(formRef.current);
};

onError: (error) => {
  const split = splitApiError(error, ['name', 'email']);         // the fields this form can show
  setErrors(split.fields);
  setFormError(split.message);                                   // null when every issue has its field
  focusFirstInvalid(formRef.current);
}

<form ref={formRef} noValidate onSubmit={submit}>
  {formError && <Alert tone="danger">{formError}</Alert>}
  <Field label="Email" error={errors.email} required><Input type="email" … /></Field>
```

- The server answers `400 validation_error` with `details.issues: { path, message }[]`. Paths are dotted:
  `settings.proctoring.maxViolations`, `options.2.text`. Listing `options` in `splitApiError` also covers
  `options.2.text`; look it up as `errors['options.2.text']`.
- zod's own wording for empty or too long values is technical. Override it for fields people often leave empty
  (`if (!form.name.trim()) errors.name = 'Enter a name'`) and set `maxLength` from `LIMITS` on inputs.
- Numbers: keep the input's text in state and convert on submit, or typing "1." becomes impossible.
- Date and time: `<Input type="datetime-local">` with `toDateTimeInput(ms)` / `fromDateTimeInput(value)`.
- Always `noValidate` on `<form>`; a `Dialog` with `onSubmit` sets it itself.
- Errors belonging to a form go in the form. Toasts are for results of actions without a form.
- zod adds about 25 KB (gzipped). Candidate pages should prefer a few hand-written checks.

## UI kit

`import { Button, Field, Input } from '../../components/ui';`

`className` on a component is for **placement** (margin, width, grid position). Utilities are not merged, so
overriding padding, colour or height may silently lose; use the props.

**Buttons**

```tsx
<Button variant="primary" icon={Plus} onClick={add}>New test</Button>   // secondary (default), ghost, danger; size sm, md, lg
<Button type="submit" variant="primary" loading={save.isPending}>Save</Button>   // busy: keeps focus, ignores clicks and Enter
<Button to="/admin/tests/3">Open</Button>  <Button href={url} download>Download template</Button>
<IconButton label="Delete question 3" tooltip="Delete" icon={Trash2} onClick={remove} />
<CopyButton value={test.shareUrl} label="Copy link" />  <CopyButton iconOnly value={code} label="Copy access code" />
```

One primary button per view. `type` defaults to `button`.

**Form controls** (inside `Field`, which provides label, hint, error and the ARIA wiring)

```tsx
<Field label="Duration" hint="Whole minutes." error={errors.durationMinutes} required><Input type="number" suffix="minutes" … /></Field>
<Field label="Description" optional aside={`${text.length} / ${LIMITS.descriptionMaxChars}`}><Textarea autoGrow maxRows={12} … /></Field>
<Field label="Input"><Textarea mono … /></Field>
<Field label="Search" hideLabel><Input type="search" placeholder="Search by name or email" … /></Field>
<Field label="Difficulty"><Select value={level} onValueChange={setLevel} options={[{ value: 'easy', label: 'Easy' }]} /></Field>
<Field label="Password"><PasswordInput autoComplete="new-password" … /></Field>
```

A custom control takes its id and ARIA attributes from `useFieldControl()`. These bring their own label:

```tsx
<Checkbox checked={shuffle} onCheckedChange={setShuffle} label="Shuffle questions" hint="…" />   // aria-label without label; indeterminate
<Switch checked={on} onCheckedChange={setOn} label="Require fullscreen" hint="Leaving fullscreen is recorded." />
<RadioGroup label="Access" variant="cards" value={mode} onValueChange={setMode}
  options={[{ value: 'open', label: 'Open link', hint: 'Anyone with the link can register.' }, …]} />   // orientation="horizontal"
<FileDropzone label="Choose an Excel file or drop it here" accept={['.xlsx', '.csv']} onFile={upload.mutate} busy={upload.isPending} error={…} />
```

**Page structure**

```tsx
<PageHeader title={test.title} back={{ to: '/admin', label: 'Tests' }} meta={<TestStatusBadge status={test.status} />} description="…" actions={<Button>…</Button>} />
<Card title="Share link" description="…" actions={…} footer={…}>…</Card>      // padded={false} for a table inside
<StatGrid><StatTile label="Submitted" value={980} detail="of 1,204 registered" /></StatGrid>
<TabLinks label="Test sections" links={[{ to: base, label: 'Overview', end: true }, …]} />   // tabs that are routes
<Tabs label="Result" tabs={[{ value: 'out', label: 'Output', count: 3, panel: <pre>…</pre> }]} />   // tabs inside a page
```

`PageHeader` renders the page's `<h1>` and sets the tab title; without one call `useDocumentTitle(title)`.

**Status and feedback**

```tsx
<Badge tone="warning" dot>Needs review</Badge>          // neutral, accent, success, warning, danger
<TestStatusBadge status={…} />  <IntegrityBadge rating={…} />       // from components/StatusBadges
<Alert tone="warning" title="…" action={<Button size="sm">…</Button>}>…</Alert>   // info, success, warning, danger
<EmptyState icon={FileSpreadsheet} title="No questions yet" description="…" action={…} />
<ErrorState title="Could not load the results" error={error} onRetry={refetch} />
<LoadingArea label="Loading results" />  <Spinner label="Saving" />  <Skeleton className="h-4 w-40" />  <SkeletonText lines={3} />
<ProgressBar label="Answers graded" value={3} max={12} />          // no value: indeterminate; size="thin"

const toast = useToast();
toast.success('Candidate added');  toast.error('Could not copy', { description: '…' });  toast.info('…', { duration: 0 });
```

**Dialogs, menus, tooltips**

```tsx
{editing && (
  <Dialog open onClose={close} onSubmit={submit} title="Add candidate" size="md"     // sm, md, lg, xl
    footer={<><Button onClick={close}>Cancel</Button><Button type="submit" variant="primary">Add</Button></>}>
    …fields…
  </Dialog>
)}

const confirm = useConfirm();
if (await confirm({ title: `Delete “${test.title}”?`, message: 'This cannot be undone.', confirmLabel: 'Delete test', tone: 'danger' })) remove.mutate();

<DropdownMenu align="end" trigger={<IconButton label={`Actions for ${name}`} tooltip="Actions" icon={Ellipsis} />}>
  <MenuItem icon={Copy} onSelect={duplicate}>Duplicate</MenuItem>
  <MenuItem to={`/admin/tests/${id}`}>Open</MenuItem>
  <MenuSeparator />
  <MenuItem icon={Trash2} tone="danger" disabled={hasAttempts} hint="Reset the attempt first" onSelect={remove}>Delete</MenuItem>
</DropdownMenu>

<Tooltip content="Time the page was hidden or unfocused"><Button>…</Button></Tooltip>
```

- Dialogs trap focus, make the page inert and restore focus. Esc closes; clicking outside does not unless
  `closeOnOverlayClick`. `dismissible={false}` for steps that must be answered. `data-autofocus` or
  `initialFocus` picks the focused element.
- Everything floating is rendered in `document.body` (or the open dialog). To go fullscreen, call
  `document.documentElement.requestFullscreen()`: with a smaller element, dialogs, toasts and menus would be
  invisible. In fullscreen the browser takes Esc for itself.
- `ConfirmDialog` is the controlled version, for a confirmation that stays open while its action runs.

**Tables**

```tsx
const columns = { name: (r: ResultRow) => r.candidate.name, score: (r: ResultRow) => r.attempt?.score };   // outside the component
const { sorted, sort, toggleSort } = useSort(rows, columns, { key: 'name', direction: 'asc' });

<Table label="Candidates" maxHeight="calc(100dvh - 20rem)">     // sticky header; without maxHeight it is as tall as its rows
  <TableHead><TableRow>
    <SortableTh sortKey="name" sort={sort} onSort={toggleSort}>Name</SortableTh>
    <SortableTh sortKey="score" sort={sort} onSort={toggleSort} numeric>Score</SortableTh>
    <Th tight><span className="sr-only">Actions</span></Th>
  </TableRow></TableHead>
  <TableBody>{sorted.map((row) => <CandidateRow key={row.candidate.id} row={row} />)}</TableBody>
</Table>
```

- Use `numeric` on both header and cells, `tight` for icon-button or checkbox columns, `framed={false}` inside a
  `Card padded={false}`. Empty values sort last in both directions.
- To make a row open something, put a link in its first cell; do not put `onClick` on the row.
- 2,000 rows × 13 columns with a menu in each row took about 0.5 s to mount or fully re-sort in a production
  build. So with long lists: wrap the row component in `memo` and pass it stable props, keep dialogs and
  selection state out of the rows, and use `useDeferredValue` for the search text.

**Markdown** (`components/Markdown`)

```tsx
<Markdown>{question.body}</Markdown>
<Markdown links={false}>{question.body}</Markdown>      // in the exam: following a link would count as leaving the test
```

Raw HTML appears as typed, single line breaks are kept (Excel cells), images are replaced by their description.
Candidate answers are not Markdown: render them as text (`whitespace-pre-wrap`).

**Formatting** (`lib/format`): `formatDateTime`, `formatDateTimeSeconds`, `formatDateTimeZone`, `formatDate`,
`formatTime`, `formatDuration(ms)`, `formatClock(ms)`, `formatMinutes(min)`, `formatScore`, `formatPercent(72.5)`,
`formatNumber`, `formatBytes`, `plural(3, 'question')`, `optionLetter`. All take null where it makes sense.

## Python in the browser and the code editor

Coding questions run the candidate's program in the browser with the same CPython-on-WebAssembly engine the
server grades with (`web/src/python/`, worker-based; the 13 MB runtime is fetched once and cached).

```tsx
const python = usePythonRunner(); // preloads on mount; pass { preload: false } to defer
python.run({ code, stdin, timeLimitMs }); // free run with custom input
python.runSamples(code, question.sampleCases, question.timeLimitMs); // pass / fail per sample, graded like the server
python.cancel(); // stop a run          python.reset(); // call when the question changes
<ProgramOutput output={python.output} follow={!!python.running} className="h-64" empty="Run your code to see its output." />
```

- `python.load` is `{ status: 'idle' | 'loading' | 'ready' | 'failed' }` (`loading` carries progress 0–1, `failed` a
  reason to show); `python.running` is `'program' | 'samples' | null`; `python.samples` holds one result per case
  (`status`, `stdout`, `stderr`, `timeMs`, `input`, `expectedOutput`). Wording and badge tones for every status are in
  `web/src/python/runStatus.ts` (`RUN_STATUS`, `CASE_STATUS`).
- System check: `await getPythonRunner().selfTest()` → `{ ok: true, ms, version }` or `{ ok: false, reason }`.
- `components/CodeEditor.tsx` (CodeMirror 6): props `value`, `onChange`, `readOnly`, `minHeight`, `maxHeight`, `fill`
  (take the parent's height), `ariaLabel` (required), `autoFocus`, `extensions`, `className`. Give it
  `key={question.id}`, otherwise undo brings back the previous question's code. Keep the `extensions` array stable
  (module constant or `useMemo`); extensions take precedence over the built-in keys.
- Never tell candidates to press Escape to leave the editor: in fullscreen it leaves fullscreen. Ctrl+M
  (Shift+Option+M on a Mac) makes Tab move the focus; the editor's hidden hint says so.
- Tests: `fakeRunner(program)` from `web/src/python/fakeRuntime.ts` gives a scripted runner — pass it as
  `usePythonRunner({ runner })` or mock `getPythonRunner`.
- `/admin/python` (Tools → Python check) is a page where an admin can try the engine.

## Design rules

A calm tool: hiring teams should trust it and a nervous student should find it clear.

- **Colours are tokens** from `styles/index.css`. Do not use Tailwind's palette (`slate-500`, `indigo-600`) or hex
  values.
  - Backgrounds `canvas` (page), `surface` (cards, inputs), `subtle` (code, hover). Lines `line`, `line-strong`,
    `line-control` (outlines of form controls). Text `ink`, `ink-secondary`, `ink-muted`.
  - `accent`, `accent-strong`, `accent-soft`, `accent-line`: primary action, selection, links, focus. Nothing else.
  - `success`, `warning`, `danger`, each with `-soft`, `-line`, `-ink`: status only (pass or clean; review or
    warning; fail, suspicious or destructive). Text uses `-ink`; the plain colour is for dots and bars and is too
    light for text. Never signal by colour alone.
- **Type**: Inter; `font-mono` for code, stdin and output. 14 px base in the console (inherited, no class needed),
  15 px on candidate pages, `text-[13px]` for hints, `text-xs` for table headers and badges, nothing smaller.
  `font-medium` for labels, `font-semibold` for headings. `tabular-nums` for numbers that change or line up.
- **Shape**: 8 px radius (`rounded-lg`), 1 px borders. Shadows only on things that float. No gradients,
  illustrations or emoji.
- **Space**: 24 px between blocks, 16 px between fields, 20 px inside cards. Text blocks at most ~70 characters wide.
- **Icons**: lucide-react, sparingly, next to text (`aria-hidden`) or in an `IconButton`.
- **Words**: sentence case. Buttons are verbs that name the object ("Delete test"). Errors say what happened and
  what to do next. No "Oops", no "successfully".
- **Accessibility**: everything works from the keyboard with a visible focus ring (the base styles draw one; do not
  remove it), every control has a name, text meets WCAG AA. Announce changes that happen away from the focus with a
  toast, an `Alert`, or `role="status"`.

## Tests

Next to the code as `*.test.tsx`. Test what a user sees and does; query by role and label.

```tsx
import { apiFailure, mockApi } from '../../../test/mockApi';
import { renderWithProviders } from '../../../test/render';

it('explains why a test cannot be published', async () => {
  const server = mockApi({
    'GET /api/admin/tests/:id': { test },                                    // fixed answer
    'POST /api/admin/tests/:id/status': apiFailure('not_publishable', 'Add at least one question'),
  });
  const { user } = renderWithProviders(<OverviewTab />, { path: '/admin/tests/:testId', at: '/admin/tests/3' });
  await user.click(await screen.findByRole('button', { name: 'Publish' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Add at least one question');
  expect(server.calls('POST /api/admin/tests/:id/status')[0]!.body).toEqual({ status: 'published' });
});
```

- `mockApi` handlers are type-checked against the route map. A handler can be a function
  `({ params, body, headers }) => response`, and `server.set(key, handler)` replaces one mid-test. Requests without a
  handler are printed and fail as `network_error`.
- `renderWithProviders(ui, { path, at, session })` gives one component router, queries, toasts, confirm dialogs and a
  signed-in owner (`TEST_SESSION`). `renderApp('/admin/team')` runs the real route table, including the session
  check. Both return `user`, `router` and `queryClient`; queries do not retry.
- jsdom has no layout and ignores `inert`, so check positions, scrolling and fullscreen in a real browser.
- With fake timers use `fireEvent` and `act(() => vi.advanceTimersByTime(…))`; `user` waits on real timers.
