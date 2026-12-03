import { settle } from './settle';
import type { AnyContextPolicy, ErrorHandler } from './types';

/**
 * Starts the unit without the frame waiting for it, and skips it while its last
 * run is still going. Units that share one instance never run at the same time.
 */
export function exclusive(onError: ErrorHandler): AnyContextPolicy {
  let running = false;
  const release = () => {
    running = false;
  };

  return (run) => (context) => {
    if (running) {
      return;
    }

    const pending = settle(run, context, onError);

    if (pending) {
      running = true;
      pending.then(release, release);
    }
  };
}
