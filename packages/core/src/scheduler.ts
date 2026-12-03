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
  options?: AddOptions<Context>;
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

  // Dirty means this scheduler has unsolved changes. Stale means it or a
  // scheduler nested in it does. A stale scheduler always has stale ancestors.
  #dirty = false;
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

    const id = options && 'id' in options ? options.id : undefined;

    if (id !== undefined) {
      this.#assertIdAvailable(id);

      if (this.hasTag(id)) {
        throw new Error(`ID ${String(id)} is already a tag`);
      }
    }

    for (const tag of toArray(options?.tag)) {
      if (this.#ids.has(tag) || tag === id) {
        throw new Error(`Tag ${String(tag)} is already an ID`);
      }
    }

    if (warningsEnabled && options?.priority !== undefined && !Number.isInteger(options.priority)) {
      warn(`Priority ${options.priority} is not an integer. It is truncated to one.`);
    }

    const mapContext = options && 'context' in options ? options.context : undefined;

    for (const item of items) {
      const definition: Definition<Context> = {
        item,
        run: this.#toRun(item, mapContext, options?.policy),
        options: this.#copyAddOptions(options),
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
    if (this.#stages.has(id)) {
      return true;
    }

    for (const { options } of this.#list) {
      const tag = options?.tag;

      if (tag === id || (Array.isArray(tag) && tag.includes(id))) {
        return true;
      }
    }

    return false;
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
      solved.set(this, force || this.#dirty ? this.#solve() : null);
    }

    return solved;
  }

  #publish(solved: Solved): Schedule<Context, ScheduleItem<Context>> {
    for (const [scheduler, schedule] of solved) {
      if (schedule) {
        scheduler.#schedule = schedule;
        scheduler.#dirty = false;
      }

      scheduler.#stale = false;
    }

    return this.#schedule;
  }

  #solve(): Schedule<Context, ScheduleItem<Context>> {
    const order = this.#solver.solve();
    const list = this.#list;
    const runnables: Runnable<Context>[] = [];
    const items: ScheduleItem<Context>[] = [];

    for (let i = 0; i < order.length; i++) {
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
