import { isPromise } from './settle';
import type { Policy } from './types';

/**
 * Runs the unit a number of times in one frame, such as once per fixed step.
 * The unit must be synchronous.
 */
export function repeat<Context>(count: (context: Context) => number): Policy<Context> {
  return (run) => (context) => {
    const times = count(context);

    for (let i = 0; i < times; i++) {
      if (isPromise(run(context))) {
        throw new Error('A repeated unit must be synchronous');
      }
    }
  };
}
