import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { NavLink, type To } from 'react-router';
import { cn } from '../../lib/cn';

const bar = 'flex gap-6 overflow-x-auto border-b border-line';
const tab =
  '-mb-px flex h-10 shrink-0 items-center gap-2 border-b-2 font-medium whitespace-nowrap transition-colors ' +
  'focus-visible:-outline-offset-2 focus-visible:rounded-md';
const active = 'border-accent text-accent-strong';
const inactive = 'border-transparent text-ink-secondary hover:border-line-strong hover:text-ink';

function Count({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-md bg-subtle px-1.5 text-xs text-ink-secondary tabular-nums">{children}</span>
  );
}

export interface TabLink {
  to: To;
  label: string;
  /** Match the path exactly. Needed for the index tab, whose path is a prefix of the others. */
  end?: boolean;
  count?: ReactNode;
}

/** Tabs that are pages: each has its own URL. Render the page in an <Outlet>. */
export function TabLinks({
  label,
  links,
  className,
}: {
  label: string;
  links: TabLink[];
  className?: string;
}) {
  return (
    <nav aria-label={label} className={cn(bar, className)}>
      {links.map((link) => (
        <NavLink
          key={link.label}
          to={link.to}
          end={link.end}
          className={({ isActive }) => cn(tab, isActive ? active : inactive)}
        >
          {link.label}
          {link.count != null && <Count>{link.count}</Count>}
        </NavLink>
      ))}
    </nav>
  );
}

export interface TabItem<V extends string = string> {
  value: V;
  label: string;
  count?: ReactNode;
  panel: ReactNode;
}

export interface TabsProps<V extends string = string> {
  label: string;
  tabs: TabItem<V>[];
  /** Controlled with `value` + `onValueChange`; otherwise starts at `defaultValue` or the first tab. */
  value?: V;
  defaultValue?: V;
  onValueChange?: (value: V) => void;
  className?: string;
}

/** Tabs inside a page (no URL). Left/Right/Home/End switch; only the selected panel is mounted. */
export function Tabs<V extends string>({
  label,
  tabs,
  value,
  defaultValue,
  onValueChange,
  className,
}: TabsProps<V>) {
  const id = useId();
  const [own, setOwn] = useState(defaultValue);
  const list = useRef<HTMLDivElement>(null);
  const selected = value ?? own ?? tabs[0]?.value;
  const index = Math.max(
    0,
    tabs.findIndex((t) => t.value === selected),
  );
  const current = tabs[index];

  const select = (next: TabItem<V> | undefined) => {
    if (!next) return;
    setOwn(next.value);
    if (next.value !== selected) onValueChange?.(next.value);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const target = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const next = (target + tabs.length) % tabs.length;
    select(tabs[next]);
    list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };

  return (
    <div className={className}>
      <div ref={list} role="tablist" aria-label={label} className={bar} onKeyDown={onKeyDown}>
        {tabs.map((item) => {
          const isActive = item === current;
          return (
            <button
              key={item.value}
              type="button"
              role="tab"
              id={`${id}-tab-${item.value}`}
              aria-selected={isActive}
              aria-controls={isActive ? `${id}-panel` : undefined}
              tabIndex={isActive ? 0 : -1}
              onClick={() => select(item)}
              className={cn(tab, isActive ? active : inactive)}
            >
              {item.label}
              {item.count != null && <Count>{item.count}</Count>}
            </button>
          );
        })}
      </div>
      {current && (
        <div
          key={current.value}
          id={`${id}-panel`}
          role="tabpanel"
          aria-labelledby={`${id}-tab-${current.value}`}
          tabIndex={0}
          className="pt-4"
        >
          {current.panel}
        </div>
      )}
    </div>
  );
}
