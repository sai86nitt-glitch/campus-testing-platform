import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn } from '../lib/cn';

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

/**
 * Keeps single line breaks. Markdown joins such lines, but question text is mostly typed into Excel cells,
 * where people expect a new line to stay one.
 */
function remarkLineBreaks() {
  const visit = (node: MdNode): void => {
    if (!node.children) return;
    node.children = node.children.flatMap((child) => {
      if (child.type !== 'text' || !child.value?.includes('\n')) {
        visit(child);
        return [child];
      }
      return child.value
        .split(/[ \t]*\n[ \t]*/)
        .flatMap((value, i): MdNode[] => [
          ...(i > 0 ? [{ type: 'break' }] : []),
          ...(value ? [{ type: 'text', value }] : []),
        ]);
    });
  };
  return visit;
}

// Headings start at h3: the page and its panels already use h1 and h2.
const components: Components = {
  h1: ({ children }) => <h3 className="text-lg font-semibold">{children}</h3>,
  h2: ({ children }) => <h4 className="text-base font-semibold">{children}</h4>,
  h3: ({ children }) => <h5 className="font-semibold">{children}</h5>,
  h4: ({ children }) => <h6 className="font-semibold">{children}</h6>,
  h5: ({ children }) => <h6 className="font-semibold">{children}</h6>,
  h6: ({ children }) => <h6 className="font-semibold text-ink-secondary">{children}</h6>,
  ul: ({ children, className }) => (
    <ul className={cn('space-y-1 pl-5', className?.includes('task-list') ? 'list-none' : 'list-disc')}>
      {children}
    </ul>
  ),
  ol: ({ children, start }) => (
    <ol start={start} className="list-decimal space-y-1 pl-6">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="[&>ol]:mt-1 [&>p+p]:mt-2 [&>ul]:mt-1">{children}</li>,
  a: ({ children, href }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-accent-strong underline underline-offset-2 hover:text-accent"
    >
      {children}
    </a>
  ),
  blockquote: ({ children }) => (
    <blockquote className="space-y-3 border-l-2 border-line-strong pl-4 text-ink-secondary">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="border-line" />,
  // Block code is styled by <pre>, which resets the inline look.
  code: ({ children }) => (
    <code className="rounded border border-line bg-subtle px-1 py-px font-mono text-[0.9em] break-words">
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre
      tabIndex={0}
      className="overflow-x-auto rounded-lg border border-line bg-subtle p-3 font-mono text-[13px] leading-5 [&_code]:border-0 [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-[13px] [&_code]:break-normal"
    >
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div tabIndex={0} role="region" aria-label="Table" className="overflow-x-auto">
      <table className="border-collapse">{children}</table>
    </div>
  ),
  th: ({ children, style }) => (
    <th style={style} className="border border-line-strong bg-subtle px-3 py-1.5 text-left font-medium">
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td style={style} className="border border-line-strong px-3 py-1.5 align-top">
      {children}
    </td>
  ),
  // The CSP only allows images from this site, so a remote one would show as broken.
  img: ({ alt }) => <span className="text-ink-muted">[Image: {alt || 'no description'}]</span>,
};

/** The address in plain text: during a test, following a link would count as leaving the window. */
const componentsWithoutLinks: Components = {
  ...components,
  a: ({ children, href }) => (
    <span>
      {children}
      {typeof children === 'string' && children !== href && href && ` (${href})`}
    </span>
  ),
};

const plugins = [remarkGfm, remarkLineBreaks];

/**
 * Question and instruction text. Raw HTML is not interpreted: `<int>` in a question shows as typed.
 * Font size and colour are inherited; set them on `className` or a parent.
 */
export const Markdown = memo(function Markdown({
  children,
  links = true,
  className,
}: {
  children: string;
  /** False shows links as text. Use it inside a proctored test. */
  links?: boolean;
  className?: string;
}) {
  return (
    <div className={cn('min-w-0 space-y-3 leading-relaxed break-words', className)}>
      <ReactMarkdown remarkPlugins={plugins} components={links ? components : componentsWithoutLinks}>
        {children}
      </ReactMarkdown>
    </div>
  );
});
