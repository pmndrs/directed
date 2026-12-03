import type { Runnable } from './types';

/**
 * An immutable sequence of runnables and the loop that executes it. Each
 * runnable is listed as the unit it runs, so a nested scheduler is listed as
 * itself rather than as the runnable that calls it.
 */
export class Schedule<Context = unknown, Unit = Runnable<Context>> {
  readonly #runnables: readonly Runnable<Context>[];
  readonly #units: readonly Unit[];

  /**
   * Takes the arrays as given, without copying them, and freezes the listing.
   * Pass arrays nothing else will change.
   */
  constructor(runnables: readonly Runnable<Context>[] = [], units?: readonly Unit[]) {
    // The execution array stays unfrozen. V8 calls through a frozen array
    // several times slower, so only the public listing is frozen.
    this.#runnables = runnables;
    this.#units = Object.freeze(units ?? (runnables.slice() as readonly unknown[] as Unit[]));
    Object.freeze(this);
  }

  /** The units in the order they run. */
  get runnables(): readonly Unit[] {
    return this.#units;
  }

  /**
   * Executes the schedule against a context once. Returns synchronously
   * unless a runnable returns a promise, in which case the remaining
   * runnables are awaited in order.
   */
  run(context: Context): void | Promise<void> {
    const runnables = this.#runnables;

    for (let i = 0; i < runnables.length; i++) {
      const result = runnables[i](context);

      if (result !== undefined && result instanceof Promise) {
        return this.#finishAsync(result, i + 1, context);
      }
    }
  }

  async #finishAsync(pending: Promise<void>, index: number, context: Context): Promise<void> {
    await pending;

    const runnables = this.#runnables;

    for (let i = index; i < runnables.length; i++) {
      await runnables[i](context);
    }
  }
}
