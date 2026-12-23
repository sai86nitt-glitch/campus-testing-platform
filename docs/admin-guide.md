# Admin guide

How to run a hiring drive with the Campus Testing Platform, from an empty console to the Excel report.

## 1. Sign in

Open `https://<your-address>/admin` and sign in with the account your installation was set up with (see
[deployment](deployment.md)). **Team** in the top bar is where an owner adds colleagues; **Python sandbox**
is a scratch pad for trying coding questions and shows what candidates' programs may and may not use.

## 2. Create the test

**Tests → New test** asks for a title and a duration. Everything else has a sensible default and lives in
the test's **Settings** tab:

| Section | What you decide |
|---|---|
| Basics | Title, description, instructions (Markdown, shown before the start), duration, pass mark |
| Access | *Open link* (anyone with the link registers themselves, optionally with an access code) or *Invite-only*; the first and the last moment a candidate may start |
| Registration form | Whether roll number, college, branch and phone are asked, and which are required |
| Question order | Shuffle questions and/or answer options per candidate |
| Proctoring | The rules below, and the violation limit |
| Duplicate or delete | Copy the test (questions and settings, no candidates) or delete it |

The duration is per candidate and starts when *they* press Start. The start window only limits when a
candidate may begin; someone who starts one minute before the window closes still gets the full duration.

## 3. Add the questions

In the **Questions** tab you can type questions one by one (**Add question**) or upload them all at once
(**Import from Excel**). Most drives use the upload:

1. Download the template from the import dialog and fill it in. Each question type has its own sheet; the
   [upload format](question-upload-format.md) describes every column.
2. Upload the file. You get a **preview**: the questions that were understood, and every problem with its
   sheet, row and column. Nothing is saved yet.
3. For coding questions with a *reference solution*, **Generate missing outputs** runs your solution on the
   test-case inputs and fills in the expected outputs you left empty; **Check every test case** runs it
   against the outputs you did provide.
4. **Import**. Rows with errors are skipped and listed again in the summary, so you can correct just those
   rows and upload them in a second file.

Three question types exist:

- **Multiple choice** — two to six options, one or several correct. A candidate scores the marks only for
  exactly the right selection; any other selection costs the *negative marks* (0 by default).
- **Subjective** — a written answer, marked by you afterwards (section 7). An optional word limit is shown
  to the candidate as a counter; nothing is cut off.
- **Coding** — a Python 3.12 problem that reads standard input and writes standard output. *Sample* test
  cases are shown to the candidate and used by their **Run sample tests** button; *hidden* ones are never
  sent to the browser. The score is the share of test-case weight that passes.

**Preview all** shows the paper the way a candidate will see it, and **Export questions** writes the same
workbook format back, so a paper can be edited in Excel or moved to another test.

> Once the first candidate has started, questions can still be corrected (text, answers, marks, test
> cases) but no longer added, removed or re-imported. After a correction, **Re-grade** in the Results tab
> recalculates the scores.

## 4. Decide how candidates get in

- **Open link** (default). The **Overview** tab shows one share link. Send it to the college; each student
  registers with name and email (plus the fields you asked for) and gets a personal page. Set an
  **access code** and announce it in the room if the link might travel further than intended.
- **Invite-only.** In the **Candidates** tab add students one by one (**Add candidate**) or all at once
  (**Bulk upload**: an Excel or CSV list with name, email and the optional fields). Every candidate gets a
  **personal link**. **Export links** downloads them as a spreadsheet for your own mail merge; the platform
  does not send email.

A personal link is that candidate's key to the test: whoever has it can take the test in their name.

- **An email address registers once.** A second registration with the same address is refused, so a
  student cannot get a classmate's link by typing their address. A student who has lost the link before
  starting (registered on a phone, cleared the browser) asks you: copy their personal link from the
  **Candidates** tab and send it to them. Candidates you add yourself always use their personal link, also
  on an open-link test.
- **An open link does not check who is typing.** Whoever registers an address first has it: the real
  owner is then refused and will tell you. Delete that candidate in the Candidates tab and let the student
  register again. For the same reason a student can register a made-up address first and read the paper
  before taking it under their own name. When that matters — a real selection round rather than a practice
  test — use **Invite-only** and send the personal links to addresses you trust.

## 5. Publish

A new test is a **draft**: candidates see "not available". The Overview tab lists anything that still
blocks publishing (no questions, a coding question without test cases, …). **Publish test** opens it;
**Close test** ends the drive: nobody can start any more, while candidates who are in the middle of the
test finish normally. A closed test can be re-opened.

## 6. During the test

The **Results** tab refreshes every ten seconds while candidates are working: who is in progress, how many
questions they have answered, time left, violations so far and when their browser was last heard from.

What candidates meet (see also the [candidate guide](candidate-guide.md)):

| Rule (Settings → Proctoring) | What happens |
|---|---|
| Record leaving the test | Switching to another tab, window or application is recorded as a violation, with the time away |
| Require fullscreen | The test runs in fullscreen; leaving it hides the questions and is a violation |
| Allow one screen only | A second monitor or projector stops the start and hides the test while it is connected (needs HTTPS and Chrome or Edge) |
| Block copy and paste | Copying out of the test, pasting into it, right-click, drag and drop, printing and common shortcuts are blocked and recorded |
| Computers only | Phones and tablets are refused |
| Violation limit | After this many violations the test is submitted automatically (0 = never) |

The time limit is enforced by the server: when a candidate's time is up, the answers saved so far are
submitted, whether or not their browser is still open. Answers are saved continuously, also when the
connection drops (they are kept in the browser and sent when it returns), and a candidate whose computer
crashes can re-open their personal link and continue with the time that is left.

From the **⋯** menu of a row you can help an individual candidate:

- **Extend time** — add minutes to a running attempt (for a power cut, say).
- **Submit now** — end a running attempt.
- **Reopen attempt** — let a submitted candidate continue, with extra minutes.
- **Reset attempt** — delete the attempt so the candidate can start again from scratch. This cannot be
  undone.

Every such action is recorded with your name and the time in the audit log (the `audit_log` table of the
database).

## 7. Mark the written answers

Multiple-choice and coding questions are graded automatically, a few seconds after submission. Written
answers wait for you: **Results → Grade written answers** walks through them question by question, with the
model answer next to each response, and saves a mark and an optional comment. Until every written answer of
a candidate has a mark, their total is shown as provisional ("needs marks").

## 8. Read the results

The results table sorts and filters by status, result, grading state and integrity rating. Click a name
for the **candidate report**:

- score per question, with the answer given, the correct answer and, for code, the outcome of every test
  case (output, error message, time);
- the **integrity card**: the number of violations, total time away and a rating — *Clean*, *Review* or
  *Suspicious* — with the reasons for it;
- the **event timeline**: every recorded event with its time, duration and the question that was on screen.

The rating is a sorting aid, not a verdict. A notification that steals focus or a flaky connection can
produce events, and the timeline usually tells the two apart: one six-second absence is not the same as
five absences of two minutes each during the coding question.

## 9. Download the Excel report

**Results → Download Excel report** produces one workbook:

| Sheet | Contents |
|---|---|
| Summary | One row per candidate: details, status, score, percentage, result, marks per question type, time taken, violations, time away, integrity rating |
| Question Scores | One row per candidate, one column per question |
| Violations | One row per recorded event: candidate, time, event, duration, severity, details |
| Responses | Every answer in full, with marks and grader comments |
| Questions | The question paper with answers and marks |
| About | When and by whom the report was made, and how to read it |

Text cells are limited by Excel to 32,767 characters; a longer answer is cut in the workbook (and marked as
cut) but complete in the console.

## What proctoring cannot tell you

The platform sees what the browser sees. It does not see a phone on the desk, a second computer, a friend
in the room, a virtual machine or remote-control software, and it takes no photos or screen recordings.
A display that mirrors the laptop screen (a projector in "duplicate" mode) looks like a single screen to the
browser and is not detected.

With **Allow one screen only** on, the test starts only in Chrome or Edge on a page served over HTTPS, because
no other browser tells a web page about a second screen; the system check says so before the start. If your
candidates must use Firefox or Safari, switch that rule off for the test.

For results that matter, combine the platform with an invigilator.
