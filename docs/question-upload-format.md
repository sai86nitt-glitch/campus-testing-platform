# Question upload format

Questions are uploaded as one Excel workbook (`.xlsx`, up to 10 MB, up to 500 questions per test). Get the
template from **Questions → Import from Excel → Download template**: it has an *Instructions* sheet, a note
on every column header and example rows that the import ignores.

- There is one sheet per question type: **MCQ**, **Subjective**, **Coding** and **Coding Test Cases**.
  Leave out the sheets you do not need.
- Columns marked `*` are required. Headers are matched without regard to capitals, spaces or the asterisk,
  and common alternatives are understood (*Answer* for *Correct Answer*, *Points* for *Marks*, …).
- Question text, options and problem statements are Markdown: `**bold**`, `` `code` `` and code blocks
  between lines of three backticks. Press **Alt+Enter** in Excel for a new line inside a cell.
- Rows whose question starts with `[EXAMPLE]` (or whose coding Ref starts with `EXAMPLE`) are skipped, so
  you may leave the template's examples in place.
- A plain **CSV** file works for multiple-choice questions only, with the columns of the MCQ sheet.

## MCQ sheet

| Column | | What to type |
|---|---|---|
| Question | required | The question |
| Option A, Option B | required | The first two options |
| Option C … Option F | optional | Further options, filled from left to right without a gap |
| Correct Answer | required | The letter of the correct option, e.g. `B`. Several correct options: `A,C` |
| Marks | optional, default 1 | Marks for a correct answer (more than 0, up to 2 decimals) |
| Negative Marks | optional, default 0 | Marks deducted for a wrong answer, as a positive number such as `0.25` |
| Section | optional | A label that groups questions, e.g. `Aptitude` |
| Difficulty | optional | Easy, Medium or Hard |
| Explanation | optional | Notes on the answer; only admins see them |

A question with several correct options is shown with tick boxes, and only the exact set scores. Skipping
a question never costs marks.

| Question | Option A | Option B | Option C | Option D | Correct Answer | Marks | Negative Marks | Section |
|---|---|---|---|---|---|---|---|---|
| Which keyword defines a function in Python? | func | def | lambda | function | B | 1 | 0.25 | Python Basics |
| Which of these are mutable? | list | tuple | dict | str | A,C | 2 | 0 | Python Basics |

## Subjective sheet

| Column | | What to type |
|---|---|---|
| Question | required | The question candidates answer in free text |
| Marks | required | The most marks an evaluator can award |
| Word Limit | optional | A whole number such as `200` (at most 5,000). Shown as a counter; nothing is cut off |
| Model Answer | optional | A model answer or marking guide, shown to evaluators next to each response |
| Section, Difficulty | optional | As for MCQ |

## Coding sheet

One row per problem. Programs are **Python 3.12**; they read from standard input (`input()`) and print to
standard output.

| Column | | What to type |
|---|---|---|
| Ref | required | A short id of your choice, e.g. `C1`. It links the problem to its test cases and must be unique |
| Title | required | A short name, e.g. `Sum of two numbers` |
| Problem Statement | required | What to read, what to print, the constraints and an example |
| Marks | required | Marks for passing every test case |
| Starter Code | optional | Code that is in the editor when the candidate opens the question |
| Reference Solution | optional | A correct program. Candidates never see it. It lets the import check your test cases and fill in expected outputs you left empty |
| Time Limit (sec) | optional, default 10 | Seconds allowed per test case, from 1 to 60 |
| Section, Difficulty | optional | As for MCQ |

## Coding Test Cases sheet

One row per test case, up to 30 per problem.

| Column | | What to type |
|---|---|---|
| Ref | required | The Ref of the problem in the Coding sheet |
| Input | optional | Exactly what the program reads. Alt+Enter for each new line |
| Expected Output | see below | Exactly what a correct program prints |
| Visibility | optional, default Hidden | `Sample`: shown to the candidate and used by their Run button. `Hidden`: used for scoring only |
| Weight | optional, default 1 | The share of the marks this case is worth, relative to the others |

- **Expected Output** may be left empty only when the problem has a Reference Solution: the preview then
  offers **Generate missing outputs**. If a correct program prints nothing, type `[no output]`.
- Outputs are compared line by line. Spaces at the end of a line and blank lines at the end of the output
  do not matter; everything else does, including capitals and spaces inside a line.
- The score of a coding answer is `Marks × (weight of the passed cases ÷ weight of all cases)`. Give every
  problem at least one *Sample* case, so candidates can check that they read the input correctly, and
  several *Hidden* cases for edge conditions.

| Ref | Input | Expected Output | Visibility | Weight |
|---|---|---|---|---|
| C1 | `2 3` | `5` | Sample | 1 |
| C1 | `-7 10` | `3` | Hidden | 2 |
| C1 | `1000000000 1000000000` | | Hidden | 2 |

## Columns for round trips

**Export questions** writes the same workbook, plus a few columns the blank template does not show because
most papers do not need them. The import understands them on every sheet:

| Column | Meaning |
|---|---|
| Title | A short name for an MCQ or subjective question |
| Order | Position of the question in the test. Without it, questions are read sheet by sheet (MCQ, then Subjective, then Coding); with it, a paper that mixes types keeps its order |
| Multi Select (MCQ) | `Yes` lets candidates tick several options although only one is correct |

## What the preview checks

Nothing is saved until you press **Import**. The preview lists every problem with its sheet, row and
column, for example a missing correct answer, a letter that points at an empty option, marks that are not a
number, a test case whose Ref matches no problem, or a problem without test cases. Rows with errors are
skipped; everything else can be imported, and the summary names the skipped rows again so that you can
correct and upload just those.

## What a candidate's program may use

Code runs in a sandbox — a WebAssembly build of CPython 3.12 with the standard library — both in the
candidate's browser (the Run button) and on the server (grading):

- no network, no other programs, no threads, no files apart from the ones the program writes itself, and
  no third-party packages (`numpy`, `pandas` and the like are not available);
- 256 MB of memory, 1 MB of output, 8 MB of files written (in a folder of its own that is gone when the
  run ends) and the question's time limit per test case. Programs take 5 to 10 times as long as in a
  normally installed Python, and candidates' laptops differ, so set time limits with a margin: the default
  of 10 seconds suits almost every campus-level problem;
- recursion: plain recursive functions work up to Python's own limit (1,000 calls unless the program raises
  it with `sys.setrecursionlimit`). Recursion that passes through `functools.lru_cache` / `functools.cache`
  stops with a `RecursionError` after about 150 nested calls, whatever the limit is — if a problem invites
  memoised recursion with deep inputs, say so in the statement or keep the inputs small.

**Python sandbox** in the top bar of the admin console runs code in exactly this environment, so you can
try a reference solution before a drive.
