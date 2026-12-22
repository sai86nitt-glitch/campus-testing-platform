import { useMemo, useState, type ComponentPropsWithRef, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import { cn } from '../../lib/cn';

export interface TableProps {
  /** Names the scroll region, e.g. "Candidates". */
  label: string;
  /**
   * CSS height at which the body starts scrolling under the sticky header, e.g. `calc(100dvh - 18rem)`.
   * Without it the table is as tall as its rows and only scrolls sideways.
   */
  maxHeight?: string;
  /** Border and rounded corners. Turn off inside a Card with `padded={false}`. */
  framed?: boolean;
  className?: string;
  /** TableHead and TableBody. */
  children: ReactNode;
}

/**
 * The scroll container is part of the table: a sticky header sticks to its nearest scrolling ancestor.
 * The region is focusable so the arrow keys can scroll it.
 */
export function Table({ label, maxHeight, framed = true, className, children }: TableProps) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      style={{ maxHeight }}
      className={cn(
        'relative overflow-auto bg-surface focus-visible:-outline-offset-2',
        framed ? 'rounded-lg border border-line' : 'rounded-b-lg border-t border-line',
        className,
      )}
    >
      {/* border-separate: collapsed borders scroll away from sticky cells. */}
      <table className="w-full border-separate border-spacing-0 text-left">{children}</table>
    </div>
  );
}

/** One TableRow of Th / SortableTh cells. */
export function TableHead({ children }: { children: ReactNode }) {
  return <thead>{children}</thead>;
}

export function TableBody({ children }: { children: ReactNode }) {
  return <tbody className="[&>tr:last-child>td]:border-b-0">{children}</tbody>;
}

export interface TableRowProps extends ComponentPropsWithRef<'tr'> {
  selected?: boolean;
}

/** Highlights on hover. To make rows open something, put a link in the first cell. */
export function TableRow({ selected, className, ...props }: TableRowProps) {
  return (
    <tr
      {...props}
      aria-selected={selected || undefined}
      className={cn(selected ? 'bg-accent-soft' : 'hover:bg-canvas', className)}
    />
  );
}

interface CellLook {
  /** Right-aligns and uses equal-width digits. Use the same value in the header and the cells. */
  numeric?: boolean;
  /** Less padding at the sides, for a column that only holds an icon button or a checkbox. */
  tight?: boolean;
}

const headCell =
  'sticky top-0 z-10 h-10 border-b border-line bg-canvas text-xs font-medium whitespace-nowrap text-ink-secondary';

export function Th({ numeric, tight, className, ...props }: ComponentPropsWithRef<'th'> & CellLook) {
  return (
    <th
      scope="col"
      {...props}
      className={cn(headCell, tight ? 'px-2' : 'px-4', numeric && 'text-right', className)}
    />
  );
}

export function Td({ numeric, tight, className, ...props }: ComponentPropsWithRef<'td'> & CellLook) {
  return (
    <td
      {...props}
      className={cn(
        'h-12 border-b border-line py-2',
        tight ? 'px-2' : 'px-4',
        numeric && 'text-right tabular-nums',
        className,
      )}
    />
  );
}

export type SortDirection = 'asc' | 'desc';
export interface SortState<K extends string = string> {
  key: K;
  direction: SortDirection;
}

export interface SortableThProps<K extends string> extends Pick<CellLook, 'numeric'> {
  sortKey: K;
  sort: SortState<K> | null;
  onSort: (key: K) => void;
  className?: string;
  children: ReactNode;
}

export function SortableTh<K extends string>({
  sortKey,
  sort,
  onSort,
  numeric,
  className,
  children,
}: SortableThProps<K>) {
  const direction = sort?.key === sortKey ? sort.direction : null;
  const Icon = direction === 'asc' ? ArrowUp : direction === 'desc' ? ArrowDown : ChevronsUpDown;
  return (
    <th
      scope="col"
      aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : undefined}
      className={cn(headCell, 'px-2', className)}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={cn(
          'flex h-8 w-full items-center gap-1 rounded-md px-2 font-medium hover:bg-line hover:text-ink',
          numeric && 'flex-row-reverse',
          direction && 'text-ink',
        )}
      >
        {children}
        <Icon aria-hidden className={cn('size-3.5 shrink-0', !direction && 'text-line-control')} />
      </button>
    </th>
  );
}

type SortValue = string | number | boolean | null | undefined;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function compare(a: NonNullable<SortValue>, b: NonNullable<SortValue>): number {
  if (typeof a === 'string' || typeof b === 'string') return collator.compare(String(a), String(b));
  return Number(a) - Number(b);
}

/**
 * Sorting state plus the sorted rows. Empty values (null, undefined, '') stay at the bottom in both
 * directions. Define `columns` outside the component (or memoise it): it is a dependency of the sort.
 *
 *   const { sorted, sort, toggleSort } = useSort(rows, columns, { key: 'name', direction: 'asc' });
 */
export function useSort<T, K extends string>(
  rows: readonly T[],
  columns: Record<K, (row: T) => SortValue>,
  initial: SortState<NoInfer<K>> | null = null,
) {
  const [sort, setSort] = useState<SortState<K> | null>(initial);

  const sorted = useMemo(() => {
    if (!sort) return [...rows];
    const valueOf = columns[sort.key];
    const sign = sort.direction === 'asc' ? 1 : -1;
    return rows
      .map((row) => ({ row, value: valueOf(row) }))
      .sort((a, b) => {
        const aEmpty = a.value == null || a.value === '';
        const bEmpty = b.value == null || b.value === '';
        if (aEmpty || bEmpty) return Number(aEmpty) - Number(bEmpty);
        return sign * compare(a.value!, b.value!);
      })
      .map((entry) => entry.row);
  }, [rows, columns, sort]);

  const toggleSort = (key: K) =>
    setSort((prev) => ({ key, direction: prev?.key === key && prev.direction === 'asc' ? 'desc' : 'asc' }));

  return { sorted, sort, toggleSort };
}
