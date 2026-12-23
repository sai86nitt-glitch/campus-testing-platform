import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Markdown } from './Markdown';

describe('Markdown', () => {
  it('shows raw HTML as text and never as elements', () => {
    const { container } = render(
      <Markdown>{'Use vector<int> here\n\n<img src=x onerror=alert(1)>'}</Markdown>,
    );
    expect(container.querySelector('img, int')).toBeNull();
    expect(container).toHaveTextContent('vector<int>');
  });

  it('opens links in a new tab without leaking the opener or the address', () => {
    render(<Markdown>{'[docs](https://example.com/a)'}</Markdown>);
    const link = screen.getByRole('link', { name: 'docs' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('drops script links, and shows links as text when asked', () => {
    const { container, rerender } = render(<Markdown>{'[x](javascript:alert(1))'}</Markdown>);
    expect(container.innerHTML).not.toContain('javascript:');
    rerender(<Markdown links={false}>{'[docs](https://example.com/a)'}</Markdown>);
    expect(screen.queryByRole('link')).toBeNull();
    expect(container).toHaveTextContent('docs (https://example.com/a)');
  });

  it('keeps single line breaks from Excel cells, once each, but not inside code', () => {
    const { container } = render(<Markdown>{'one\ntwo  \nthree\n\n```\na\nb\n```'}</Markdown>);
    expect(container.querySelectorAll('br')).toHaveLength(2);
    expect(container.querySelector('pre')!.textContent).toBe('a\nb\n');
  });

  it('renders tables and keeps headings below the page’s own', () => {
    render(<Markdown>{'# Input\n\n| n | out |\n|---|---|\n| 1 | 2 |'}</Markdown>);
    expect(screen.getByRole('heading', { name: 'Input', level: 3 })).toBeInTheDocument();
    expect(screen.getAllByRole('cell')).toHaveLength(2);
  });
});
