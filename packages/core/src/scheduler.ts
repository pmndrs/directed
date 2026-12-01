import { warn, warningsEnabled } from './dev';
import { FlatGraph } from './graph';
import { Schedule } from './schedule';
import type {
  AddManyOptions,
  AddOptions,
  AddSchedulerOptions,
  Dependency,
  DependencyList,
  OrderingOptions,
  ProvidesContext,
  Runnable,
  Schedulable,
  ScheduleItem,
  SchedulerId,
} from './types';

type Definition<Context> = {
  runnable: Runnable<Context>;
  item: ScheduleItem<Context>;
  options?: AddOptions<Context>;
  /** Position in insertion order. Its graph node is this offset past the tags. */
  index: number;
};

type StageDefinition<Context> = {
  id: SchedulerId;
  options?: OrderingOptions<Context>;
};

/**
 * The mutable handle work is declared into. Building a scheduler solves its
 * constraints into an immutable `Schedule`, which `run` executes.
 *
 * A scheduler is a complete unit. It can be added to another scheduler, which
 * orders it as a single runnable and never sees inside it.
 */
export class Scheduler<Context = unknown> {
  #schedule = new Schedule<Context>();
  readonly #definitions = new Map<Runnable<Context>, Definition<Context>>();
  // Definitions in insertion order, so solving walks a dense array.
  readonly #list: Definition<Context>[] = [];
  readonly #stageDefinitions = new Map<SchedulerId, StageDefinition<Context>>();
  readonly #ids = new Map<SchedulerId, Definition<Context>>();
  readonly #children = new Map<Scheduler<any>, Definition<Context>>();
  readonly #parents = new Set<Scheduler<any>>();

  // Solve state, reused across builds. Each tag spans two graph nodes, a start
  // and an end, placed before the runnables.
  readonly #graph = new FlatGraph();
  readonly #tagNodes = new Map<SchedulerId, number>();
  #firstRunnable = 0;

  // Dirty means this scheduler has unsolved changes. Stale means it or a
  // scheduler nested in it does. A stale scheduler always has stale ancestors.
  #dirty = false;
  #stale = false;

  get schedule(): Schedule<Context> {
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
    }

    const mapContext = options && 'context' in options ? options.context : undefined;

    for (const item of items) {
      const runnable = this.#toRunnable(item, mapContext);
      const definition: Definition<Context> = {
        runnable,
        item,
        options: this.#copyAddOptions(options),
        index: this.#list.length,
      };

      if (item instanceof Scheduler) {
        this.#children.set(item, definition);
        item.#parents.add(this);
      }

      if (id !== undefined) {
        this.#ids.set(id, definition);
      }

      this.#definitions.set(runnable, definition);
      this.#list.push(definition);
    }

    this.#markDirty();
    return this;
  }

  has(item: ScheduleItem<Context>): boolean {
    return item instanceof Scheduler ? this.#children.has(item) : this.#definitions.has(item);
  }

  run(context: Context): void | Promise<void> {
    if (this.#stale) {
      this.#publish(this.#solveTree(false));
    }

    return this.#schedule.run(context);
  }

  /**
   * Solves this scheduler and every changed scheduler nested in it, then
   * publishes them together. If any of them fails, none are published.
   */
  build(): Schedule<Context> {
    return this.#publish(this.#solveTree(true));
  }

  remove(item: ScheduleItem<Context>): this {
    const definition =
      item instanceof Scheduler ? this.#children.get(item) : this.#definitions.get(item);

    if (!definition) {
      return this;
    }

    this.#definitions.delete(definition.runnable);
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
      this.#stageDefinitions.set(ids[i], {
        id: ids[i],
        options: this.#copyOrderingOptions({
          before: i === ids.length - 1 ? options?.before : undefined,
          after: i === 0 ? options?.after : ids[i - 1],
        }),
      });
    }

    this.#markDirty();
    return this;
  }

  hasTag(id: SchedulerId): boolean {
    if (this.#stageDefinitions.has(id)) {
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
  #solveTree(
    force: boolean,
    solved = new Map<Scheduler<any>, Schedule<any> | null>()
  ): Map<Scheduler<any>, Schedule<any> | null> {
    for (const child of this.#children.keys()) {
      if (child.#stale && !solved.has(child)) {
        child.#solveTree(false, solved);
      }
    }

    if (!solved.has(this)) {
      solved.set(this, force || this.#dirty ? this.#solve() : null);
    }

    return solved;
  }

  #publish(solved: Map<Scheduler<any>, Schedule<any> | null>): Schedule<Context> {
    for (const [scheduler, schedule] of solved) {
      if (schedule) {
        scheduler.#schedule = schedule;
        scheduler.#dirty = false;
      }

      scheduler.#stale = false;
    }

    return this.#schedule;
  }

  #solve(): Schedule<Context> {
    const graph = this.#graph;
    const list = this.#list;

    try {
      this.#collectTags();

      const firstRunnable = this.#tagNodes.size * 2;
      const nodeCount = firstRunnable + list.length;

      this.#firstRunnable = firstRunnable;
      graph.reset(nodeCount);

      for (let node = 0; node < firstRunnable; node += 2) {
        graph.addEdge(node, node + 1);
      }

      for (const { id, options } of this.#stageDefinitions.values()) {
        const start = this.#tagNodes.get(id)!;

        this.#addOrdering(start, start + 1, options);
      }

      for (let i = 0; i < list.length; i++) {
        const options = list[i].options;

        if (!options) {
          continue;
        }

        const node = firstRunnable + i;

        this.#addOrdering(node, node, options);

        if (Array.isArray(options.tag)) {
          for (const id of options.tag) {
            this.#addMembership(node, id);
          }
        } else if (options.tag !== undefined) {
          this.#addMembership(node, options.tag);
        }
      }

      const order = graph.sort();
      const runnables: Runnable<Context>[] = [];
      const items: ScheduleItem<Context>[] = [];

      for (let i = 0; i < nodeCount; i++) {
        const node = order[i];

        if (node >= firstRunnable) {
          const definition = list[node - firstRunnable];

          runnables.push(definition.runnable);
          items.push(definition.item);
        }
      }

      return new Schedule(runnables, items);
    } finally {
      this.#tagNodes.clear();
    }
  }

  // Tags exist when implied by membership or declared as stages. Dependency
  // references never create tags.
  #collectTags(): void {
    for (const id of this.#stageDefinitions.keys()) {
      this.#tagNodes.set(id, this.#tagNodes.size * 2);
    }

    const list = this.#list;

    for (let i = 0; i < list.length; i++) {
      const tag = list[i].options?.tag;

      if (Array.isArray(tag)) {
        for (const id of tag) {
          this.#collectTag(id);
        }
      } else if (tag !== undefined) {
        this.#collectTag(tag);
      }
    }
  }

  #collectTag(id: SchedulerId): void {
    if (this.#tagNodes.has(id)) {
      return;
    }

    if (this.#ids.has(id)) {
      throw new Error(`ID ${String(id)} already exists in the schedule`);
    }

    this.#tagNodes.set(id, this.#tagNodes.size * 2);
  }

  // A runnable is a single node, so its start and end are the same. A tag
  // runs from its start node to its end node.
  #addOrdering(start: number, end: number, options?: OrderingOptions<Context>): void {
    this.#addEdges(options?.before, end, true);
    this.#addEdges(options?.after, start, false);
  }

  #addEdges(dependencies: DependencyList<Context> | undefined, node: number, before: boolean): void {
    if (dependencies === undefined) {
      return;
    }

    if (!Array.isArray(dependencies)) {
      this.#addEdge(dependencies, node, before);
      return;
    }

    for (const dependency of dependencies) {
      this.#addEdge(dependency, node, before);
    }
  }

  #addEdge(dependency: Dependency<Context>, node: number, before: boolean): void {
    const target = this.#resolve(dependency, !before);

    if (target === -1) {
      return;
    }

    if (before) {
      this.#graph.addEdge(node, target);
    } else {
      this.#graph.addEdge(target, node);
    }
  }

  #addMembership(node: number, id: SchedulerId): void {
    const start = this.#tagNodes.get(id)!;

    this.#graph.addEdge(start, node);
    this.#graph.addEdge(node, start + 1);
  }

  // Resolves a dependency to the node an edge should attach to. For a tag that
  // is its start node, or its end node when `end` is set. A dependency with no
  // target yet resolves to -1, so its ordering is skipped until a later build
  // finds the target.
  #resolve(dependency: Dependency<Context>, end: boolean): number {
    if (typeof dependency === 'function') {
      const definition = this.#definitions.get(dependency);

      if (definition) {
        return this.#firstRunnable + definition.index;
      }

      if (warningsEnabled) {
        warn('A runnable dependency is not in this scheduler. Its ordering is skipped until it is.');
      }

      return -1;
    }

    if (dependency instanceof Scheduler) {
      const definition = this.#children.get(dependency);

      if (definition) {
        return this.#firstRunnable + definition.index;
      }

      if (warningsEnabled) {
        warn('A scheduler dependency is not in this scheduler. Its ordering is skipped until it is.');
      }

      return -1;
    }

    const tag = this.#tagNodes.get(dependency);

    if (tag !== undefined) {
      return end ? tag + 1 : tag;
    }

    const definition = this.#ids.get(dependency);

    if (definition) {
      return this.#firstRunnable + definition.index;
    }

    if (warningsEnabled) {
      warn(`Dependency ${String(dependency)} does not exist. Its ordering is skipped until it does.`);
    }

    return -1;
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
    for (const child of this.#children.keys()) {
      if (child === target || child.#contains(target)) {
        return true;
      }
    }

    return false;
  }

  // A nested scheduler runs as one runnable of its parent. Changes inside it
  // mark the parent stale, so a run solves them first, but never cause the
  // parent itself to be solved again.
  #toRunnable(
    item: ScheduleItem<Context>,
    mapContext?: (context: Context) => unknown
  ): Runnable<Context> {
    if (!(item instanceof Scheduler)) {
      return item;
    }

    const child: Scheduler<any> = item;

    return mapContext ? (context) => child.run(mapContext(context)) : (context) => child.run(context);
  }

  #assertIdAvailable(id: SchedulerId): void {
    if (this.#ids.has(id) || this.#stageDefinitions.has(id)) {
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
