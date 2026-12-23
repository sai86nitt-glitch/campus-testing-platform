import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useBlocker } from 'react-router';
import type { ExamQuestion } from '../../../../shared/types';
import { Markdown } from '../../components/Markdown';
import { ConfirmDialog, EmptyState } from '../../components/ui';
import { getPythonRunner, type BrowserPythonRunner } from '../../python/runner';
import { ProctorCover, SubmittingCover } from './chrome/Cover';
import { InstructionsDialog, LeaveBlockedDialog, SubmitDialog, ViolationDialog } from './chrome/Dialogs';
import { ConnectionBanner, NoticeToast, useAnnouncement, useConnectionPhase } from './chrome/Feedback';
import { FooterNav } from './chrome/FooterNav';
import { Palette } from './chrome/Palette';
import { TopBar } from './chrome/TopBar';
import type { AnswerState, ExamSession, ExamSnapshot } from './engine';
import { firstFlaggedId, firstUnansweredId, hasOwnCode, shortcutOf, summarise } from './logic';
import { createCodingMemory, type CodingMemory } from './questions/codingMemory';
import { CodingQuestionSlot, loadCodingQuestion } from './questions/CodingQuestionSlot';
import { McqQuestion } from './questions/McqQuestion';
import { QUESTION_HEADING_ID, QuestionHeader } from './questions/QuestionHeader';
import { SubjectiveQuestion } from './questions/SubjectiveQuestion';
import { FailedScreen, SubmittedScreen, SupersededScreen } from './screens/StatusScreens';

export interface ExamScreenProps {
  session: ExamSession;
  /** The candidate's home page, where Resume lives. */
  homePath: string;
  /** For tests: the Python runner of coding questions. */
  pythonRunner?: BrowserPythonRunner;
}

/** Everything the candidate sees once the attempt is loaded. Renders the engine's state; changes nothing itself. */
export function ExamScreen({ session, homePath, pythonRunner }: ExamScreenProps) {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);

  switch (snapshot.status) {
    case 'submitted':
      return <SubmittedScreen session={session} snapshot={snapshot} homePath={homePath} />;
    case 'superseded':
      return <SupersededScreen session={session} snapshot={snapshot} homePath={homePath} />;
    case 'failed':
      return <FailedScreen session={session} snapshot={snapshot} homePath={homePath} />;
    default:
      // 'submitting' is a cover over the workspace, not a screen of its own: the engine can return to
      // 'active' when the organisers extended the time in the last seconds.
      return <Workspace session={session} snapshot={snapshot} pythonRunner={pythonRunner} />;
  }
}

type OpenDialog = 'submit' | 'instructions' | 'clear' | null;

const WIDE_WINDOW = '(min-width: 1100px)';

function useMediaQuery(query: string): boolean {
  const list = useMemo(
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(query) : null),
    [query],
  );
  return useSyncExternalStore(
    useCallback(
      (onChange: () => void) => {
        list?.addEventListener('change', onChange);
        return () => list?.removeEventListener('change', onChange);
      },
      [list],
    ),
    () => list?.matches ?? true,
  );
}

function Workspace({
  session,
  snapshot,
  pythonRunner,
}: {
  session: ExamSession;
  snapshot: ExamSnapshot;
  pythonRunner: BrowserPythonRunner | undefined;
}) {
  const { exam } = session;
  const { questions } = exam;
  const question = questions[snapshot.currentIndex];
  const answer = question ? snapshot.answers[question.id] : undefined;
  const submitting = snapshot.status === 'submitting';
  const covered = submitting || snapshot.overlay !== null;
  const hasCoding = useMemo(() => questions.some((q) => q.type === 'coding'), [questions]);
  const [codingMemory] = useState(createCodingMemory);

  // ── dialogs ──
  const [dialog, setDialog] = useState<OpenDialog>(null);
  // A cover hides the test and with it every question about the test. They do not come back by themselves.
  useEffect(() => {
    if (covered) setDialog(null);
  }, [covered]);
  const openDialog = covered ? null : dialog;

  // ── question list ──
  const wide = useMediaQuery(WIDE_WINDOW);
  const [paletteChoice, setPaletteChoice] = useState<{ wide: boolean; open: boolean } | null>(null);
  // The candidate's choice holds while the window stays on the same side of the breakpoint.
  const paletteOpen = paletteChoice?.wide === wide ? paletteChoice.open : wide;
  const setPaletteOpen = (open: boolean) => setPaletteChoice({ wide, open });

  const goTo = useCallback(
    (questionId: number) => {
      session.goTo(questionId);
      // The floating list covers the question it has just opened.
      setPaletteChoice((choice) => (choice && !choice.wide ? { ...choice, open: false } : choice));
    },
    [session],
  );

  // ── focus ──
  const content = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const focusQuestion = () => document.getElementById(QUESTION_HEADING_ID)?.focus({ preventScroll: true });

  // Another question on screen: start at its top, for the keyboard as well as for a screen reader.
  const shownQuestionId = useRef(snapshot.currentQuestionId);
  useEffect(() => {
    if (shownQuestionId.current === snapshot.currentQuestionId) return;
    shownQuestionId.current = snapshot.currentQuestionId;
    if (!covered) focusQuestion();
  }, [snapshot.currentQuestionId, covered]);

  // The cover is gone: back to where the candidate was.
  const wasCovered = useRef(covered);
  useEffect(() => {
    if (wasCovered.current && !covered) {
      const target = lastFocus.current;
      if (target?.isConnected && content.current?.contains(target)) target.focus({ preventScroll: true });
      else focusQuestion();
    }
    wasCovered.current = covered;
  }, [covered]);

  // ── downloads the candidate should not have to wait for later ──
  useEffect(() => {
    if (!hasCoding) return;
    // A failure is shown, with "Try again", where the editor and the console would be.
    loadCodingQuestion().catch(() => undefined);
    void (pythonRunner ?? getPythonRunner()).preload();
  }, [hasCoding, pythonRunner]);

  // ── keyboard: Alt+N / Alt+P, never while typing and never under a dialog or cover ──
  const shortcutsOn = !covered && openDialog === null && snapshot.warning === null;
  useEffect(() => {
    if (!shortcutsOn) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      const shortcut = shortcutOf(event);
      if (!shortcut) return;
      event.preventDefault();
      if (shortcut === 'next') session.next();
      else session.previous();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [shortcutsOn, session]);

  // ── leaving through the app's own navigation (the Back button) ──
  const blocker = useBlocker(true);

  // ── announcements ──
  const phase = useConnectionPhase(snapshot.connection);
  const announcement = useAnnouncement(snapshot, phase);

  const summary = useMemo(() => summarise(questions, snapshot.answers), [questions, snapshot.answers]);
  const unansweredId = firstUnansweredId(questions, snapshot.answers);
  const flaggedId = firstFlaggedId(questions, snapshot.answers);

  const requestClear = () => {
    if (!question) return;
    // A choice is one click to make again; written text and code are not.
    if (question.type === 'mcq') session.clearResponse(question.id);
    else setDialog('clear');
  };
  const canClear =
    question?.type === 'coding' ? hasOwnCode(answer, question.starterCode) : answer?.response != null;

  return (
    <div className="flex h-dvh min-w-0 flex-col overflow-hidden bg-canvas text-[15px]">
      <TopBar
        session={session}
        snapshot={snapshot}
        covered={covered}
        paletteOpen={paletteOpen && !covered}
        onTogglePalette={() => setPaletteOpen(!paletteOpen)}
        onShowInstructions={exam.test.instructions.trim() ? () => setDialog('instructions') : null}
        onSubmit={() => setDialog('submit')}
      />

      <div className="relative flex min-h-0 flex-1">
        <div
          ref={content}
          inert={covered}
          className={covered ? 'invisible flex min-h-0 min-w-0 flex-1' : 'flex min-h-0 min-w-0 flex-1'}
          onFocusCapture={(event) => {
            lastFocus.current = event.target instanceof HTMLElement ? event.target : null;
          }}
        >
          {paletteOpen && (
            <Palette
              questions={questions}
              answers={snapshot.answers}
              currentId={snapshot.currentQuestionId}
              floating={!wide}
              onSelect={goTo}
              onClose={() => setPaletteOpen(false)}
            />
          )}
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            {question ? (
              <QuestionArea
                key={question.id}
                question={question}
                number={snapshot.currentIndex + 1}
                total={questions.length}
                answer={answer}
                editable={snapshot.editable}
                session={session}
                codingMemory={codingMemory}
                pythonRunner={pythonRunner}
                onRequestReset={() => setDialog('clear')}
              />
            ) : (
              <div className="flex flex-1 items-center justify-center">
                <EmptyState
                  title="This test has no questions"
                  description="There is nothing to answer. Tell the organisers, then submit the test."
                />
              </div>
            )}
            {question && (
              <FooterNav
                editable={snapshot.editable}
                flagged={answer?.flagged ?? false}
                canClear={canClear}
                isFirst={snapshot.currentIndex <= 0}
                isLast={snapshot.currentIndex >= questions.length - 1}
                onToggleFlag={() => session.toggleFlagged(question.id)}
                onClear={requestClear}
                onPrevious={session.previous}
                onNext={session.next}
              />
            )}
          </main>
          <ConnectionBanner
            phase={phase}
            message={snapshot.connectionMessage}
            unsavedCount={snapshot.save.unsavedCount}
            onRetry={session.syncNow}
          />
        </div>

        {submitting ? (
          <SubmittingCover snapshot={snapshot} onRetry={session.syncNow} />
        ) : (
          snapshot.overlay && (
            // A different block is a different cover: its "the browser refused" note must not carry over.
            <ProctorCover key={snapshot.overlay.title} overlay={snapshot.overlay} session={session} />
          )
        )}
      </div>

      <NoticeToast notice={covered ? null : snapshot.notice} onDismiss={session.dismissNotice} />
      <p role="status" className="sr-only">
        {announcement}
      </p>

      {openDialog === 'submit' && (
        <SubmitDialog
          session={session}
          summary={summary}
          connection={snapshot.connection}
          localBackup={snapshot.localBackup}
          onGoToUnanswered={
            unansweredId === null
              ? null
              : () => {
                  setDialog(null);
                  goTo(unansweredId);
                }
          }
          onGoToFlagged={
            flaggedId === null
              ? null
              : () => {
                  setDialog(null);
                  goTo(flaggedId);
                }
          }
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            session.submit();
          }}
        />
      )}
      {openDialog === 'instructions' && (
        <InstructionsDialog instructions={exam.test.instructions} onClose={() => setDialog(null)} />
      )}
      {question && (
        <ConfirmDialog
          open={openDialog === 'clear'}
          tone="danger"
          {...clearWording(question, snapshot.currentIndex + 1)}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            session.clearResponse(question.id);
          }}
        />
      )}
      {snapshot.warning && !covered && (
        <ViolationDialog
          key={snapshot.warning.id}
          warning={snapshot.warning}
          onDismiss={session.dismissWarning}
        />
      )}
      {blocker.state === 'blocked' && <LeaveBlockedDialog onStay={() => blocker.reset()} />}
    </div>
  );
}

function clearWording(question: ExamQuestion, number: number) {
  return question.type === 'coding'
    ? {
        title: 'Reset to starter code?',
        message: `The code you wrote for question ${number} is replaced by the starter code. Copy anything you want to keep first.`,
        confirmLabel: 'Reset code',
        cancelLabel: 'Keep my code',
      }
    : {
        title: `Clear your answer to question ${number}?`,
        message: 'The text you wrote for this question is deleted.',
        confirmLabel: 'Clear answer',
        cancelLabel: 'Keep my answer',
      };
}

interface QuestionAreaProps {
  question: ExamQuestion;
  number: number;
  total: number;
  answer: AnswerState | undefined;
  editable: boolean;
  session: ExamSession;
  codingMemory: CodingMemory;
  pythonRunner: BrowserPythonRunner | undefined;
  onRequestReset: () => void;
}

/** Mounted once per question (keyed by its id), so scroll position and local state never leak between questions. */
function QuestionArea({
  question,
  number,
  total,
  answer,
  editable,
  session,
  codingMemory,
  pythonRunner,
  onRequestReset,
}: QuestionAreaProps) {
  if (question.type === 'coding') {
    return (
      <CodingQuestionSlot
        question={question}
        number={number}
        total={total}
        answer={answer}
        editable={editable}
        session={session}
        memory={codingMemory}
        onRequestReset={onRequestReset}
        runner={pythonRunner}
      />
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl px-8 py-7">
        <QuestionHeader
          question={question}
          number={number}
          total={total}
          flagged={answer?.flagged ?? false}
        />
        <div className="mt-5">
          <Markdown links={false}>{question.body}</Markdown>
        </div>
        <div className="mt-7">
          {question.type === 'mcq' ? (
            <McqQuestion question={question} answer={answer} editable={editable} session={session} />
          ) : (
            <SubjectiveQuestion question={question} answer={answer} editable={editable} session={session} />
          )}
        </div>
      </div>
    </div>
  );
}
