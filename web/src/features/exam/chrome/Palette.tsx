import { memo, useMemo } from 'react';
import { Check, Flag, X } from 'lucide-react';
import { IconButton } from '../../../components/ui';
import { cn } from '../../../lib/cn';
import type { ExamQuestion } from '../../../../../shared/types';
import type { AnswerState } from '../engine';
import { buildPalette, paletteItemLabel, summarise, type PaletteItem, type QuestionProgress } from '../logic';
import { PALETTE_ID } from './TopBar';

interface PaletteProps {
  questions: readonly ExamQuestion[];
  answers: Readonly<Record<number, AnswerState>>;
  currentId: number | null;
  /** A panel over the question instead of a column beside it (narrow windows). */
  floating: boolean;
  onSelect: (questionId: number) => void;
  onClose: () => void;
}

/**
 * Each state has a shape as well as a colour, so the palette also reads in greyscale: a dashed outline (not
 * visited), a solid outline (seen, no answer), a filled tile with a tick (answered), and a flag in the corner
 * (marked for review, on top of any of the three).
 */
const fills: Record<QuestionProgress, string> = {
  not_visited: 'border-dashed border-line-control bg-surface text-ink-secondary',
  not_answered: 'border-ink-muted bg-surface text-ink',
  answered: 'border-success-line bg-success-soft text-success-ink',
};

/** Every question of the test, grouped by section, with its state. Any question can be opened at any time. */
export const Palette = memo(function Palette({
  questions,
  answers,
  currentId,
  floating,
  onSelect,
  onClose,
}: PaletteProps) {
  const sections = useMemo(() => buildPalette(questions, answers), [questions, answers]);
  const summary = useMemo(() => summarise(questions, answers), [questions, answers]);

  return (
    <nav
      id={PALETTE_ID}
      aria-label="Questions"
      className={cn(
        'flex w-72 shrink-0 flex-col border-r border-line bg-surface',
        floating && 'absolute inset-y-0 left-0 z-20 shadow-popover',
      )}
    >
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line pr-2 pl-5">
        <h2 className="font-semibold">Questions</h2>
        <span className="ml-auto text-[13px] text-ink-secondary tabular-nums">
          {summary.answered} of {summary.total} answered
        </span>
        {floating && <IconButton label="Hide the question list" icon={X} size="sm" onClick={onClose} />}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {sections.map((section) => (
          <section key={section.name} className="mb-5 last:mb-0" aria-label={section.name}>
            <h3 className="mb-2 truncate text-[13px] font-medium text-ink-secondary" title={section.name}>
              {section.name}
            </h3>
            <ol className="grid grid-cols-5 gap-2">
              {section.items.map((item) => (
                <li key={item.id}>
                  {/* Plain values, so memo skips the buttons that did not change while someone types. */}
                  <PaletteButton {...item} current={item.id === currentId} onSelect={onSelect} />
                </li>
              ))}
            </ol>
          </section>
        ))}
      </div>

      <dl
        aria-label="What the marks in the question list mean"
        className="grid shrink-0 grid-cols-[auto_1fr_auto] items-center gap-x-2.5 gap-y-2 border-t border-line px-5 py-4 text-[13px]"
      >
        <LegendRow progress="answered" label="Answered" count={summary.answered} />
        <LegendRow progress="not_answered" label="Not answered" count={summary.notAnswered} />
        <LegendRow progress="not_visited" label="Not visited" count={summary.notVisited} />
        <LegendRow progress="not_answered" flagged label="Marked for review" count={summary.flagged} />
      </dl>
    </nav>
  );
});

const PaletteButton = memo(function PaletteButton({
  current,
  onSelect,
  ...item
}: PaletteItem & { current: boolean; onSelect: (questionId: number) => void }) {
  return (
    <button
      type="button"
      aria-label={paletteItemLabel(item, current)}
      aria-current={current ? 'step' : undefined}
      data-progress={item.progress}
      data-flagged={item.flagged || undefined}
      onClick={() => onSelect(item.id)}
      className={cn(
        'relative flex h-10 w-full items-center justify-center rounded-lg border text-sm font-medium tabular-nums',
        fills[item.progress],
        // The question on screen: a ring outside the tile, so its own state stays readable.
        current && 'ring-2 ring-accent ring-offset-2 ring-offset-surface',
      )}
    >
      {item.number}
      <Marks item={item} />
    </button>
  );
});

function Marks({ item }: { item: Pick<PaletteItem, 'progress' | 'flagged'> }) {
  return (
    <>
      {item.progress === 'answered' && (
        <Check
          aria-hidden
          strokeWidth={3}
          className="absolute bottom-0.5 left-0.5 size-2.5 text-success-ink"
        />
      )}
      {item.flagged && (
        <span className="absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full border border-warning-line bg-warning-soft">
          <Flag aria-hidden className="size-2.5 fill-warning text-warning-ink" />
        </span>
      )}
    </>
  );
}

function LegendRow({
  progress,
  flagged = false,
  label,
  count,
}: {
  progress: QuestionProgress;
  flagged?: boolean;
  label: string;
  count: number;
}) {
  return (
    <>
      <span
        aria-hidden
        className={cn(
          'relative flex size-5 items-center justify-center rounded-md border',
          // The flag sits on any state; the legend shows it on a neutral tile.
          flagged ? 'border-line-strong bg-surface' : fills[progress],
        )}
      >
        <Marks item={{ progress: flagged ? 'not_visited' : progress, flagged }} />
      </span>
      <dt className="text-ink-secondary">{label}</dt>
      <dd className="font-medium tabular-nums">{count}</dd>
    </>
  );
}
