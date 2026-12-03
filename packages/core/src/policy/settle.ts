import type { Runnable } from '../execution/types';
import type { ErrorHandler } from './types';

/**
 * Runs the unit and sends any error to the handler, whether it is thrown or
 * rejected. Returns the handled promise for an async unit.
 */
export function settle<Context>(
  run: Runnable<Context>,
  context: Context,
  onError: ErrorHandler
): Promise<void> | undefined {
  try {
    const result = run(context);

    if (isPromise(result)) {
      return result.catch(onError);
    }
  } catch (error) {
    onError(error);
  }

  return undefined;
}

export function isPromise(value: unknown): value is Promise<void> {
  return value !== undefined && value instanceof Promise;
}
