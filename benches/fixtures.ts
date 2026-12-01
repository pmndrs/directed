import { Scheduler } from '@directed/core';
import type { Runnable } from '@directed/core';

export type Counter = { count: number };

let created = 0;

/**
 * Runnables that each do one unit of observable work. Each has its own
 * function body, like real systems, so V8 cannot inline them all at one call
 * site the way it would closures of a single literal.
 */
export function counters(n: number): Runnable<Counter>[] {
  return Array.from(
    { length: n },
    () => new Function('context', `context.count++; // ${created++}`) as Runnable<Counter>
  );
}

export function flat(n: number): Scheduler<Counter> {
  return new Scheduler<Counter>().add(counters(n));
}

/** A root running `worlds` nested schedulers in a chain, each holding `size` runnables. */
export function nested(worlds: number, size: number): Scheduler<Counter> {
  const root = new Scheduler<Counter>();
  let previous: Scheduler<Counter> | undefined;

  for (let i = 0; i < worlds; i++) {
    const world = flat(size);
    root.add(world, previous ? { after: previous } : {});
    previous = world;
  }

  return root;
}
