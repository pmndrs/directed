import { warn, warningsEnabled } from '../dev';
import { FlatGraph } from './graph';
import type { Ordering, Placement, SchedulerId, Target, Targets } from './types';

type Indexed = { readonly index: number };

/** A declared unit. `sequence` orders every declaration, units and stages alike. */
export interface UnitDeclaration<Unit> {
  readonly item: Unit;
  readonly options?: Placement<Unit> & { id?: SchedulerId };
  readonly sequence: number;
}

export interface StageDeclaration<Unit> {
  readonly options?: Ordering<Unit>;
  readonly sequence: number;
}

/** What a scheduler declares. The solver reads it in place and never copies it. */
export interface Declarations<Unit> {
  /** Units in declaration order. A unit's index is its position. */
  readonly list: readonly UnitDeclaration<Unit>[];
  readonly units: ReadonlyMap<Unit, Indexed>;
  readonly ids: ReadonlyMap<SchedulerId, Indexed>;
  readonly stages: ReadonlyMap<SchedulerId, StageDeclaration<Unit>>;
}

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
  readonly #declarations: Declarations<Unit>;
  readonly #graph = new FlatGraph();
  readonly #tags = new Map<SchedulerId, number>();
  #priorities = new Int32Array(64);
  #firstUnit = 0;

  // Where each declaration's edges start in the graph's edge list, so a failed
  // sort can trace every edge back to the declaration that made it.
  #unitEdges = new Int32Array(64);
  readonly #stageEdges: number[] = [];

  // Refusals apply only while solving again after a failed sort.
  #refusing = false;
  #refusedUnits = new Uint8Array(0);
  readonly #refusedStages = new Set<SchedulerId>();

  constructor(declarations: Declarations<Unit>) {
    this.#declarations = declarations;
  }

  /**
   * Returns the indices of the units that run, in solved order. The view is
   * overwritten by the next solve.
   */
  solve(): Int32Array {
    const { list } = this.#declarations;

    try {
      let placed = this.#build();

      if (placed !== this.#firstUnit + list.length) {
        this.#refuse(placed);
        this.#refusing = true;
        placed = this.#build();

        if (placed !== this.#firstUnit + list.length) {
          throw new Error('Refusing declarations failed to break every cycle');
        }
      }

      // Tag nodes and refused units are dropped and the rest become unit
      // indices. The write index never passes the read index, so this
      // compacts in place.
      const order = this.#graph.order;
      const firstUnit = this.#firstUnit;
      let count = 0;

      for (let i = 0; i < placed; i++) {
        const unit = order[i] - firstUnit;

        if (unit >= 0 && !(this.#refusing && this.#refusedUnits[unit])) {
          order[count++] = unit;
        }
      }

      return order.subarray(0, count);
    } finally {
      this.#tags.clear();
      this.#refusing = false;
      this.#refusedStages.clear();
    }
  }

  // Lays out the graph and sorts it. Returns how many nodes were placed.
  #build(): number {
    const { list, stages } = this.#declarations;
    const graph = this.#graph;
    const refusing = this.#refusing;

    this.#tags.clear();
    this.#collectTags();

    const firstUnit = this.#tags.size * 2;
    const nodeCount = firstUnit + list.length;

    this.#firstUnit = firstUnit;
    graph.reset(nodeCount);

    if (list.length > this.#unitEdges.length) {
      this.#unitEdges = new Int32Array(graph.capacity);
    }

    for (let node = 0; node < firstUnit; node += 2) {
      graph.addEdge(node, node + 1);
    }

    this.#stageEdges.length = 0;

    for (const [id, { options }] of stages) {
      this.#stageEdges.push(graph.edgeCount);

      if (refusing && this.#refusedStages.has(id)) {
        continue;
      }

      const start = this.#tags.get(id)!;

      this.#addOrdering(start, start + 1, options);
    }

    let ranked = false;

    for (let i = 0; i < list.length; i++) {
      const options = list[i].options;

      if (!options || (refusing && this.#refusedUnits[i])) {
        continue;
      }

      // Only units with options make edges, so only they record where theirs
      // start.
      this.#unitEdges[i] = graph.edgeCount;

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

    return graph.sort(firstUnit, ranked ? this.#rank(firstUnit) : undefined);
  }

  // Replays the declarations in the order they were made, accepting each one
  // whose edges keep the graph acyclic and refusing the rest. An edge needs
  // the declaration that made it, every unit it touches, and every tag it
  // touches to exist, so it joins the graph once the last of those is
  // accepted. Only runs after a failed sort, so it favors clarity over speed.
  #refuse(placed: number): void {
    const { list, stages } = this.#declarations;
    const graph = this.#graph;
    const firstUnit = this.#firstUnit;
    const nodeCount = firstUnit + list.length;
    const edgeCount = graph.edgeCount;
    const tagIds = [...this.#tags.keys()];
    const tagIndex = new Map(tagIds.map((id, index) => [id, index]));

    // A node the failed sort placed is on no cycle, so an edge touching one
    // can never close a cycle.
    const safe = new Uint8Array(nodeCount);

    for (let i = 0; i < placed; i++) {
      safe[graph.order[i]] = 1;
    }

    // Every declaration with the edges it made and the tags it keeps alive, in
    // the order it was made. Edges made by no declaration join a tag's start
    // to its end and are always kept.
    type Declaration = {
      sequence: number;
      unit: number;
      stage?: SchedulerId;
      edges: number[];
      tags: number[];
    };
    const declarations: Declaration[] = [];
    const stageIds = [...stages.keys()];

    // A unit's edges end where the next unit with options starts. A unit
    // without options made none.
    const unitEdgesEnd = new Int32Array(list.length);
    let next = edgeCount;

    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].options) {
        unitEdgesEnd[i] = next;
        next = this.#unitEdges[i];
      }
    }

    const stageEdgesEnd = next;

    for (let s = 0; s < stageIds.length; s++) {
      const end = s + 1 < stageIds.length ? this.#stageEdges[s + 1] : stageEdgesEnd;

      declarations.push({
        sequence: stages.get(stageIds[s])!.sequence,
        unit: -1,
        stage: stageIds[s],
        edges: range(this.#stageEdges[s], end),
        tags: [tagIndex.get(stageIds[s])!],
      });
    }

    for (let i = 0; i < list.length; i++) {
      declarations.push({
        sequence: list[i].sequence,
        unit: i,
        edges: list[i].options ? range(this.#unitEdges[i], unitEdgesEnd[i]) : [],
        tags: toArray(list[i].options?.tag).map((id) => tagIndex.get(id)!),
      });
    }

    declarations.sort((a, b) => a.sequence - b.sequence);

    const owners = new Int32Array(edgeCount).fill(-1);
    const position = new Int32Array(list.length);

    for (let d = 0; d < declarations.length; d++) {
      for (const edge of declarations[d].edges) {
        owners[edge] = d;
      }

      if (declarations[d].unit >= 0) {
        position[declarations[d].unit] = d;
      }
    }

    // What each edge needs, and which edges wait on each declaration and tag.
    const needs: { declarations: number[]; tags: number[] }[] = [];
    const waitingOnDeclaration: number[][] = declarations.map(() => []);
    const waitingOnTag: number[][] = tagIds.map(() => []);
    const adjacency: number[][] = Array.from({ length: nodeCount }, () => []);

    for (let edge = 0; edge < edgeCount; edge++) {
      const from = graph.edgeFrom(edge);
      const to = graph.edgeTo(edge);
      const need = { declarations: [] as number[], tags: [] as number[] };

      needs.push(need);

      if (owners[edge] === -1) {
        adjacency[from].push(to);
        continue;
      }

      need.declarations.push(owners[edge]);

      for (const node of [from, to]) {
        if (node >= firstUnit) {
          need.declarations.push(position[node - firstUnit]);
        } else {
          need.tags.push(node >> 1);
        }
      }

      for (const d of need.declarations) {
        waitingOnDeclaration[d].push(edge);
      }

      for (const t of need.tags) {
        waitingOnTag[t].push(edge);
      }
    }

    const accepted = new Uint8Array(declarations.length);
    const alive = new Int32Array(tagIds.length);
    const added = new Uint8Array(edgeCount);
    const seen = new Int32Array(edgeCount);
    const visited = new Int32Array(nodeCount);
    let stamp = 0;

    const ready = (edge: number) =>
      needs[edge].declarations.every((d) => accepted[d]) &&
      needs[edge].tags.every((t) => alive[t] > 0);

    this.#refusedUnits = new Uint8Array(list.length);

    for (let d = 0; d < declarations.length; d++) {
      const declaration = declarations[d];

      accepted[d] = 1;

      const waiting = [...waitingOnDeclaration[d]];

      for (const t of declaration.tags) {
        if (alive[t]++ === 0) {
          waiting.push(...waitingOnTag[t]);
        }
      }

      const edges: number[] = [];

      stamp++;

      for (const edge of waiting) {
        if (seen[edge] !== stamp && !added[edge] && ready(edge)) {
          seen[edge] = stamp;
          edges.push(edge);
          adjacency[graph.edgeFrom(edge)].push(graph.edgeTo(edge));
        }
      }

      // The accepted graph has no cycle, so any new cycle runs through a new
      // edge and leads from its target back to its source.
      const closesCycle = edges.some((edge) => {
        const from = graph.edgeFrom(edge);
        const to = graph.edgeTo(edge);

        return !safe[from] && !safe[to] && reaches(adjacency, to, from, visited, ++stamp);
      });

      if (!closesCycle) {
        for (const edge of edges) {
          added[edge] = 1;
        }

        continue;
      }

      for (let e = edges.length - 1; e >= 0; e--) {
        adjacency[graph.edgeFrom(edges[e])].pop();
      }

      accepted[d] = 0;

      for (const t of declaration.tags) {
        alive[t]--;
      }

      if (declaration.stage !== undefined) {
        this.#refusedStages.add(declaration.stage);
      } else {
        this.#refusedUnits[declaration.unit] = 1;
      }

      if (warningsEnabled) {
        warn(
          declaration.stage !== undefined
            ? `Stage ${String(declaration.stage)} would close a cycle, so it is refused until the cycle is gone.`
            : `${describe(list[declaration.unit])} would close a cycle, so it is refused and does not run until the cycle is gone.`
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
      priorities[firstUnit + i] = list[i].options?.priority ?? 0;
    }

    return priorities;
  }

  // A refused declaration keeps no tag alive.
  #collectTags(): void {
    const { list, stages } = this.#declarations;
    const refusing = this.#refusing;

    for (const id of stages.keys()) {
      if (!(refusing && this.#refusedStages.has(id))) {
        this.#tags.set(id, this.#tags.size * 2);
      }
    }

    for (let i = 0; i < list.length; i++) {
      if (refusing && this.#refusedUnits[i]) {
        continue;
      }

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

    // A refused unit is treated as never declared.
    if (this.#refusing && resolved >= this.#firstUnit) {
      if (this.#refusedUnits[resolved - this.#firstUnit]) {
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
  // finds it. Warnings come from the first pass only, so a solve that refuses
  // something does not repeat them.
  #resolve(target: Target<Unit>, end: boolean): number {
    const quiet = this.#refusing || !warningsEnabled;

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

function toArray<T>(value: T | T[] | undefined): T[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

function range(start: number, end: number): number[] {
  const values: number[] = [];

  for (let i = start; i < end; i++) {
    values.push(i);
  }

  return values;
}

// Depth first search, true when `from` reaches `to`. `visited` holds the stamp
// of the last search to reach each node, so it never needs clearing.
function reaches(
  adjacency: number[][],
  from: number,
  to: number,
  visited: Int32Array,
  stamp: number
): boolean {
  const stack = [from];

  visited[from] = stamp;

  while (stack.length > 0) {
    const node = stack.pop()!;

    if (node === to) {
      return true;
    }

    for (const next of adjacency[node]) {
      if (visited[next] !== stamp) {
        visited[next] = stamp;
        stack.push(next);
      }
    }
  }

  return false;
}

function describe(declaration: UnitDeclaration<unknown>): string {
  const id = declaration.options?.id;

  if (id !== undefined) {
    return `Unit ${String(id)}`;
  }

  const { item } = declaration;

  return typeof item === 'function' && item.name ? `Unit ${item.name}` : 'A unit';
}
