# Campus Testing Platform

A self-hosted assessment tool for campus hiring: multiple-choice, written and Python coding tests that
students take in their own browser, with proctoring signals and an Excel report at the end.

- **Three question types** — multiple choice (one or several answers, negative marks), written answers
  marked by a person, and Python 3.12 coding problems graded against hidden test cases.
- **Bulk upload** — fill in an Excel template (or re-import an export). The preview shows every problem by
  sheet, row and column before anything is saved, and can fill in expected outputs by running your
  reference solution.
- **Share by link** — one open link for everybody (with an optional access code), or a personal link per
  invited student. Students need a laptop or desktop with Chrome or Edge; nothing to install.
- **Proctoring** — records leaving the tab or window (with the time away), leaving fullscreen, an extra
  screen, copy/paste attempts and blocked shortcuts; hides the test while a rule is broken; submits
  automatically at a violation limit and at the time limit.
- **Results** — a live results table, a report per candidate (scores per question, every answer, the event
  timeline, an integrity rating), marking of written answers, and one **Excel workbook** with summary,
  per-question scores, violations, responses and the question paper.

| | |
|---|---|
| [Admin guide](docs/admin-guide.md) | Running a drive from the first test to the Excel report |
| [Question upload format](docs/question-upload-format.md) | The Excel template, column by column |
| [Candidate guide](docs/candidate-guide.md) | What to send to students before the test |
| [Deployment](docs/deployment.md) | Docker, HTTPS, configuration, backups, capacity |
| [Product spec](docs/SPEC.md) | The detailed behaviour, for developers |

## Try it in two minutes

**Without installing anything:** on GitHub, open **Code → Codespaces → Create codespace** on this
repository. The codespace builds the app, loads the demo data and starts it; when the terminal prints the
address of the admin console, open it (or the forwarded port 3000 in the **Ports** tab) and sign in with
the development account below. The forwarded address is private to your GitHub account. To let other
people open the demo, change the admin password (account menu → **Account**), then make the port public:
**Ports** tab → right-click port 3000 → **Port Visibility** → **Public**. Anyone with the address can
then open it for as long as the codespace is running.

**On your own computer:** requires Node.js 22.

```bash
npm ci
```

```bash
npm run seed:demo
```

```bash
npm run dev
```

Open <http://localhost:5173/admin> and sign in with `admin@example.com` / `admin12345` (a development
account that exists only when `NODE_ENV` is not `production`). The demo seed creates a published test with
twelve candidates in different states, so every screen has something to show, and prints personal links
you can open in a second browser window to take the test yourself.

## Run it for a real drive

```bash
cp .env.example .env
```

Set `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `BASE_URL` in `.env`, then:

```bash
docker compose up -d --build
```

Put an HTTPS reverse proxy in front of port 3000. **HTTPS is not optional**: browsers only report an extra
screen to pages served over HTTPS. See [docs/deployment.md](docs/deployment.md).

## What the proctoring can and cannot do

It records what a browser can observe: the test page losing focus or being hidden, leaving fullscreen, a
second display, clipboard and shortcut use, a second tab with the same test, reloads and network drops.
It cannot see a phone, a second computer, another person in the room, a virtual machine or a remote-desktop
tool, and a determined student can defeat any browser-only control. Treat the report as evidence to review,
not as a verdict, and keep an invigilator in the room when the result matters.

## Development

```bash
npm run typecheck
```

```bash
npm test
```

```bash
npm run build && npm run test:e2e
```

`CLAUDE.md` has the code conventions; `docs/SPEC.md` is the product spec and `shared/` the contract between
server and browser. The Python runtime (`runtime/python/python.wasm`, CPython 3.12 compiled to WebAssembly)
runs candidates' code both in the browser and on the server — see `runtime/python/README.md` for where it
comes from and its limits.
