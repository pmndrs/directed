import { settle } from './settle';
import type { AnyContextPolicy, ErrorHandler } from './types';

/**
 * Sends the unit's errors to a handler so the rest of the schedule keeps
 * running. The frame still waits for an async unit.
 */
export function catchErrors(onError: ErrorHandler): AnyContextPolicy {
  return (run) => (context) => settle(run, context, onError);
}
