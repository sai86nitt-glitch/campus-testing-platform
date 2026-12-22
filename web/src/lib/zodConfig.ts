/**
 * Imported first in main.tsx, before any schema is built. By default zod checks whether it may compile
 * validators with `new Function`; our CSP forbids that, and the browser reports each check as a violation.
 */
import { config } from 'zod/v4/core';

config({ jitless: true });
