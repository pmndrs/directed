import type { Runnable } from '../execution/types';
import type { PolicyList } from './types';

/** Wraps a unit's run in its policies. Without policies the run is returned as is. */
export function applyPolicies<Context>(
  run: Runnable<Context>,
  policy: PolicyList<Context> | undefined
): Runnable<Context> {
  if (policy === undefined) {
    return run;
  }

  if (!Array.isArray(policy)) {
    return policy(run);
  }

  for (let i = policy.length - 1; i >= 0; i--) {
    run = policy[i](run);
  }

  return run;
}
