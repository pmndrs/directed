import { warn, warningsEnabled } from './dev';
import { Schedule } from './execution/schedule';
import type { Runnable } from './execution/types';
import { Solver } from './order/solve';
import type { SchedulerId } from './order/types';
import { applyPolicies } from './policy/apply';
import type { PolicyList } from './policy/types';
import type {
  AddManyOptions,
  AddOptions,
  AddSchedulerOptions,
  OrderingOptions,
  ProvidesContext,
  Schedulable,
  ScheduleItem,
} from './types';

type Definition<Context> = {
  item: ScheduleItem<Context>;
  /** What the schedule executes. The item, wrapped in its policies. */
  run: Runnable<Context>;
  /** Where the unit sits. A copy of its id, tags, ordering and priority. */
  options?: AddOptions<Context>;
  policy?: PolicyList<any>;
  context?: (context: Context) => unknown;
  /** Position in declaration order. */
  index: number;
  /** When it was declared, relative to every unit and stage. */
  sequence: number;
};

type Solved = Map<Scheduler<any>, Schedule<any, ScheduleItem<any>> | null>;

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
  readonly #definitions = new Map<ScheduleItem<Context>, Definition<Context>>();
  // Definitions in declaration order, so solving walks a dense array.
  readonly #list: Definition<Context>[] = [];
  readonly #stages = new Map<SchedulerId, { options?: OrderingOptions<Context>; sequence: number }>();
  readonly #ids = new Map<SchedulerId, Definition<Context>>();
  readonly #children = new Set<Scheduler<any>>();
  readonly #parents = new Set<Scheduler<any>>();
  readonly #solver = new Solver<ScheduleItem<Context>>({
    list: this.#list,
    units: this.#definitions,
    ids: this.#ids,
    stages: this.#stages,
  });

  #sequence = 0;
  // The last solved order, as indices into the list. The buffer is reused, so
  // a solve allocates no typed array to keep it.
  #order = new Int32Array(64);
  #orderLength = 0;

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
      throw new Error('An ID cannot be assigned to multiple runnables');
    }

    this.#assertCanBeAdded(items);
    this.#assertPlacement(options);

    const id = options && 'id' in options ? options.id : undefined;
    const context = options && 'context' in options ? options.context : undefined;
    const policy = options?.policy;

    for (const item of items) {
      const definition: Definition<Context> = {
        item,
        run: this.#toRun(item, context, policy),
        options: this.#copyAddOptions(options),
        policy,
        context,
        index: this.#list.length,
        sequence: this.#sequence++,
      };

      if (item instanceof Scheduler) {
        this.#children.add(item);
        item.#parents.add(this);
      }

      if (id !== undefined) {
        this.#ids.set(id, definition);
      }

      this.#definitions.set(item, definition);
      this.#list.push(definition);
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
    const definition = this.#definitions.get(item);

    if (!definition) {
      throw new Error('Runnable is not in this schedule');
    }

    this.#assertPlacement(options, definition);

    const placement = this.#copyAddOptions(options);

    if (!samePlacement(definition.options, placement)) {
      const previousId = definition.options?.id;

      if (previousId !== placement?.id) {
        if (previousId !== undefined) {
          this.#ids.delete(previousId);
        }

        if (placement?.id !== undefined) {
          this.#ids.set(placement.id, definition);
        }
      }

      definition.options = placement;
      definition.sequence = this.#sequence++;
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
    return this.#definitions.has(item);
  }

  run(context: Context): void | Promise<void> {
    if (this.#stale) {
      this.#publish(this.#solveTree(false));
    }

    return this.#schedule.run(context);
  }

  /**
   * Solves this scheduler and every changed scheduler nested in it, then
   * publishes them together.
   */
  build(): Schedule<Context, ScheduleItem<Context>> {
    return this.#publish(this.#solveTree(true));
  }

  remove(item: ScheduleItem<Context>): this {
    const definition = this.#definitions.get(item);

    if (!definition) {
      return this;
    }

    this.#definitions.delete(item);
    this.#list.splice(definition.index, 1);

    for (let i = definition.index; i < this.#list.length; i++) {
      this.#list[i].index = i;
    }

    if (item instanceof Scheduler) {
      this.#children.delete(item);
      item.#parents.delete(this);
    }

    for (const [id, registered] of this.#ids) {
      if (registered === definition) {
        this.#ids.delete(id);
      }
    }

    this.#markDirty();
    return this;
  }

  /**
   * Declares a stage. A stage is a tag with declared ordering: its before and
   * after constraints apply to every member, including members added later.
   * An array declares a linear chain of stages, with the options applying to
   * the chain as a whole.
   */
  createStage(idOrIds: SchedulerId | SchedulerId[], options?: OrderingOptions<Context>): this {
    const ids = Array.isArray(idOrIds) ? idOrIds : [idOrIds];

    if (new Set(ids).size !== ids.length) {
      throw new Error('A stage can only be created once');
    }

    for (const id of ids) {
      this.#assertIdAvailable(id);
    }

    for (let i = 0; i < ids.length; i++) {
      this.#stages.set(ids[i], {
        options: this.#copyOrderingOptions({
          before: i === ids.length - 1 ? options?.before : undefined,
          after: i === 0 ? options?.after : ids[i - 1],
        }),
        sequence: this.#sequence++,
      });
    }

    this.#markDirty();
    return this;
  }

  hasTag(id: SchedulerId): boolean {
    return this.#isTag(id);
  }

  getRunnable(id: SchedulerId): ScheduleItem<Context> | undefined {
    return this.#ids.get(id)?.item;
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

  // Visits this scheduler and its stale descendants, solving each that has
  // changes. A null entry was visited and found unchanged.
  #solveTree(force: boolean, solved: Solved = new Map()): Solved {
    for (const child of this.#children) {
      if (child.#stale && !solved.has(child)) {
        child.#solveTree(false, solved);
      }
    }

    if (!solved.has(this)) {
      solved.set(this, force || this.#dirty ? this.#solve() : this.#relinked ? this.#link() : null);
    }

    return solved;
  }

  #publish(solved: Solved): Schedule<Context, ScheduleItem<Context>> {
    for (const [scheduler, schedule] of solved) {
      if (schedule) {
        scheduler.#schedule = schedule;
        scheduler.#dirty = false;
        scheduler.#relinked = false;
      }

      scheduler.#stale = false;
    }

    return this.#schedule;
  }

  #solve(): Schedule<Context, ScheduleItem<Context>> {
    const order = this.#solver.solve();

    if (order.length > this.#order.length) {
      this.#order = new Int32Array(Math.max(order.length, this.#order.length * 2));
    }

    this.#order.set(order);
    this.#orderLength = order.length;
    return this.#link();
  }

  // Builds a schedule from the last solved order and each unit's current run.
  #link(): Schedule<Context, ScheduleItem<Context>> {
    const order = this.#order;
    const list = this.#list;
    const runnables: Runnable<Context>[] = [];
    const items: ScheduleItem<Context>[] = [];

    for (let i = 0; i < this.#orderLength; i++) {
      const definition = list[order[i]];

      runnables.push(definition.run);
      items.push(definition.item);
    }

    return new Schedule(runnables, items);
  }

  #assertCanBeAdded(items: ScheduleItem<Context>[]): void {
    if (new Set(items).size !== items.length) {
      throw new Error('A runnable can only be added once');
    }

    for (const item of items) {
      if (this.has(item)) {
        throw new Error('Runnable already exists in schedule');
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
  // mark the parent stale, so a run solves them first, but never cause the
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

  // Checks that an id and tags collide neither with each other nor with what
  // is declared. When updating, `self` is the unit whose id and tags are being
  // replaced, so its own are not collisions.
  #assertPlacement(
    options: AddOptions<Context> | AddManyOptions<Context> | undefined,
    self?: Definition<Context>
  ): void {
    const id = options && 'id' in options ? options.id : undefined;

    if (id !== undefined) {
      const owner = this.#ids.get(id);

      if ((owner && owner !== self) || this.#stages.has(id)) {
        throw new Error(`ID ${String(id)} already exists in the schedule`);
      }

      if (this.#isTag(id, self)) {
        throw new Error(`ID ${String(id)} is already a tag`);
      }
    }

    for (const tag of toArray(options?.tag)) {
      const owner = this.#ids.get(tag);

      if ((owner && owner !== self) || tag === id) {
        throw new Error(`Tag ${String(tag)} is already an ID`);
      }
    }

    if (warningsEnabled && options?.priority !== undefined && !Number.isInteger(options.priority)) {
      warn(`Priority ${options.priority} is not an integer. It is truncated to one.`);
    }
  }

  #isTag(id: SchedulerId, except?: Definition<Context>): boolean {
    if (this.#stages.has(id)) {
      return true;
    }

    for (const definition of this.#list) {
      if (definition !== except && toArray(definition.options?.tag).includes(id)) {
        return true;
      }
    }

    return false;
  }

  #assertIdAvailable(id: SchedulerId): void {
    if (this.#ids.has(id) || this.#stages.has(id)) {
      throw new Error(`ID ${String(id)} already exists in the schedule`);
    }
  }

  #copyAddOptions(
    options?: AddOptions<Context> | AddManyOptions<Context>
  ): AddOptions<Context> | undefined {
    if (!options) {
      return undefined;
    }

    return {
      ...this.#copyOrderingOptions(options),
      ...('id' in options ? { id: options.id } : {}),
      tag: Array.isArray(options.tag) ? [...options.tag] : options.tag,
      priority: options.priority,
    };
  }

  #copyOrderingOptions(options?: OrderingOptions<Context>): OrderingOptions<Context> | undefined {
    if (!options) {
      return undefined;
    }

    return {
      before: Array.isArray(options.before) ? [...options.before] : options.before,
      after: Array.isArray(options.after) ? [...options.after] : options.after,
    };
  }
}

function toArray<T>(value: T | T[] | undefined): T[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

function sameList<T>(a: T | T[] | undefined, b: T | T[] | undefined): boolean {
  const left = toArray(a);
  const right = toArray(b);

  return left.length === right.length && left.every((value, i) => value === right[i]);
}

function samePlacement<Context>(a?: AddOptions<Context>, b?: AddOptions<Context>): boolean {
  return (
    a?.id === b?.id &&
    a?.priority === b?.priority &&
    sameList(a?.tag, b?.tag) &&
    sameList(a?.before, b?.before) &&
    sameList(a?.after, b?.after)
  );
}
