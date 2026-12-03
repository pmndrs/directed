import type { Runnable } from './execution/types';
import type { Ordering, Placement, StagePlacement, Target, Targets } from './order/types';
import type { PolicyList } from './policy/types';
import type { Scheduler } from './scheduler';

/**
 * Work that can be added to a scheduler. A scheduler is itself schedulable,
 * so schedulers compose into larger schedulers as single units.
 */
export type Schedulable<Context = unknown> = Runnable<Context> | Scheduler<Context>;

/**
 * Anything a scheduler holds. A nested scheduler may run with a different
 * context than its parent.
 */
export type ScheduleItem<Context = unknown> = Runnable<Context> | Scheduler<any>;

/**
 * Resolves when a parent context can run a child scheduler directly, which is
 * when the parent provides everything the child needs.
 */
export type ProvidesContext<Parent, Child> = [Parent] extends [Child] ? unknown : never;

export type Dependency<Context = unknown> = Target<ScheduleItem<Context>>;

export type DependencyList<Context = unknown> = Targets<ScheduleItem<Context>>;

export type OrderingOptions<Context = unknown> = Ordering<ScheduleItem<Context>>;

export interface AddOptions<Context = unknown> extends Placement<ScheduleItem<Context>> {
  policy?: PolicyList<Context>;
}

export type AddManyOptions<Context = unknown> = Omit<AddOptions<Context>, 'id'>;

export interface StageOptions<Context = unknown> extends StagePlacement<ScheduleItem<Context>> {
  /**
   * Policies for the stage as a block. The stage runs as one unit, so a policy
   * that repeats it repeats all of its work, uninterrupted.
   */
  policy?: PolicyList<Context>;
}

export interface AddSchedulerOptions<Context = unknown, ChildContext = unknown> extends Omit<
  AddOptions<Context>,
  'policy'
> {
  /** Derives the context the nested scheduler runs with. */
  context: (context: Context) => ChildContext;
  /** Policies see the derived context, the one the nested scheduler runs with. */
  policy?: PolicyList<ChildContext>;
}
