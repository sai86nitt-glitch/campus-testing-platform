import { memo, useCallback, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, GripVertical, Pencil, Trash2 } from 'lucide-react';
import type { Question } from '../../../../../../shared/types';
import { Badge, IconButton, Spinner } from '../../../../components/ui';
import { cn } from '../../../../lib/cn';
import { formatScore, plural } from '../../../../lib/format';
import {
  DIFFICULTY_LABELS,
  marksText,
  questionFacts,
  questionLabel,
  toQuestionInput,
  totalsByType,
  TYPE_LABELS,
} from './model';
import type { MoveTarget } from './data';
import { groupBySection } from './order';
import { QuestionPreview } from './QuestionPreview';

export interface QuestionListProps {
  questions: readonly Question[];
  expanded: ReadonlySet<number>;
  onToggle: (id: number) => void;
  onEdit: (question: Question) => void;
  onDelete: (question: Question, index: number) => void;
  /** Returns the old and new index, or null when nothing moved. */
  onMove: (id: number, target: MoveTarget) => { from: number; to: number } | null;
  /** Set while candidates' attempts block it. Id of the text that says why. */
  deleteBlockedBy?: string;
  deletingId: number | null;
}

const DRAG_TYPE = 'application/x-question';

type DropTarget = { index: number; edge: 'above' | 'below' };

/** One flat list, so that a question keeps its DOM node (and the focus) when it moves to another section. */
export function QuestionList({
  questions,
  expanded,
  onToggle,
  onEdit,
  onDelete,
  onMove,
  deleteBlockedBy,
  deletingId,
}: QuestionListProps) {
  const [dragged, setDragged] = useState<number | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const list = useRef<HTMLUListElement>(null);
  const refocus = useRef<{ id: number; direction: 'up' | 'down' } | null>(null);

  const count = questions.length;
  const move = useCallback(
    (id: number, target: MoveTarget) => {
      const moved = onMove(id, target);
      if (moved) {
        setAnnouncement(`Question ${moved.from + 1} is now question ${moved.to + 1} of ${count}.`);
      }
    },
    [onMove, count],
  );

  const step = useCallback(
    (id: number, direction: 'up' | 'down') => {
      refocus.current = { id, direction };
      move(id, { by: direction === 'up' ? -1 : 1 });
    },
    [move],
  );

  useLayoutEffect(() => {
    const wanted = refocus.current;
    if (!wanted) return;
    refocus.current = null;
    const row = list.current?.querySelector(`[data-question="${wanted.id}"]`);
    const button = row?.querySelector<HTMLButtonElement>(`[data-move="${wanted.direction}"]`);
    // At the end of the list the button is disabled; the opposite one keeps the focus in the row.
    (button?.disabled
      ? row?.querySelector<HTMLButtonElement>('[data-move]:not(:disabled)')
      : button
    )?.focus();
    row?.scrollIntoView({ block: 'nearest' });
  }, [questions]);

  // Stable, so that dragging over a long list only re-renders the rows whose look changes.
  const onDragOver = useCallback((event: DragEvent, index: number) => {
    // A file or text dragged in from elsewhere is not a question.
    if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const box = event.currentTarget.getBoundingClientRect();
    const edge = event.clientY < box.top + box.height / 2 ? 'above' : 'below';
    setTarget((old) => (old?.index === index && old.edge === edge ? old : { index, edge }));
  }, []);
  const onDragEnd = useCallback(() => {
    setDragged(null);
    setTarget(null);
  }, []);

  const onDrop = (event: DragEvent) => {
    if (dragged === null) return;
    event.preventDefault();
    if (target) {
      const slot = target.edge === 'above' ? target.index : target.index + 1;
      move(questions[dragged]!.id, { to: slot > dragged ? slot - 1 : slot });
    }
    onDragEnd();
  };

  const groups = groupBySection(questions);
  const hasSections = groups.length > 1 || Boolean(groups[0]?.section);

  return (
    <>
      <ul
        ref={list}
        aria-label="Questions"
        onDrop={onDrop}
        onDragOver={(event) => dragged !== null && event.preventDefault()}
        className="overflow-hidden rounded-lg border border-line bg-surface"
      >
        {groups.flatMap((group) => [
          ...(hasSections
            ? [
                <li
                  key={`section-${group.items[0]!.question.id}`}
                  className="flex items-baseline gap-3 border-b border-line bg-canvas px-4 py-2"
                >
                  <h3 className="min-w-0 truncate text-[13px] font-semibold text-ink-secondary">
                    {group.section || 'No section'}
                    {group.continued && ' (continued)'}
                  </h3>
                  <span className="ml-auto shrink-0 text-[13px] text-ink-muted tabular-nums">
                    {plural(group.items.length, 'question')} ·{' '}
                    {marksText(totalsByType(group.items.map((i) => i.question)).all.marks)}
                  </span>
                </li>,
              ]
            : []),
          ...group.items.map(({ question, index }) => (
            <Row
              key={question.id}
              question={question}
              index={index}
              isLast={index === questions.length - 1}
              expanded={expanded.has(question.id)}
              dragging={dragged === index}
              dropEdge={target?.index === index && dragged !== index ? target.edge : null}
              deleting={deletingId === question.id}
              deleteBlockedBy={deleteBlockedBy}
              onToggle={onToggle}
              onEdit={onEdit}
              onDelete={onDelete}
              onStep={step}
              onDragStart={setDragged}
              onDragEnd={onDragEnd}
              onDragOver={onDragOver}
            />
          )),
        ])}
      </ul>
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </>
  );
}

interface RowProps {
  question: Question;
  index: number;
  isLast: boolean;
  expanded: boolean;
  dragging: boolean;
  dropEdge: DropTarget['edge'] | null;
  deleting: boolean;
  deleteBlockedBy?: string;
  onToggle: (id: number) => void;
  onEdit: (question: Question) => void;
  onDelete: (question: Question, index: number) => void;
  onStep: (id: number, direction: 'up' | 'down') => void;
  onDragStart: (index: number) => void;
  onDragEnd: () => void;
  onDragOver: (event: DragEvent, index: number) => void;
}

const Row = memo(function Row({
  question,
  index,
  isLast,
  expanded,
  dragging,
  dropEdge,
  deleting,
  deleteBlockedBy,
  onToggle,
  onEdit,
  onDelete,
  onStep,
  onDragStart,
  onDragEnd,
  onDragOver,
}: RowProps) {
  const row = useRef<HTMLLIElement>(null);
  const number = index + 1;

  return (
    <li
      ref={row}
      data-question={question.id}
      onDragOver={(event) => onDragOver(event, index)}
      className={cn('relative border-b border-line last:border-b-0', dragging && 'opacity-40')}
    >
      {dropEdge && (
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-accent',
            dropEdge === 'above' ? '-top-px' : '-bottom-px',
          )}
        />
      )}
      <div className="flex items-center gap-2 py-2 pr-3 pl-1.5">
        {/* For the mouse only; the arrow buttons do the same from the keyboard. */}
        <span
          aria-hidden
          data-drag-handle=""
          title="Drag to reorder"
          draggable
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData(DRAG_TYPE, String(number));
            if (row.current) event.dataTransfer.setDragImage(row.current, 12, 20);
            onDragStart(index);
          }}
          onDragEnd={onDragEnd}
          className="flex h-9 w-6 shrink-0 cursor-grab items-center justify-center rounded-md text-ink-muted hover:bg-subtle active:cursor-grabbing"
        >
          <GripVertical className="size-4" />
        </span>
        <span className="w-7 shrink-0 text-right font-medium text-ink-secondary tabular-nums">{number}</span>

        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={expanded ? `question-${question.id}-preview` : undefined}
          onClick={() => onToggle(question.id)}
          className="group flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'size-4 shrink-0 text-ink-muted transition-transform group-hover:text-ink',
              expanded && 'rotate-90',
            )}
          />
          <span className="min-w-0">
            <span className="sr-only">Question {number}: </span>
            <span className="block truncate font-medium group-hover:text-accent-strong">
              {questionLabel(question)}
            </span>
            <Facts question={question} />
          </span>
        </button>

        {question.difficulty && <Badge>{DIFFICULTY_LABELS[question.difficulty]}</Badge>}
        <span className="w-28 shrink-0 text-right tabular-nums">
          <span className="block">{marksText(question.marks)}</span>
          {question.negativeMarks > 0 && (
            <span className="block text-[13px] text-ink-muted">
              −{formatScore(question.negativeMarks)} if wrong
            </span>
          )}
        </span>

        <span className="ml-2 flex shrink-0 items-center">
          <IconButton
            size="sm"
            icon={ArrowUp}
            label={`Move question ${number} up`}
            tooltip="Move up"
            data-move="up"
            disabled={index === 0}
            onClick={() => onStep(question.id, 'up')}
          />
          <IconButton
            size="sm"
            icon={ArrowDown}
            label={`Move question ${number} down`}
            tooltip="Move down"
            data-move="down"
            disabled={isLast}
            onClick={() => onStep(question.id, 'down')}
          />
          <IconButton
            size="sm"
            icon={Pencil}
            label={`Edit question ${number}`}
            tooltip="Edit"
            onClick={() => onEdit(question)}
          />
          {deleting ? (
            <span className="flex size-8 items-center justify-center">
              <Spinner label={`Deleting question ${number}`} />
            </span>
          ) : (
            <IconButton
              size="sm"
              icon={Trash2}
              label={`Delete question ${number}`}
              tooltip="Delete"
              disabled={deleteBlockedBy !== undefined}
              aria-describedby={deleteBlockedBy}
              onClick={() => onDelete(question, index)}
            />
          )}
        </span>
      </div>
      {expanded && (
        <div
          id={`question-${question.id}-preview`}
          role="region"
          aria-label={`Question ${number}`}
          className="border-t border-line bg-canvas py-5 pr-5 pl-16"
        >
          <QuestionPreview question={toQuestionInput(question)} />
        </div>
      )}
    </li>
  );
});

const Facts = memo(function Facts({ question }: { question: Question }) {
  return (
    <span className="block truncate text-[13px] text-ink-muted">
      {TYPE_LABELS[question.type]} · {questionFacts(toQuestionInput(question))}
    </span>
  );
});
