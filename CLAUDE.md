# Campus Testing Platform — working conventions

A self-hosted HackerRank-style assessment tool (MCQ, subjective and Python coding tests with browser
proctoring and Excel reports). **Read `docs/SPEC.md` before changing behaviour** — it is the product
spec. `shared/` is the machine-readable contract (types, zod schemas, constants, route map); when the spec
and `shared/` disagree, `shared/` wins.

## Commands

```bash
npm run dev            # API on :3000 (tsx watch) + Vite on :5173 (proxies /api)
npm run typecheck      # tsc for server, web and e2e
npm test               # vitest (server + web projects)
npx vitest run server/modules/exam      # one folder
npx vitest run --project web            # web unit tests only
npm run build && npm start              # production build → dist/, served on :3000
npm run test:e2e       # Playwright (needs a build)
npm run format         # prettier
```

Dev sign-in (non-production, no ADMIN_* env): `admin@example.com` / `admin12345`.

## Layout

```
shared/            contract used by both sides: constants, types, schemas (zod), api (route map),
                   proctor (event taxonomy), scoring, integrity, format, python/runner-core.js
server/            Express 5 API — app.ts mounts every router; modules/* own the features (SPEC §10)
web/               React 19 SPA (admin console + candidate exam UI), Vite, Tailwind 4
runtime/python/    vendored python.wasm (CPython 3.12 WASI) used by server and browser
scripts/           build, admin CLI, demo seed
e2e/               Playwright tests
docs/              SPEC.md and user guides
```

## Rules that apply everywhere

- **No new dependencies.** Everything needed is in package.json. Do not run `npm install`.
- TypeScript strict, ESM. **Relative imports have no file extension** (`moduleResolution: bundler`).
  `verbatimModuleSyntax` is on: type-only imports must use `import type` / `import { type X }`.
- Import shared code from its file (`../../shared/types`), not from the `shared/index` barrel, on the server.
- Limits, enums and timing constants come from `shared/constants.ts` / `shared/proctor.ts` — never
  re-declare a number or a list of statuses locally.
- All timestamps are epoch milliseconds. Marks and scores are numbers rounded with `round2`.
- Prettier formatting (110 columns, single quotes, semicolons, trailing commas).
- Comments explain *why* (a constraint, a browser quirk, a rule from the spec), not what the code does.
- User-facing text is plain, specific English: say what happened and what to do next.
- If the contract in `shared/` is wrong or missing something, do not work around it silently: make the
  smallest additive change (new optional field, new route entry, new error code) and report it.

## Server conventions

- A module exports `create<Module>Router(ctx: AppContext)` (plus the functions other modules call) from
  its `index.ts`. Routers are mounted only in `server/app.ts`. Paths inside admin routers are relative to
  `/api/admin` (session + same-origin checks are already applied there); the exam router is relative to
  `/api`.
- **Every route in `shared/api.ts` is implemented exactly as declared**: validate the body with the zod
  schema from `shared/schemas.ts` via `parse(schema, req.body)`, ids with `idParam(req.params.id, 'Test')`,
  and type the response: `const response: RouteResponse<'GET /api/admin/tests/:id'> = …; res.json(response)`.
  `server/auth/router.ts` is the reference example. Creates answer `201`.
- Errors: `throw new HttpError(code, message, details?)` (or `notFound('Test')`, `badRequest`, `conflict`,
  `forbidden` from `server/lib/errors.ts`) with a code from `ERROR_CODES` in `shared/api.ts`. The error
  middleware formats the response. Express 5 forwards rejected promises, so no try/catch wrappers.
- **Time**: always `ctx.now()`, never `Date.now()` — tests drive a fake clock. No `setTimeout`-based logic
  in request handlers.
- **Database**: better-sqlite3 is synchronous. Use prepared statements with bound parameters only (never
  string-build SQL from input). Wrap multi-statement writes in `tx(ctx.db, () => { … })`
  (`server/db/index.ts`); nested `tx` calls become savepoints, so helpers may open their own. Row types
  are in `server/db/rows.ts`, row → DTO mappers and common lookups in `server/db/queries.ts`. The schema
  (`server/db/schema.ts`) is frozen: do not edit a migration; if a column or index is truly missing,
  append a new migration and report it.
- Never `await` inside a transaction. Python runs (`ctx.python.run`) are async and must happen outside.
- Admin actions that change data call `audit(ctx.db, ctx.now(), adminId, 'entity.action', 'entity', id, detail?)`.
- Links shown to admins are absolute: `publicOrigin(ctx, req)` + `/t/:shareToken` or `/c/:inviteToken`.
- Candidate-facing responses are built field by field from the `Exam*` / `Public*` / `CandidateHome`
  types. They must never contain correct options, hidden test cases, reference solutions, model answers,
  explanations, scores, or other candidates' data (SPEC §11).
- Logging: `ctx.logger` only (no `console.*` in modules).

### Server tests

- Vitest, next to the code (`server/modules/<module>/*.test.ts`). Build an isolated app per test with
  `createHarness()` from `server/testing.ts`: in-memory database, fake clock (`h.clock.advance(ms)`),
  a signed-in admin agent (`h.agent`), an anonymous client (`h.anon`) and a scriptable `FakePython`
  (`createHarness({ python: new FakePython(handler) })`). Use `realPython()` only where real Python
  behaviour is the point of the test. `h.startGrader()` runs the real grading loop
  (`await grader.whenIdle()` before asserting scores).
- Seed data with `seedTest`, `seedQuestion`, `seedSampleQuestions`, `seedCandidate`, `seedAttempt`,
  `seedAnswer`, `seedEvent` and `TEST_CLIENT_INFO` from `server/testing.ts` (direct inserts — they do not
  depend on any HTTP module).
- Test through HTTP (supertest) for routes; call functions directly for pure logic.
- Cover the failure paths: validation errors, wrong state (409), missing rows (404), missing or wrong
  credentials (401/403).
- A test must fail if the behaviour it names breaks. No snapshot dumps, no tests that only check `200`.

## Web conventions

See `web/README.md` (UI kit, API client, routing, styling).

## Files with a single owner

`shared/**`, `server/app.ts`, `server/index.ts`, `server/db/**`, `server/lib/**`, `server/auth/**`,
`server/sandbox/**`, `server/testing.ts`, `package.json`, the tsconfig files, `vite.config.ts` and
`vitest.config.ts` are owned by the lead. If your task needs a change there, keep it minimal and additive,
and list it in your final report so it can be reconciled with parallel work.
