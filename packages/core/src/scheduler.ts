import { Schedule } from './execution/schedule';
import type { Runnable } from './execution/types';
import { sameList, toArray } from './list';
import { Declarations, type Declared } from './order/declarations';
import { Solver, isStageStart, stageOf } from './order/solve';
import type { SchedulerId } from './order/types';
import { applyPolicies } from './policy/apply';
import type { PolicyList } from './policy/types';
import type {
  AddManyOptions,
  AddOptions,
  AddSchedulerOptions,
  StageOptions,
  ProvidesContext,
  Schedulable,
  ScheduleItem,
} from './types';

/** A unit as the scheduler holds it: where Order placed it, and what runs. */
interface Definition<Context> extends Declared<ScheduleItem<Context>> {
  /** What the schedule executes. The item, wrapped in its policies. */
  run: Runnable<Context>;
  policy?: PolicyList<any>;
  context?: (context: Context) => unknown;
}

/**
 * The mutable handle work is declared into, and where the domains meet. Order
 * solves what is declared into a sequence, policies wrap each unit, and the
 * resulting `Schedule` executes it.
 *
 * A scheduler is a complete unit. It can be added to another scheduler, which
 * orders it as a single runnable and never sees inside it.
 */
export class Scheduler<Context = unknown> {
  #schedule = new Schedule<Context, ScheduleItem<Context>>();
  readonly #stagePolicies = new Map<SchedulerId, PolicyList<Context>>();
  readonly #declarations = new Declarations<ScheduleItem<Context>, Definition<Context>>();
  readonly #solver = new Solver(this.#declarations);
  readonly #children = new Set<Scheduler<any>>();
  readonly #parents = new Set<Scheduler<any>>();
  // The last solved order. It stays valid until this scheduler solves again.
  #order: Int32Array = new Int32Array(0);

  // Dirty means this scheduler has unsolved changes. Relinked means a unit's
  // policies or context changed, which needs a new schedule but cannot move
  // anything. Stale means this scheduler or one nested in it has either. A
  // stale scheduler always has stale ancestors.
  #dirty = false;
  #relinked = false;
  #stale = false;

  get schedule(): Schedule<Context, ScheduleItem<Context>> {
    return this.#schedule;
  }

  add(items: Schedulable<Context>[], options?: AddManyOptions<Context>): this;
  add(runnable: Runnable<Context>, options?: AddOptions<Context>): this;
  add<ChildContext>(
    scheduler: Scheduler<ChildContext> & ProvidesContext<Context, ChildContext>,
    options?: AddOptions<Context>
  ): this;
  add<ChildContext>(
    scheduler: Scheduler<ChildContext>,
    options: AddSchedulerOptions<Context, ChildContext>
  ): this;
  add(
    itemOrItems: ScheduleItem<Context> | Schedulable<Context>[],
    options?: AddOptions<Context> | AddManyOptions<Context> | AddSchedulerOptions<Context, any>
  ): this {
    const items = Array.isArray(itemOrItems) ? itemOrItems : [itemOrItems];

    if (Array.isArray(itemOrItems) && 'id' in (options ?? {})) {
      throw new Error('An ID cannot be assigned to multiple units');
    }

    this.#assertCanBeAdded(items);

    const context = options && 'context' in options ? options.context : undefined;
    const policy = options?.policy;

    for (const item of items) {
      const definition: Definition<Context> = {
        item,
        placement: undefined,
        index: 0,
        position: 0,
        sequence: 0,
        solveStamp: 0,
        solveIndex: 0,
        run: this.#toRun(item, context, policy),
        policy,
        context,
      };

      this.#declarations.add(definition, options);

      if (item instanceof Scheduler) {
        this.#children.add(item);
        item.#parents.add(this);
      }
    }

    this.#markDirty();
    return this;
  }

  /**
   * Replaces the options of a unit already in the scheduler. The unit keeps its
   * place in declaration order, so ties do not move. For cycles it counts as
   * the newest declaration, so an update that would close one is refused.
   * Changing only policies or context swaps the unit in without solving again.
   */
  update(runnable: Runnable<Context>, options?: AddOptions<Context>): this;
  update<ChildContext>(
    scheduler: Scheduler<ChildContext> & ProvidesContext<Context, ChildContext>,
    options?: AddOptions<Context>
  ): this;
  update<ChildContext>(
    scheduler: Scheduler<ChildContext>,
    options: AddSchedulerOptions<Context, ChildContext>
  ): this;
  update(
    item: ScheduleItem<Context>,
    options?: AddOptions<Context> | AddSchedulerOptions<Context, any>
  ): this {
    const definition = this.#declarations.units.get(item);

    if (!definition) {
      throw new Error('Unit is not in this scheduler');
    }

    if (this.#declarations.update(definition, options)) {
      this.#markDirty();
    }

    const context = options && 'context' in options ? options.context : undefined;
    const policy = options?.policy;

    if (!sameList(definition.policy, policy) || definition.context !== context) {
      definition.policy = policy;
      definition.context = context;
      definition.run = this.#toRun(item, context, policy);
      this.#relinked = true;
      this.#markStale();
    }

    return this;
  }

  has(item: ScheduleItem<Context>): boolean {
    return this.#declarations.units.has(item);
  }

  run(context: Context): void | Promise<void> {
    if (this.#stale) {
      this.#refresh();
    }

    return this.#schedule.run(context);
  }

  /**
   * Solves whatever changed in this scheduler and the schedulers nested in it,
   * and returns the schedule. With no changes it solves nothing, since the
   * result would be the same.
   */
  build(): Schedule<Context, ScheduleItem<Context>> {
    if (this.#stale) {
      this.#refresh();
    }

    return this.#schedule;
  }

  remove(item: ScheduleItem<Context>): this {
    if (!this.#declarations.remove(item)) {
      return this;
    }

    if (item instanceof Scheduler) {
      this.#children.delete(item);
      item.#parents.delete(this);
    }

    this.#markDirty();
    return this;
  }

  /**
   * Declares a stage: an ordered block of work that runs uninterrupted. Work
   * joins it with the `stage` option, and stages nest the same way. Its before
   * and after constraints apply to the stage as a whole, and its policies to
   * its work as one unit. An array declares a chain of stages: the ordering
   * applies to the chain as a whole, and everything else to each stage in it.
   */
  createStage(idOrIds: SchedulerId | SchedulerId[], options?: StageOptions<Context>): this {
    const ids = toArray(idOrIds);

    this.#declarations.addStages(ids, options);

    if (options?.policy !== undefined) {
      for (const id of ids) {
        this.#stagePolicies.set(id, options.policy);
      }
    }

    this.#markDirty();
    return this;
  }

  /**
   * Replaces a stage's options. It keeps its place in declaration order, so
   * ties do not move, and counts as the newest declaration for cycles. Changing
   * only its policies swaps the stage in without solving again.
   */
  updateStage(id: SchedulerId, options?: StageOptions<Context>): this {
    if (this.#declarations.updateStage(id, options)) {
      this.#markDirty();
    }

    const policy = options?.policy;

    if (!sameList(this.#stagePolicies.get(id), policy)) {
      if (policy === undefined) {
        this.#stagePolicies.delete(id);
      } else {
        this.#stagePolicies.set(id, policy);
      }

      this.#relinked = true;
      this.#markStale();
    }

    return this;
  }

  /**
   * Removes a stage. Work that named it runs outside any stage until a stage
   * of that name is declared again.
   */
  removeStage(id: SchedulerId): this {
    if (this.#declarations.removeStage(id)) {
      this.#stagePolicies.delete(id);
      this.#markDirty();
    }

    return this;
  }

  hasTag(id: SchedulerId): boolean {
    return this.#declarations.isTag(id);
  }

  hasStage(id: SchedulerId): boolean {
    return this.#declarations.isStage(id);
  }

  getRunnable(id: SchedulerId): ScheduleItem<Context> | undefined {
    return this.#declarations.ids.get(id)?.item;
  }

  #markDirty(): void {
    this.#dirty = true;
    this.#markStale();
  }

  #markStale(): void {
    if (this.#stale) {
      return;
    }

    this.#stale = true;

    for (const parent of this.#parents) {
      parent.#markStale();
    }
  }

  // Refreshes the stale schedulers nested in this one, then this one. Each
  // publishes its own schedule. A scheduler shared by two parents is fresh by
  // the time the second one reaches it.
  #refresh(): void {
    for (const child of this.#children) {
      if (child.#stale) {
        child.#refresh();
      }
    }

    if (this.#dirty) {
      this.#declarations.compact();
      this.#order = this.#solver.solve();
      this.#link();
    } else if (this.#relinked) {
      this.#link();
    }

    this.#dirty = false;
    this.#relinked = false;
    this.#stale = false;
  }

  // Publishes a schedule from the last solved order and each unit's run. A
  // stage with policies runs as one runnable, wrapped in them. Any other stage
  // runs inline, at no cost.
  #link(): void {
    const order = this.#order;
    const list = this.#declarations.list;
    const items: ScheduleItem<Context>[] = [];
    const open: { runnables: Runnable<Context>[]; policy: PolicyList<Context> }[] = [];
    let runnables: Runnable<Context>[] = [];
    let stages: SchedulerId[] | undefined;

    for (let i = 0; i < order.length; i++) {
      const entry = order[i];

      if (entry >= 0) {
        const definition = list[entry];

        runnables.push(definition.run);
        items.push(definition.item);
        continue;
      }

      stages ??= [...this.#declarations.stages.keys()];

      const policy = this.#stagePolicies.get(stages[stageOf(entry)]);

      if (policy === undefined) {
        continue;
      }

      if (isStageStart(entry)) {
        open.push({ runnables, policy });
        runnables = [];
      } else {
        const block = new Schedule(runnables);
        const outer = open.pop()!;

        runnables = outer.runnables;
        runnables.push(applyPolicies((context) => block.run(context), outer.policy));
      }
    }

    this.#schedule = new Schedule(runnables, items);
  }

  #assertCanBeAdded(items: ScheduleItem<Context>[]): void {
    if (new Set(items).size !== items.length) {
      throw new Error('A unit can only be added once');
    }

    for (const item of items) {
      if (this.has(item)) {
        throw new Error('Unit already exists in this scheduler');
      }

      if (item instanceof Scheduler && (item === this || item.#contains(this))) {
        throw new Error('A scheduler cannot contain itself');
      }
    }
  }

  #contains(target: Scheduler<any>): boolean {
    for (const child of this.#children) {
      if (child === target || child.#contains(target)) {
        return true;
      }
    }

    return false;
  }

  // A nested scheduler runs as one runnable of its parent. Changes inside it
  // mark the parent stale, so a run refreshes them first, but never cause the
  // parent itself to be solved again. Policies wrap the unit inside any context
  // mapping, so they see the context the unit runs with.
  #toRun(
    item: ScheduleItem<Context>,
    mapContext?: (context: Context) => unknown,
    policy?: PolicyList<any>
  ): Runnable<Context> {
    if (!(item instanceof Scheduler)) {
      return applyPolicies(item, policy);
    }

    const child: Scheduler<any> = item;
    const run = applyPolicies((context) => child.run(context), policy);

    return mapContext ? (context) => run(mapContext(context)) : run;
  }
}
