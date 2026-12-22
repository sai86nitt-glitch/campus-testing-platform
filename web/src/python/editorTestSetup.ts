/**
 * Import this in tests that render CodeEditor. jsdom has no layout, so Range lacks the measuring methods
 * CodeMirror calls after painting; without them every such test ends with an uncaught error.
 */
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();
