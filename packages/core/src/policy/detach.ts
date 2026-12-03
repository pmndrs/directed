import { settle } from './settle';
import type { AnyContextPolicy, ErrorHandler } from './types';

/** Starts the unit without the frame waiting for it. Its errors go to the handler. */
export function detach(onError: ErrorHandler): AnyContextPolicy {
  return (run) => (context) => {
    settle(run, context, onError);
  };
}
