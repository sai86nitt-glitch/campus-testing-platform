import { useCallback, useRef, useState } from 'react';
import {
  Download,
  Ellipsis,
  FileSpreadsheet,
  FileText,
  ListChecks,
  Plus,
  RefreshCw,
  SquareCode,
} from 'lucide-react';
import type { QuestionType } from '../../../../../../shared/constants';
import type { Question, QuestionInput, TestDetail } from '../../../../../../shared/types';
import {
  Alert,
  Button,
  DropdownMenu,
  EmptyState,
  IconButton,
  MenuItem,
  StatGrid,
  StatTile,
  Tooltip,
  useConfirm,
  useToast,
} from '../../../../components/ui';
import { downloadUrls } from '../../../../lib/api';
import { formatDateTime, plural } from '../../../../lib/format';
import { useCurrentAdmin } from '../../../../lib/session';
import { useConfirmDelete, useDeleteQuestion, useRefreshTest, useReorder, useSetQuestions } from './data';
import { clearDraft, loadDraft, type QuestionDraft } from './draft';
import { ImportDialog } from './ImportDialog';
import { changesScores, marksText, questionLabel, sectionNames, totalsByType, TYPE_LABELS } from './model';
import { placeInSection } from './order';
import { QuestionEditor } from './QuestionEditor';
import { QuestionList } from './QuestionList';
import { RegradePanel, useRegrade } from './RegradePanel';

const BLOCKED_NOTE_ID = 'questions-locked-note';

type Editing = { question: Question | null; type: QuestionType; draft: QuestionDraft | null };

export function QuestionsPanel({ test, questions }: { test: TestDetail; questions: Question[] }) {
  const testId = test.id;
  const { admin } = useCurrentAdmin();
  const confirm = useConfirm();
  const confirmDelete = useConfirmDelete();
  const toast = useToast();
  const refresh = useRefreshTest();
  const setQuestions = useSetQuestions(testId);
  const reorder = useReorder(testId);
  const remove = useDeleteQuestion(testId);
  const regrade = useRegrade(testId);

  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const [editing, setEditing] = useState<Editing | null>(null);
  const [importing, setImporting] = useState(false);
  const [draft, setDraft] = useState(() => loadDraft(admin.id, testId));

  const { hasAttempts, submittedCount } = test;
  const published = test.status === 'published';
  const totals = totalsByType(questions);
  const blockedBy = hasAttempts ? BLOCKED_NOTE_ID : undefined;

  const toggle = useCallback(
    (id: number) =>
      setExpanded((old) => {
        const next = new Set(old);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    [],
  );

  const edit = useCallback(
    (question: Question) => setEditing({ question, type: question.type, draft: null }),
    [],
  );
  const add = (type: QuestionType) => setEditing({ question: null, type, draft: null });

  // The row's handler must not change with every edit, or the whole list would render again.
  const askDelete = useRef<(question: Question, index: number) => void>(() => undefined);
  askDelete.current = (question, index) => {
    const label = questionLabel(question);
    void confirmDelete(question, index + 1, label, published && questions.length === 1).then((ok) => {
      if (ok) remove.mutate({ id: question.id, label });
    });
  };
  const onDelete = useCallback((question: Question, index: number) => askDelete.current(question, index), []);

  const saved = (question: Question, input: QuestionInput, addAnother: boolean) => {
    const before = editing?.question;
    if (before) {
      setQuestions((all) => all.map((q) => (q.id === question.id ? question : q)));
      toast.success('Question saved');
      if (submittedCount > 0 && changesScores(before, input)) regrade.markEdited(question.id);
      refresh();
      return;
    }
    const next = [...questions.filter((q) => q.id !== question.id), question];
    setQuestions(() => next);
    const order = placeInSection(next, question.id);
    if (!addAnother) {
      toast.success('Question added', {
        description: order ? `It was placed at the end of the section “${question.section}”.` : undefined,
      });
    }
    // The server adds at the end of the test; candidates and this list see questions section by section.
    if (order) reorder.saveOrder(order);
    else refresh();
  };

  const continueDraft = (stored: QuestionDraft) => {
    const question = questions.find((q) => q.id === stored.questionId) ?? null;
    setEditing({ question, type: stored.form.type, draft: stored });
    setDraft(null);
  };

  const askRegrade = async () => {
    const ok = await confirm({
      title: `Re-grade ${plural(submittedCount, 'submitted attempt')}?`,
      message:
        'Multiple choice and coding answers are scored again with the questions as they are now. Marks given by hand stay as they are. Code has to run again, so results can take a few minutes.',
      confirmLabel: 'Re-grade answers',
    });
    if (ok) regrade.start.mutate();
  };

  const addItems = (
    <>
      <MenuItem icon={ListChecks} hint="Scored automatically" onSelect={() => add('mcq')}>
        {TYPE_LABELS.mcq}
      </MenuItem>
      <MenuItem icon={FileText} hint="A written answer, marked by hand" onSelect={() => add('subjective')}>
        {TYPE_LABELS.subjective}
      </MenuItem>
      <MenuItem
        icon={SquareCode}
        hint="A Python program, scored with test cases"
        onSelect={() => add('coding')}
      >
        {TYPE_LABELS.coding}
      </MenuItem>
    </>
  );
  const allOpen = questions.length > 0 && questions.every((q) => expanded.has(q.id));

  return (
    <>
      {draft && !editing && (
        <Alert
          tone="warning"
          className="mb-6"
          title="A question was not saved"
          action={
            <span className="flex gap-2">
              <Button size="sm" onClick={() => continueDraft(draft)}>
                Continue editing
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  clearDraft(admin.id, testId);
                  setDraft(null);
                }}
              >
                Discard
              </Button>
            </span>
          }
        >
          {describeDraft(draft, questions)} was still open on {formatDateTime(draft.savedAt)}.
        </Alert>
      )}
      {hasAttempts && (
        <Alert className="mb-6" title="Questions can no longer be added, removed or imported">
          <span id={BLOCKED_NOTE_ID}>
            {test.startedCount === 1 ? '1 candidate has' : `${plural(test.startedCount, 'candidate')} have`}{' '}
            started this test, so question types and the number of options are fixed too. You can still
            correct text, answers, marks and test cases, and change the order for candidates who start later.
            For bigger changes, duplicate the test.
          </span>
        </Alert>
      )}
      <RegradePanel
        regrade={regrade}
        submittedCount={submittedCount}
        editedNumbers={questions.flatMap((q, i) => (regrade.edited.includes(q.id) ? [i + 1] : []))}
        resultsPath={`/admin/tests/${testId}/results`}
      />

      {questions.length === 0 ? (
        <div className="rounded-lg border border-line bg-surface">
          <EmptyState
            icon={ListChecks}
            title="No questions yet"
            description="Write them here one by one, or fill in the Excel template and import many at once."
            action={
              <>
                <DropdownMenu
                  trigger={
                    <Button variant="primary" icon={Plus} disabled={hasAttempts}>
                      Add question
                    </Button>
                  }
                >
                  {addItems}
                </DropdownMenu>
                <Button icon={FileSpreadsheet} disabled={hasAttempts} onClick={() => setImporting(true)}>
                  Import from Excel
                </Button>
              </>
            }
          />
        </div>
      ) : (
        <>
          <StatGrid className="mb-6">
            <StatTile label="Questions" value={totals.all.count} detail={marksText(totals.all.marks)} />
            {(['mcq', 'subjective', 'coding'] as const).map((type) => (
              <StatTile
                key={type}
                label={TYPE_LABELS[type]}
                value={totals[type].count}
                detail={marksText(totals[type].marks)}
              />
            ))}
          </StatGrid>

          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setExpanded(allOpen ? new Set() : new Set(questions.map((q) => q.id)))}
            >
              {allOpen ? 'Close all previews' : 'Preview all'}
            </Button>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <Tooltip content="Contains the correct answers and hidden test cases. Do not share it with candidates.">
                <Button icon={Download} href={downloadUrls.questionsExport(testId)} download>
                  Export questions
                </Button>
              </Tooltip>
              <Button
                icon={FileSpreadsheet}
                disabled={hasAttempts}
                aria-describedby={blockedBy}
                onClick={() => setImporting(true)}
              >
                Import from Excel
              </Button>
              <DropdownMenu
                align="end"
                trigger={
                  <Button variant="primary" icon={Plus} disabled={hasAttempts} aria-describedby={blockedBy}>
                    Add question
                  </Button>
                }
              >
                {addItems}
              </DropdownMenu>
              {submittedCount > 0 && (
                <DropdownMenu
                  align="end"
                  trigger={<IconButton icon={Ellipsis} label="More actions for questions" tooltip="More" />}
                >
                  <MenuItem
                    icon={RefreshCw}
                    hint="Score submitted answers again with the current questions"
                    disabled={regrade.busy}
                    onSelect={() => void askRegrade()}
                  >
                    Re-grade answers
                  </MenuItem>
                </DropdownMenu>
              )}
            </div>
          </div>

          <QuestionList
            questions={questions}
            expanded={expanded}
            onToggle={toggle}
            onEdit={edit}
            onDelete={onDelete}
            onMove={reorder.move}
            deleteBlockedBy={blockedBy}
            deletingId={remove.isPending ? remove.variables.id : null}
          />
        </>
      )}

      {editing && (
        <QuestionEditor
          testId={testId}
          question={editing.question}
          number={editing.question ? questions.findIndex((q) => q.id === editing.question!.id) + 1 : 0}
          newType={editing.type}
          draft={editing.draft}
          sections={sectionNames(questions)}
          hasAttempts={hasAttempts}
          published={published}
          onSaved={saved}
          onClose={() => setEditing(null)}
        />
      )}
      {importing && (
        <ImportDialog
          testId={testId}
          existing={questions.length}
          published={published}
          onImported={(all) => {
            setQuestions(() => all);
            refresh();
          }}
          onClose={() => setImporting(false)}
        />
      )}
    </>
  );
}

function describeDraft(draft: QuestionDraft, questions: Question[]): string {
  const type = TYPE_LABELS[draft.form.type].toLowerCase();
  const { title, body } = draft.form;
  const label = title.trim() || body.trim() ? ` “${questionLabel({ title, body }).slice(0, 80)}”` : '';
  if (draft.questionId === null) return `A new ${type} question${label}`;
  const index = questions.findIndex((q) => q.id === draft.questionId);
  return index < 0 ? `A deleted ${type} question${label}` : `Your change to question ${index + 1}${label}`;
}
