import type { Runnable } from '../execution/types';
import type { Policy, PolicyList } from './types';

/** Wraps a unit's run in its policies. Without policies the run is returned as is. */
export function applyPolicies<Context>(
  run: Runnable<Context>,
  policy: PolicyList<Context> | undefined
): Runnable<Context> {
  if (policy === undefined) {
    return run;
  }

  const policies = Array.isArray(policy) ? policy : [policy];

  for (let i = policies.length - 1; i >= 0; i--) {
    run = wrap(policies[i], run);
  }

  return run;
}

function wrap<Context>(policy: Policy<Context>, run: Runnable<Context>): Runnable<Context> {
  return (context) => policy(run, context);
}
