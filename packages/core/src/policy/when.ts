import type { Policy } from './types';

/** Runs the unit only when the test passes. A skipped unit counts as done. */
export function when<Context>(test: (context: Context) => boolean): Policy<Context> {
  return (run) => (context) => (test(context) ? run(context) : undefined);
}
