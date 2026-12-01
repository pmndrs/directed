import type { Runnable, ScheduleItem } from './types';

/**
 * An immutable execution plan produced by `Scheduler.build()`. Holds the
 * solved order of runnables and executes them against a context.
 */
export class Schedule<Context = unknown> {
  readonly #runnables: readonly Runnable<Context>[];
  readonly #items: readonly ScheduleItem<Context>[];

  /**
   * Items name what each runnable executes, so a nested scheduler is listed
   * as itself rather than as the runnable that calls it.
   */
  constructor(
    runnables: readonly Runnable<Context>[] = [],
    items: readonly ScheduleItem<Context>[] = runnables
  ) {
    // The execution copy stays private and unfrozen. V8 calls through a frozen
    // array several times slower, so only the public listing is frozen.
    this.#runnables = runnables.slice();
    this.#items = Object.freeze(items.slice());
    Object.freeze(this);
  }

  /** The solved order, with nested schedulers listed as themselves. */
  get runnables(): readonly ScheduleItem<Context>[] {
    return this.#items;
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
