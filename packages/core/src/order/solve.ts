import { warn, warningsEnabled } from '../dev';
import { FlatGraph } from './graph';
import type { Ordering, Placement, SchedulerId, Target, Targets } from './types';

type Indexed = { readonly index: number };

/** What a scheduler declares. The solver reads it in place and never copies it. */
export interface Declarations<Unit> {
  /** Each unit's placement, in declaration order. A unit's index is its position. */
  readonly list: readonly { readonly options?: Placement<Unit> }[];
  readonly units: ReadonlyMap<Unit, Indexed>;
  readonly ids: ReadonlyMap<SchedulerId, Indexed>;
  readonly stages: ReadonlyMap<SchedulerId, Ordering<Unit> | undefined>;
}

/**
 * Solves declarations into a sequence of units. Among the units whose
 * constraints are met, the highest priority runs first, then the one declared
 * first. Tags exist when implied by membership or declared as stages, and each
 * spans two marker nodes, a start and an end, placed before the units. Buffers
 * are reused across solves.
 */
export class Solver<Unit> {
  readonly #declarations: Declarations<Unit>;
  readonly #graph = new FlatGraph();
  readonly #tags = new Map<SchedulerId, number>();
  #priorities = new Int32Array(64);
  #firstUnit = 0;

  constructor(declarations: Declarations<Unit>) {
    this.#declarations = declarations;
  }

  /**
   * Returns a buffer whose first `list.length` entries are unit indices in
   * solved order. It is overwritten by the next solve. Throws on a cycle.
   */
  solve(): Int32Array {
    const { list, stages } = this.#declarations;
    const graph = this.#graph;

    try {
      this.#collectTags();

      const firstUnit = this.#tags.size * 2;
      const nodeCount = firstUnit + list.length;

      this.#firstUnit = firstUnit;
      graph.reset(nodeCount);

      for (let node = 0; node < firstUnit; node += 2) {
        graph.addEdge(node, node + 1);
      }

      for (const [id, options] of stages) {
        const start = this.#tags.get(id)!;

        this.#addOrdering(start, start + 1, options);
      }

      let ranked = false;

      for (let i = 0; i < list.length; i++) {
        const options = list[i].options;

        if (!options) {
          continue;
        }

        const node = firstUnit + i;

        if (options.priority) {
          ranked = true;
        }

        this.#addOrdering(node, node, options);

        if (Array.isArray(options.tag)) {
          for (const id of options.tag) {
            this.#addMembership(node, id);
          }
        } else if (options.tag !== undefined) {
          this.#addMembership(node, options.tag);
        }
      }

      // Tag nodes are dropped and unit nodes become unit indices. The write
      // index never passes the read index, so this compacts in place.
      const order = graph.sort(firstUnit, ranked ? this.#rank(firstUnit) : undefined);
      let count = 0;

      for (let i = 0; i < nodeCount; i++) {
        const node = order[i];

        if (node >= firstUnit) {
          order[count++] = node - firstUnit;
        }
      }

      return order;
    } finally {
      this.#tags.clear();
    }
  }

  // Priorities by graph node. Only filled when some unit has one, so a solve
  // without priorities never pays for them.
  #rank(firstUnit: number): Int32Array {
    const list = this.#declarations.list;

    if (firstUnit + list.length > this.#priorities.length) {
      this.#priorities = new Int32Array(this.#graph.capacity);
    }

    const priorities = this.#priorities;

    for (let i = 0; i < list.length; i++) {
      priorities[firstUnit + i] = list[i].options?.priority ?? 0;
    }

    return priorities;
  }

  #collectTags(): void {
    const { list, stages } = this.#declarations;

    for (const id of stages.keys()) {
      this.#tags.set(id, this.#tags.size * 2);
    }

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
    if (this.#tags.has(id)) {
      return;
    }

    if (this.#declarations.ids.has(id)) {
      throw new Error(`ID ${String(id)} already exists in the schedule`);
    }

    this.#tags.set(id, this.#tags.size * 2);
  }

  // A unit is a single node, so its start and end are the same. A tag runs
  // from its start node to its end node.
  #addOrdering(start: number, end: number, options?: Ordering<Unit>): void {
    this.#addEdges(options?.before, end, true);
    this.#addEdges(options?.after, start, false);
  }

  #addEdges(targets: Targets<Unit> | undefined, node: number, before: boolean): void {
    if (targets === undefined) {
      return;
    }

    if (!Array.isArray(targets)) {
      this.#addEdge(targets, node, before);
      return;
    }

    for (const target of targets) {
      this.#addEdge(target, node, before);
    }
  }

  #addEdge(target: Target<Unit>, node: number, before: boolean): void {
    const resolved = this.#resolve(target, !before);

    if (resolved === -1) {
      return;
    }

    if (before) {
      this.#graph.addEdge(node, resolved);
    } else {
      this.#graph.addEdge(resolved, node);
    }
  }

  #addMembership(node: number, id: SchedulerId): void {
    const start = this.#tags.get(id)!;

    this.#graph.addEdge(start, node);
    this.#graph.addEdge(node, start + 1);
  }

  // Resolves a target to the node an edge attaches to. For a tag that is its
  // start node, or its end node when `end` is set. A target that does not
  // exist yet resolves to -1, so its ordering is skipped until a later solve
  // finds it.
  #resolve(target: Target<Unit>, end: boolean): number {
    if (typeof target !== 'string' && typeof target !== 'symbol') {
      const unit = this.#declarations.units.get(target);

      if (unit) {
        return this.#firstUnit + unit.index;
      }

      if (warningsEnabled) {
        warn('A dependency is not in this scheduler. Its ordering is skipped until it is.');
      }

      return -1;
    }

    const tag = this.#tags.get(target);

    if (tag !== undefined) {
      return end ? tag + 1 : tag;
    }

    const unit = this.#declarations.ids.get(target);

    if (unit) {
      return this.#firstUnit + unit.index;
    }

    if (warningsEnabled) {
      warn(`Dependency ${String(target)} does not exist. Its ordering is skipped until it does.`);
    }

    return -1;
  }
}
