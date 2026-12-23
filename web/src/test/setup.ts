import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// jsdom has no layout: these exist but only print "not implemented".
window.scrollTo = () => undefined;
Element.prototype.scrollIntoView ??= () => undefined;
// CodeMirror measures text with Range after painting; without these every test that renders the code editor
// ends with an uncaught error.
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});
