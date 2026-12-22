# Deployment

The platform is one Node.js process that serves the API and the web app, and keeps everything in one
SQLite database file. One small server is enough for a campus drive.

## What you need

- A Linux server (or VM) with **2 CPU cores and 2 GB of memory** or more, reachable by your candidates.
- A **domain name with HTTPS**. Without HTTPS, browsers do not tell the page about a second screen, and the
  *Allow one screen only* rule refuses to start the test.
- Docker with the Compose plugin — or Node.js 22 if you prefer to run it directly.

## Start with Docker

```bash
cp .env.example .env
```

Edit `.env`: set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (your first sign-in; the password needs at least ten
characters) and `BASE_URL` (the public address, for example `https://tests.example.com`). Then:

```bash
docker compose up -d --build
```

The app listens on port 3000 and stores its data in the `ctp-data` volume. `GET /api/health` answers
`{"ok":true}` when it is up; the container has a health check built on it.

### HTTPS in front

Put a TLS-terminating reverse proxy in front of port 3000 and set `TRUST_PROXY=1` in `.env`, so that the
app sees the real client address and marks its session cookie as secure. With [Caddy](https://caddyserver.com),
which obtains the certificate by itself, the whole configuration is:

```
tests.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

With nginx, forward `Host`, `X-Forwarded-For` and `X-Forwarded-Proto`, and allow request bodies of 10 MB
(`client_max_body_size 10m;`) for question uploads.

## Start without Docker

```bash
npm ci
```

```bash
npm run build
```

```bash
NODE_ENV=production ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='a long passphrase' BASE_URL=https://tests.example.com npm start
```

Run it under a process manager (systemd, pm2) so that it restarts after a reboot. `SIGTERM` shuts it down
cleanly: it finishes the answers being graded and closes the database.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DATA_DIR` | `./data` (`/data` in the image) | Where the database file lives |
| `BASE_URL` | taken from the request | Public address used in share links and personal links. Set it whenever a proxy is in front |
| `APP_NAME` | Campus Testing Platform | Name shown to admins and candidates |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | – | The first admin, created only while no admin exists |
| `TRUST_PROXY` | off | `1` behind one reverse proxy |
| `COOKIE_SECURE` | automatic | Force the Secure flag of the session cookie (`true` / `false`) |
| `GRADER_CONCURRENCY` | CPU cores − 1, at most 4 | Python grading workers. Each may use up to 256 MB while it runs a program |
| `DEFAULT_TIMEZONE` | `Asia/Kolkata` | Time zone of timestamps in the Excel report when the browser does not send one |

## Admin accounts

The first admin comes from `ADMIN_EMAIL` / `ADMIN_PASSWORD`. Further admins are added on the **Team** page.
If nobody can sign in any more, reset a password on the server:

```bash
docker compose exec app node dist/server/create-admin.js --email you@example.com --reset
```

It prints a new password once. Without Docker: `npm run create-admin -- --email you@example.com --reset`.

Ten wrong passwords for one account within 15 minutes lock that account's sign-in for the rest of the 15
minutes. Sessions last seven days and are extended while they are used.

## Backups

Everything — tests, questions, candidates, answers, events, scores — is in `campus-testing.db` in the data
directory. While the server runs, recent changes sit in the companion file `campus-testing.db-wal`, so
**copying only the `.db` file of a running server gives an incomplete backup**. Take a consistent copy with:

```bash
docker compose exec app node -e "require('better-sqlite3')('/data/campus-testing.db',{readonly:true}).backup('/data/backup.db').then(()=>console.log('backup written'))"
```

```bash
docker compose cp app:/data/backup.db ./campus-testing-backup.db
```

This is safe during a test. Do it after every drive at the least, and keep the copy somewhere else. To
restore, stop the app, put the copy in the data directory as `campus-testing.db`, delete any
`campus-testing.db-wal` and `campus-testing.db-shm` files next to it, and start the app.

Stopping the app (`docker compose stop`) also leaves a complete `.db` file behind, which can then be copied
as it is.

The database holds personal data of candidates (names, email addresses, answers, proctoring events). Delete
tests you no longer need — deleting a test deletes its candidates and their attempts — and treat backups
with the same care.

## Capacity

Measured with `scripts/load-test.ts` on a 4-core, 16 GB virtual machine, everything on one host: **300
candidates** taking a two-minute test at the same time (registering, starting, saving answers and proctoring
events every 15 seconds, all submitting within a few seconds of each other).

| | |
|---|---|
| Failed requests | 0 |
| Saving answers (`sync`), 95th percentile / slowest | 4.5 ms / 14 ms |
| Submitting, 95th percentile | 19 ms |
| All 300 coding answers graded | 125 s after the last submit, with 3 grading workers |

The API is far from its limit at that size; what grows with the number of candidates is the wait for coding
scores right after a mass submit, because every hidden test case is a real Python run. That wait shrinks
with more cores (`GRADER_CONCURRENCY`). Running the candidates' own **Run** button costs the server nothing:
it executes in their browser.

Two things to plan for with a large college:

- **Download size.** The first visit downloads about 7 MB (the Python runtime, compressed). The personal
  page fetches it while the candidate reads the rules, so let candidates open their link a few minutes
  before the start.
- **Shared address.** A whole lab usually reaches you from one public IP address. The limits on
  registration and start requests are set for that (1,000 registrations and 1,000 starts per address in 15
  minutes). For a bigger single site, split the drive into batches.

Try your own numbers before a big drive:

```bash
npm run load-test -- --base https://tests.example.com --email you@example.com --password '…' --candidates 300 --minutes 2
```

Run it from a checkout of this repository (after `npm ci`), from a machine other than the server if you can.
It creates its own test and removes it afterwards.

## Before every drive

1. Open the share link or a personal link on a laptop **over the public HTTPS address** and take the test
   once from start to submit, including one coding question.
2. Check that the system check shows *Single screen* as passed in Chrome — that confirms HTTPS is working
   end to end.
3. Take a backup.
4. Tell candidates what to expect: send them the [candidate guide](candidate-guide.md).

## Updating

```bash
git pull
```

```bash
docker compose up -d --build
```

Database changes are applied automatically at start. Take a backup first, and do not update in the middle
of a drive: candidates' pages keep working through a short restart (answers are kept in the browser and sent
when the server is back), but the restart still costs them attention.
