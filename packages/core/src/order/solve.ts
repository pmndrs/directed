import { warn, warningsEnabled } from '../dev';
import type { Declared, ReadonlyDeclarations } from './declarations';
import { FlatGraph } from './graph';
import type { Ordering, SchedulerId, Target, Targets } from './types';

/**
 * Solves declarations into a sequence of units. Among the units whose
 * constraints are met, the highest priority runs first, then the one declared
 * first. Tags exist when implied by membership or declared as stages, and each
 * spans two marker nodes, a start and an end, placed before the units.
 *
 * A declaration that would close a cycle is refused, and the sequence is what
 * it would be had that declaration never been made. Declarations are accepted
 * in the order they were made, so the one that closes a cycle is the one
 * refused. Buffers are reused across solves.
 */
export class Solver<Unit> {
  readonly #declarations: ReadonlyDeclarations<Unit>;
  readonly #graph = new FlatGraph();
  readonly #tags = new Map<SchedulerId, number>();
  #priorities = new Int32Array(64);
  #firstUnit = 0;

  // Units and stages treated as never declared. Only set while refusing, so
  // an ordinary solve checks for null and nothing more.
  #absent: Uint8Array | null = null;
  readonly #absentStages = new Set<SchedulerId>();

  constructor(declarations: ReadonlyDeclarations<Unit>) {
    this.#declarations = declarations;
  }

  /**
   * Returns the indices of the units that run, in solved order. The view
   * stays valid until the next solve.
   */
  solve(): Int32Array {
    const count = this.#declarations.list.length;

    try {
      let placed = this.#build();

      if (placed !== this.#firstUnit + count) {
        this.#refuse();
        placed = this.#build();

        if (placed !== this.#firstUnit + count) {
          throw new Error('Refusing declarations failed to break every cycle');
        }
      }

      // Tag nodes and refused units are dropped and the rest become unit
      // indices. The write index never passes the read index, so this
      // compacts in place.
      const order = this.#graph.order;
      const firstUnit = this.#firstUnit;
      const absent = this.#absent;
      let length = 0;

      for (let i = 0; i < placed; i++) {
        const unit = order[i] - firstUnit;

        if (unit >= 0 && !(absent !== null && absent[unit])) {
          order[length++] = unit;
        }
      }

      return order.subarray(0, length);
    } finally {
      this.#tags.clear();
      this.#absent = null;
      this.#absentStages.clear();
    }
  }

  // Lays out the graph and sorts it. Returns how many nodes were placed.
  #build(): number {
    const { list, stages } = this.#declarations;
    const graph = this.#graph;
    const absent = this.#absent;

    this.#tags.clear();
    this.#collectTags();

    const firstUnit = this.#tags.size * 2;

    this.#firstUnit = firstUnit;
    graph.reset(firstUnit + list.length);

    for (let node = 0; node < firstUnit; node += 2) {
      graph.addEdge(node, node + 1);
    }

    for (const [id, { options }] of stages) {
      if (absent === null || !this.#absentStages.has(id)) {
        const start = this.#tags.get(id)!;

        this.#addOrdering(start, start + 1, options);
      }
    }

    let ranked = false;

    for (let i = 0; i < list.length; i++) {
      const placement = list[i].placement;

      if (!placement || (absent !== null && absent[i])) {
        continue;
      }

      const node = firstUnit + i;

      if (placement.priority) {
        ranked = true;
      }

      this.#addOrdering(node, node, placement);

      if (Array.isArray(placement.tag)) {
        for (const id of placement.tag) {
          this.#addMembership(node, id);
        }
      } else if (placement.tag !== undefined) {
        this.#addMembership(node, placement.tag);
      }
    }

    return graph.sort(firstUnit, ranked ? this.#rank(firstUnit) : undefined);
  }

  // Replays the declarations in the order they were made and refuses each one
  // that closes a cycle with those accepted before it. A declaration only
  // ever adds edges, so a prefix without a cycle has no shorter prefix with
  // one, and a binary search finds the declaration that closes each cycle.
  // That costs a few solves per refusal, on a path only a cycle takes.
  #refuse(): void {
    const { list, stages } = this.#declarations;
    const replay: { sequence: number; unit: number; stage?: SchedulerId }[] = [];

    for (const [stage, { sequence }] of stages) {
      replay.push({ sequence, unit: -1, stage });
    }

    for (let i = 0; i < list.length; i++) {
      replay.push({ sequence: list[i].sequence, unit: i });
    }

    replay.sort((a, b) => a.sequence - b.sequence);

    const absent = new Uint8Array(list.length);
    const refused = new Uint8Array(replay.length);

    this.#absent = absent;

    // Whether the first `count` declarations, less those refused, are acyclic.
    const acyclic = (count: number): boolean => {
      for (let i = 0; i < replay.length; i++) {
        const present = i < count && !refused[i];
        const { unit, stage } = replay[i];

        if (stage === undefined) {
          absent[unit] = present ? 0 : 1;
        } else if (present) {
          this.#absentStages.delete(stage);
        } else {
          this.#absentStages.add(stage);
        }
      }

      return this.#build() === this.#firstUnit + list.length;
    };

    let accepted = 0;

    while (!acyclic(replay.length)) {
      let low = accepted;
      let high = replay.length;

      while (high - low > 1) {
        const middle = (low + high) >>> 1;

        if (acyclic(middle)) {
          low = middle;
        } else {
          high = middle;
        }
      }

      const { unit, stage } = replay[high - 1];

      refused[high - 1] = 1;
      accepted = high;

      if (warningsEnabled) {
        warn(
          stage === undefined
            ? `${describe(list[unit])} would close a cycle, so it is refused and does not run until the cycle is gone.`
            : `Stage ${String(stage)} would close a cycle, so it is refused until the cycle is gone.`
        );
      }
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
      priorities[firstUnit + i] = list[i].placement?.priority ?? 0;
    }

    return priorities;
  }

  // An absent declaration keeps no tag alive.
  #collectTags(): void {
    const { list, stages } = this.#declarations;
    const absent = this.#absent;

    for (const id of stages.keys()) {
      if (absent === null || !this.#absentStages.has(id)) {
        this.#tags.set(id, this.#tags.size * 2);
      }
    }

    for (let i = 0; i < list.length; i++) {
      if (absent !== null && absent[i]) {
        continue;
      }

      const tag = list[i].placement?.tag;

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
    if (!this.#tags.has(id)) {
      this.#tags.set(id, this.#tags.size * 2);
    }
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

    // An absent unit is treated as never declared.
    if (this.#absent !== null && resolved >= this.#firstUnit) {
      if (this.#absent[resolved - this.#firstUnit]) {
        return;
      }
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
  // finds it. Only an ordinary solve warns, so refusing never repeats them.
  #resolve(target: Target<Unit>, end: boolean): number {
    const quiet = this.#absent !== null || !warningsEnabled;

    if (typeof target !== 'string' && typeof target !== 'symbol') {
      const unit = this.#declarations.units.get(target);

      if (unit) {
        return this.#firstUnit + unit.index;
      }

      if (!quiet) {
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

    if (!quiet) {
      warn(`Dependency ${String(target)} does not exist. Its ordering is skipped until it does.`);
    }

    return -1;
  }
}

function describe(declaration: Declared<unknown>): string {
  const id = declaration.placement?.id;

  if (id !== undefined) {
    return `Unit ${String(id)}`;
  }

  const { item } = declaration;

  return typeof item === 'function' && item.name ? `Unit ${item.name}` : 'A unit';
}
