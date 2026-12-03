import { warn, warningsEnabled } from '../dev';
import { toArray } from '../list';
import type { Change, Declared, DeclaredStage, ReadonlyDeclarations } from './declarations';
import { FlatGraph } from './graph';
import type { Ordering, SchedulerId, Target, Targets } from './types';

/**
 * A solved order lists each unit by its index, and wraps the work of each stage
 * in two markers, so the stage's span is explicit. A stage is numbered by its
 * place in declaration order.
 */
export function stageStart(stage: number): number {
  return -2 * stage - 1;
}

export function stageEnd(stage: number): number {
  return -2 * stage - 2;
}

/** The stage a marker belongs to. */
export function stageOf(entry: number): number {
  return (-entry - 1) >> 1;
}

export function isStageStart(entry: number): boolean {
  return ((-entry - 1) & 1) === 0;
}

/** Solved work: a unit, or a stage whose own work is solved at its level. */
type Solved<Unit> = Declared<Unit> | DeclaredStage<Unit>;

/** The stages and units a scoped solve covers, each in declaration order. */
interface Scope<Unit> {
  stages: (readonly [SchedulerId, DeclaredStage<Unit>])[];
  units: Declared<Unit>[];
}

/**
 * Solves declarations into an order. Stages run uninterrupted: once a stage
 * starts, nothing outside it runs until it ends. So a constraint that crosses
 * a stage's edge binds the stage as a whole, and each stage orders only its
 * own work. Among the work whose constraints are met, the highest priority
 * runs first, then the work declared first.
 *
 * Tags are open labels. Ordering against a tag binds every member, wherever
 * its members are.
 *
 * A declaration that would close a cycle is refused, and the order is what it
 * would be had that declaration never been made. Declarations are accepted in
 * the order they were made, so the one that closes a cycle is the one refused.
 *
 * Solving is incremental. Each solved level is kept, and when what changed
 * lies within one stage, only that stage's levels are solved again. Buffers
 * are reused across solves.
 */
export class Solver<Unit> {
  readonly #declarations: ReadonlyDeclarations<Unit>;
  readonly #graph = new FlatGraph();

  // The units being solved, each stamped with this solve and its index here,
  // so a target outside them resolves to nothing.
  #list: readonly Declared<Unit>[] = [];
  #stamp = 0;
  // A full solve covers every unit, so a unit's index already says where it
  // is. Only a scoped solve stamps the units it covers.
  #scoped = false;
  #quiet = false;

  // Each level's solved work, by its stage, or null for the scheduler's own
  // level. Kept between solves so a change within one stage solves only it.
  #cache: Map<DeclaredStage<Unit> | null, Solved<Unit>[]> | null = null;

  // Nodes are a start and an end marker per tag, then stages, then units.
  // Levels are the scheduler itself, then one per stage, in stage order. With
  // no stages there is one level, and its nodes are numbered as they sort.
  #units = 0;
  #firstStage = 0;
  #firstUnit = 0;
  #single = true;
  #stageList: DeclaredStage<Unit>[] = [];
  readonly #stageIndex = new Map<SchedulerId, number>();
  readonly #tags = new Map<SchedulerId, number>();

  // Levels of tags, stages and units, -1 for those treated as never declared.
  #tagLevel = new Int32Array(16);
  #stageLevel = new Int32Array(16);
  #unitLevel = new Int32Array(64);
  #depth = new Int32Array(16);
  #ranked = false;

  // With stages, edges are collected as from, to and level triples, then each
  // level sorts its own nodes: markers first, then work in declaration order.
  #edges = new Int32Array(192);
  #edgeCount = 0;
  #levelStart = new Int32Array(17);
  #levelMarkers = new Int32Array(16);
  #cursor = new Int32Array(16);
  #levelNodes = new Int32Array(64);
  #local = new Int32Array(64);
  #levelOrder = new Int32Array(64);
  #edgeStart = new Int32Array(17);
  #edgeOrder = new Int32Array(64);

  #priorities = new Int32Array(64);
  #solved: Int32Array = new Int32Array(0);
  #output = new Int32Array(64);
  #stack = new Int32Array(32);

  // Units and stages treated as never declared. Only set while refusing, so
  // an ordinary solve checks for null and nothing more.
  #absent: Uint8Array | null = null;
  readonly #absentStages = new Set<SchedulerId>();

  constructor(declarations: ReadonlyDeclarations<Unit>) {
    this.#declarations = declarations;
  }

  /**
   * Returns the solved order: unit indices, with stage markers around each
   * stage's work. The view stays valid until the next solve.
   */
  solve(): Int32Array {
    const changes = this.#declarations.takeChanges();

    try {
      if (this.#cache !== null && !changes.stages) {
        const scope = this.#scopeOf(changes.units);

        if (scope !== undefined && this.#solveScope(scope)) {
          return this.#expandCache();
        }
      }

      return this.#solveAll();
    } finally {
      this.#tags.clear();
      this.#absent = null;
      this.#absentStages.clear();
      this.#quiet = false;
    }
  }

  // Solves everything, refusing whatever would close a cycle.
  #solveAll(): Int32Array {
    const { list, stages } = this.#declarations;
    let refused = false;

    this.#cache = null;

    if (!this.#build(list, stages)) {
      this.#refuse();
      refused = true;

      if (!this.#build(list, stages)) {
        throw new Error('Refusing declarations failed to break every cycle');
      }
    }

    if (this.#single) {
      return this.#compact();
    }

    // A refusal depends on everything declared, so only a clean solve is kept.
    if (!refused) {
      this.#keepLevels(true);
    }

    // Expanding may grow the output, so read it only after.
    const length = this.#expand();

    return this.#output.subarray(0, length);
  }

  // Solves only the levels of one stage and the stages inside it, keeping the
  // rest. Returns false when that cannot stand in for a full solve.
  #solveScope(scope: Scope<Unit>): boolean {
    this.#quiet = true;

    // A tag's level depends on all its members, which may lie outside.
    if (!this.#build(scope.units, scope.stages) || this.#tags.size > 0) {
      return false;
    }

    this.#keepLevels(false);
    return true;
  }

  // The stage that holds everything a change can affect: where the changed
  // units were and are, what they name, and what names them. Only that
  // stage's levels need solving again. Returns undefined when a full solve is
  // needed, such as for a change reaching the scheduler's own level or a tag.
  #scopeOf(changes: ReadonlyMap<Declared<Unit>, Change<Unit>>): Scope<Unit> | undefined {
    const declarations = this.#declarations;
    let scope: SchedulerId | undefined | null = null;
    let full = false;

    const include = (stage: SchedulerId | undefined) => {
      scope = scope === null ? stage : this.#commonStage(scope, stage);
    };

    const visit = (placement: Declared<Unit>['placement']) => {
      if (placement?.tag !== undefined) {
        full = true;
        return;
      }

      include(this.#stageOrNone(placement?.stage));

      for (const targets of [placement?.before, placement?.after]) {
        for (const target of toArray(targets)) {
          if (typeof target !== 'string' && typeof target !== 'symbol') {
            const unit = declarations.units.get(target);

            if (unit) include(this.#stageOrNone(unit.placement?.stage));
            continue;
          }

          const stage = declarations.stages.get(target);

          if (stage) {
            include(this.#stageOrNone(stage.placement?.stage));
          } else if (declarations.isTag(target)) {
            full = true;
          } else {
            const unit = declarations.ids.get(target);

            if (unit) include(this.#stageOrNone(unit.placement?.stage));
          }
        }
      }
    };

    for (const [entry, change] of changes) {
      if (change.existed) visit(change.placement);
      if (declarations.units.get(entry.item) === entry) visit(entry.placement);

      for (const name of [entry.item, change.placement?.id, entry.placement?.id]) {
        if (name === undefined) continue;

        for (const referrer of declarations.referrersOf(name) ?? []) {
          include(this.#stageOrNone(referrer.placement?.stage));
        }
      }

      if (full || scope === undefined) {
        return undefined;
      }
    }

    const root: SchedulerId | null = scope;
    const stages: Scope<Unit>['stages'] = [];
    const units: Declared<Unit>[] = [];

    // Nothing affected: the kept levels stand as they are.
    if (root === null) {
      return { stages, units };
    }

    for (const [id, stage] of declarations.stages) {
      if (this.#within(id, root)) {
        stages.push([id, stage]);

        for (const unit of declarations.membersOf(id) ?? []) {
          units.push(unit);
        }
      }
    }

    units.sort((a, b) => a.position - b.position);
    return { stages, units };
  }

  #stageOrNone(stage: SchedulerId | undefined): SchedulerId | undefined {
    return stage !== undefined && this.#declarations.stages.has(stage) ? stage : undefined;
  }

  // The innermost stage holding both, or undefined for the scheduler itself.
  #commonStage(a: SchedulerId | undefined, b: SchedulerId | undefined): SchedulerId | undefined {
    if (a === undefined || b === undefined) {
      return undefined;
    }

    const chain = new Set<SchedulerId>();

    for (let stage: SchedulerId | undefined = a; stage !== undefined; stage = this.#parentOf(stage)) {
      chain.add(stage);
    }

    for (let stage: SchedulerId | undefined = b; stage !== undefined; stage = this.#parentOf(stage)) {
      if (chain.has(stage)) return stage;
    }

    return undefined;
  }

  #within(stage: SchedulerId, root: SchedulerId): boolean {
    for (
      let current: SchedulerId | undefined = stage;
      current !== undefined;
      current = this.#parentOf(current)
    ) {
      if (current === root) return true;
    }

    return false;
  }

  #parentOf(stage: SchedulerId): SchedulerId | undefined {
    return this.#stageOrNone(this.#declarations.stages.get(stage)?.placement?.stage);
  }

  // Keeps each solved level. A full solve keeps them all. A scoped one keeps
  // only its stages' levels, since the scheduler's own level did not change.
  #keepLevels(all: boolean): void {
    if (all) {
      this.#cache = new Map();
    }

    const cache = this.#cache!;
    const levels = this.#stageList.length + 1;

    for (let level = all ? 0 : 1; level < levels; level++) {
      const solved: Solved<Unit>[] = [];

      for (let i = this.#levelStart[level]; i < this.#levelStart[level + 1]; i++) {
        const node = this.#levelOrder[i];

        if (node >= this.#firstUnit) {
          solved.push(this.#list[node - this.#firstUnit]);
        } else if (node >= this.#firstStage) {
          solved.push(this.#stageList[node - this.#firstStage]);
        }
      }

      cache.set(level === 0 ? null : this.#stageList[level - 1], solved);
    }
  }

  // Writes the kept levels out depth first, as `#expand` does for a full solve.
  #expandCache(): Int32Array {
    const cache = this.#cache!;
    const numbers = new Map<DeclaredStage<Unit>, number>();

    for (const stage of this.#declarations.stages.values()) {
      numbers.set(stage, numbers.size);
    }

    const size = this.#declarations.list.length + 2 * numbers.size;

    if (size > this.#output.length) {
      this.#output = new Int32Array(grow(this.#output.length, size));
    }

    const output = this.#output;
    let length = 0;

    const write = (solved: readonly Solved<Unit>[]) => {
      for (const work of solved) {
        if ('item' in work) {
          output[length++] = work.index;
        } else {
          const stage = numbers.get(work)!;

          output[length++] = stageStart(stage);
          write(cache.get(work) ?? []);
          output[length++] = stageEnd(stage);
        }
      }
    };

    write(cache.get(null) ?? []);
    return output.subarray(0, length);
  }

  // Lays out every level of the units and stages given, and sorts it. Returns
  // false when a level has a cycle.
  #build(
    list: readonly Declared<Unit>[],
    stages: Iterable<readonly [SchedulerId, DeclaredStage<Unit>]>
  ): boolean {
    const absent = this.#absent;
    const scoped = list !== this.#declarations.list;
    const stamp = scoped ? ++this.#stamp : 0;
    const units = list.length;
    const stageIndex = this.#stageIndex;
    const stageList = this.#stageList;

    stageIndex.clear();
    stageList.length = 0;

    for (const [id, stage] of stages) {
      stageIndex.set(id, stageList.length);
      stageList.push(stage);
    }

    const stageCount = stageList.length;
    const levels = stageCount + 1;

    this.#list = list;
    this.#scoped = scoped;
    this.#units = units;
    this.#single = stageCount === 0;
    this.#ensure(units, stageCount, levels);

    // Each stage's level, then each level's depth. Nesting has no cycles, since
    // declarations refuse a stage inside itself.
    const stageLevel = this.#stageLevel;
    const unitLevel = this.#unitLevel;
    const depth = this.#depth;
    let s = 0;

    for (const id of stageIndex.keys()) {
      stageLevel[s] = this.#isAbsentStage(id) ? -1 : this.#levelOf(stageList[s].placement?.stage);
      depth[1 + s] = -1;
      s++;
    }

    depth[0] = 0;

    for (let level = 1; level < levels; level++) {
      this.#depthOf(level);
    }

    // With no stages every unit is at the scheduler's own level, so only
    // stages make units' levels worth working out.
    if (!this.#single) {
      for (let u = 0; u < units; u++) {
        unitLevel[u] = absent !== null && absent[u] ? -1 : this.#levelOf(list[u].placement?.stage);
      }
    }

    // A tag lives at the deepest level that holds all its members.
    const tags = this.#tags;

    tags.clear();

    for (let u = 0; u < units; u++) {
      const entry = list[u];
      const tag = entry.placement?.tag;

      if (scoped) {
        entry.solveStamp = stamp;
        entry.solveIndex = u;
      }

      if (tag === undefined || (absent !== null && absent[u])) {
        continue;
      }

      const level = this.#single ? 0 : unitLevel[u];

      if (Array.isArray(tag)) {
        for (const id of tag) {
          this.#collectTag(id, level);
        }
      } else {
        this.#collectTag(tag, level);
      }
    }

    const markers = tags.size * 2;
    const firstUnit = markers + stageCount;
    const nodeCount = firstUnit + units;

    this.#firstStage = markers;
    this.#firstUnit = firstUnit;
    this.#ranked = false;
    this.#edgeCount = 0;

    if (this.#single) {
      this.#graph.reset(nodeCount);
    }

    for (let t = 0; t < markers; t += 2) {
      this.#addEdge(t, t + 1);
    }

    for (s = 0; s < stageCount; s++) {
      const placement = stageList[s].placement;

      if (placement !== undefined && stageLevel[s] !== -1) {
        this.#addPlacement(markers + s, placement);
      }
    }

    this.#placeUnits(list, firstUnit);

    if (!this.#single) {
      this.#ensureNodes(nodeCount);
      this.#layOutLevels(levels, nodeCount);
      this.#solved = this.#levelOrder;
      return this.#sortLevels(levels);
    }

    // One level: nodes are already numbered as they sort.
    const graph = this.#graph;
    const placed = graph.sort(markers, this.#ranked ? this.#rankAll(nodeCount) : undefined);

    this.#levelStart[0] = 0;
    this.#levelStart[1] = nodeCount;
    this.#solved = graph.order;
    return placed === nodeCount;
  }

  // Adds every unit's edges. Kept apart from the rest of the build, so the
  // calls it makes for every edge stay small enough for the engine to inline.
  #placeUnits(list: readonly Declared<Unit>[], firstUnit: number): void {
    const absent = this.#absent;

    for (let u = 0; u < list.length; u++) {
      const placement = list[u].placement;

      if (placement === undefined || (absent !== null && absent[u])) {
        continue;
      }

      // Warns about a stage that does not exist, as working out levels would.
      if (this.#single && placement.stage !== undefined) {
        this.#levelOf(placement.stage);
      }

      const node = firstUnit + u;

      this.#addPlacement(node, placement);

      if (Array.isArray(placement.tag)) {
        for (const id of placement.tag) {
          this.#addMembership(node, id);
        }
      } else if (placement.tag !== undefined) {
        this.#addMembership(node, placement.tag);
      }
    }
  }

  // Groups nodes by level, markers first so the sort takes them the moment they
  // are ready, then work in declaration order so ties keep it.
  #layOutLevels(levels: number, nodeCount: number): void {
    const list = this.#list;
    const stageList = this.#stageList;
    const units = this.#units;
    const firstStage = this.#firstStage;
    const firstUnit = this.#firstUnit;
    const levelStart = this.#levelStart;
    const levelMarkers = this.#levelMarkers;
    const cursor = this.#cursor;

    levelStart.fill(0, 0, levels + 1);
    levelMarkers.fill(0, 0, levels);

    for (let node = 0; node < nodeCount; node++) {
      const level = this.#levelOfNode(node);

      if (level !== -1) {
        levelStart[level + 1]++;
      }
    }

    for (let level = 0; level < levels; level++) {
      levelStart[level + 1] += levelStart[level];
      cursor[level] = levelStart[level];
    }

    for (let node = 0; node < firstStage; node++) {
      this.#place(node, cursor);
      levelMarkers[this.#levelOfNode(node)]++;
    }

    // Merge units and stages by position, the order they were declared in.
    let u = 0;
    let s = 0;

    while (u < units || s < stageList.length) {
      const takeUnit =
        s === stageList.length || (u < units && list[u].position < stageList[s].position);
      const node = takeUnit ? firstUnit + u++ : firstStage + s++;

      if (this.#levelOfNode(node) !== -1) {
        this.#place(node, cursor);
      }
    }

    // Edges grouped by level, so each level reads only its own.
    const edges = this.#edges;
    const edgeCount = this.#edgeCount;
    const edgeStart = this.#edgeStart;

    if (edgeCount > this.#edgeOrder.length) {
      this.#edgeOrder = new Int32Array(grow(this.#edgeOrder.length, edgeCount));
    }

    edgeStart.fill(0, 0, levels + 1);

    for (let e = 0; e < edgeCount; e++) {
      edgeStart[edges[3 * e + 2] + 1]++;
    }

    for (let level = 0; level < levels; level++) {
      edgeStart[level + 1] += edgeStart[level];
      cursor[level] = edgeStart[level];
    }

    for (let e = 0; e < edgeCount; e++) {
      this.#edgeOrder[cursor[edges[3 * e + 2]]++] = e;
    }
  }

  #place(node: number, cursor: Int32Array): void {
    const level = this.#levelOfNode(node);
    const slot = cursor[level]++;

    this.#levelNodes[slot] = node;
    this.#local[node] = slot - this.#levelStart[level];
  }

  #sortLevels(levels: number): boolean {
    const graph = this.#graph;
    const edges = this.#edges;
    const edgeOrder = this.#edgeOrder;
    const edgeStart = this.#edgeStart;
    const levelStart = this.#levelStart;
    const levelNodes = this.#levelNodes;
    const levelOrder = this.#levelOrder;
    const local = this.#local;

    for (let level = 0; level < levels; level++) {
      const start = levelStart[level];
      const count = levelStart[level + 1] - start;

      if (count === 0) {
        continue;
      }

      graph.reset(count);

      for (let i = edgeStart[level]; i < edgeStart[level + 1]; i++) {
        const e = 3 * edgeOrder[i];

        graph.addEdge(local[edges[e]], local[edges[e + 1]]);
      }

      const markers = this.#levelMarkers[level];
      const placed = graph.sort(
        markers,
        this.#ranked ? this.#rankLevel(start, count, markers) : undefined
      );

      if (placed !== count) {
        return false;
      }

      const order = graph.order;

      for (let i = 0; i < count; i++) {
        levelOrder[start + i] = levelNodes[start + order[i]];
      }
    }

    return true;
  }

  // Priorities by node, for a single level. Only filled when some work has
  // one, so a solve without priorities never pays for them.
  #rankAll(nodeCount: number): Int32Array {
    const priorities = this.#ensurePriorities(nodeCount);
    const list = this.#list;
    const firstUnit = this.#firstUnit;

    priorities.fill(0, 0, firstUnit);

    for (let u = 0; u < this.#units; u++) {
      priorities[firstUnit + u] = list[u].placement?.priority ?? 0;
    }

    return priorities;
  }

  // Priorities of one level's nodes, by their place in the level.
  #rankLevel(start: number, count: number, markers: number): Int32Array {
    const priorities = this.#ensurePriorities(count);
    const list = this.#list;
    const firstStage = this.#firstStage;
    const firstUnit = this.#firstUnit;

    for (let i = markers; i < count; i++) {
      const node = this.#levelNodes[start + i];
      const placement =
        node >= firstUnit
          ? list[node - firstUnit].placement
          : this.#stageList[node - firstStage].placement;

      priorities[i] = placement?.priority ?? 0;
    }

    return priorities;
  }

  #ensurePriorities(count: number): Int32Array {
    if (count > this.#priorities.length) {
      this.#priorities = new Int32Array(grow(this.#priorities.length, count));
    }

    return this.#priorities;
  }

  // With one level the sorted nodes become unit indices in place, dropping tag
  // markers and refused units. The write index never passes the read index.
  #compact(): Int32Array {
    const order = this.#solved;
    const nodeCount = this.#levelStart[1];
    const firstUnit = this.#firstUnit;
    const absent = this.#absent;
    let length = 0;

    for (let i = 0; i < nodeCount; i++) {
      const unit = order[i] - firstUnit;

      if (unit >= 0 && (absent === null || !absent[unit])) {
        order[length++] = unit;
      }
    }

    return order.subarray(0, length);
  }

  // Walks the solved levels depth first. Each stage's work lands between its
  // markers, so it runs uninterrupted.
  #expand(): number {
    const units = this.#units;
    const stageCount = this.#stageList.length;
    const firstStage = this.#firstStage;
    const firstUnit = this.#firstUnit;
    const absent = this.#absent;

    if (units + 2 * stageCount > this.#output.length) {
      this.#output = new Int32Array(grow(this.#output.length, units + 2 * stageCount));
    }

    if (2 * (stageCount + 1) > this.#stack.length) {
      this.#stack = new Int32Array(grow(this.#stack.length, 2 * (stageCount + 1)));
    }

    const output = this.#output;
    const stack = this.#stack;
    const solved = this.#solved;
    const levelStart = this.#levelStart;
    let length = 0;
    let depth = 0;
    let level = 0;
    let i = levelStart[0];

    while (true) {
      while (i < levelStart[level + 1]) {
        const node = solved[i++];

        if (node >= firstUnit) {
          const unit = node - firstUnit;

          if (absent === null || !absent[unit]) {
            output[length++] = unit;
          }
        } else if (node >= firstStage) {
          const s = node - firstStage;

          output[length++] = stageStart(s);
          stack[depth++] = level;
          stack[depth++] = i;
          level = 1 + s;
          i = levelStart[level];
        }
      }

      if (depth === 0) {
        return length;
      }

      output[length++] = stageEnd(level - 1);
      i = stack[--depth];
      level = stack[--depth];
    }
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

      return this.#build(list, stages);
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

  // A unit outside the units being solved, or treated as never declared, has
  // no node.
  #nodeOf(unit: Declared<Unit>): number {
    if (this.#scoped && unit.solveStamp !== this.#stamp) {
      return -1;
    }

    const index = this.#scoped ? unit.solveIndex : unit.index;

    return this.#absent !== null && this.#absent[index] === 1 ? -1 : this.#firstUnit + index;
  }

  #isAbsentStage(id: SchedulerId): boolean {
    return this.#absent !== null && this.#absentStages.has(id);
  }

  // The level of the stage named, or the scheduler's own level when there is
  // none. Work in a stage that does not exist yet runs outside any stage.
  #levelOf(stage: SchedulerId | undefined): number {
    if (stage === undefined) {
      return 0;
    }

    const s = this.#stageIndex.get(stage);

    if (s === undefined) {
      if (this.#absent === null && !this.#quiet && warningsEnabled) {
        warn(
          `Stage ${String(stage)} does not exist. Work in it runs outside any stage until it does.`
        );
      }

      return 0;
    }

    return this.#isAbsentStage(stage) ? 0 : 1 + s;
  }

  #levelOfNode(node: number): number {
    if (node >= this.#firstUnit) {
      return this.#unitLevel[node - this.#firstUnit];
    }

    if (node >= this.#firstStage) {
      return this.#stageLevel[node - this.#firstStage];
    }

    return this.#tagLevel[node >> 1];
  }

  #depthOf(level: number): number {
    const depth = this.#depth;

    if (depth[level] === -1) {
      const above = this.#stageLevel[level - 1];

      depth[level] = above === -1 ? 0 : this.#depthOf(above) + 1;
    }

    return depth[level];
  }

  #collectTag(id: SchedulerId, level: number): void {
    const t = this.#tags.get(id);

    if (t !== undefined) {
      this.#tagLevel[t] = this.#lowestCommonLevel(this.#tagLevel[t], level);
      return;
    }

    if (this.#tags.size === this.#tagLevel.length) {
      this.#tagLevel = resize(this.#tagLevel, this.#tagLevel.length * 2);
    }

    this.#tagLevel[this.#tags.size] = level;
    this.#tags.set(id, this.#tags.size);
  }

  #lowestCommonLevel(a: number, b: number): number {
    const depth = this.#depth;
    const stageLevel = this.#stageLevel;

    while (a !== b) {
      if (depth[a] >= depth[b]) {
        a = stageLevel[a - 1];
      } else {
        b = stageLevel[b - 1];
      }
    }

    return a;
  }

  #addPlacement(node: number, placement: Ordering<Unit> & { priority?: number }): void {
    if (placement.priority) {
      this.#ranked = true;
    }

    this.#addEdges(placement.before, node, true);
    this.#addEdges(placement.after, node, false);
  }

  #addEdges(targets: Targets<Unit> | undefined, node: number, before: boolean): void {
    if (targets === undefined) {
      return;
    }

    if (!Array.isArray(targets)) {
      this.#addTarget(targets, node, before);
      return;
    }

    for (const target of targets) {
      this.#addTarget(target, node, before);
    }
  }

  #addTarget(target: Target<Unit>, node: number, before: boolean): void {
    const resolved =
      typeof target === 'string' || typeof target === 'symbol'
        ? this.#resolveName(target, !before)
        : this.#resolveUnit(target);

    if (resolved === -1) {
      return;
    }

    if (before) {
      this.#addEdge(node, resolved);
    } else {
      this.#addEdge(resolved, node);
    }
  }

  #addMembership(node: number, id: SchedulerId): void {
    const start = 2 * this.#tags.get(id)!;

    this.#addEdge(start, node);
    this.#addEdge(node, start + 1);
  }

  // Lifts an edge to the level where its ends are siblings. An edge between
  // work and the stage it runs in becomes a loop, so it is refused. With one
  // level there is nothing to lift, so the edge goes straight to the graph.
  #addEdge(from: number, to: number): void {
    if (this.#single) {
      this.#graph.addEdge(from, to);
    } else {
      this.#liftEdge(from, to);
    }
  }

  #liftEdge(from: number, to: number): void {
    const depth = this.#depth;
    const stageLevel = this.#stageLevel;
    const firstStage = this.#firstStage;
    let a = from;
    let b = to;
    let levelA = this.#levelOfNode(a);
    let levelB = this.#levelOfNode(b);

    while (levelA !== levelB) {
      if (depth[levelA] >= depth[levelB]) {
        a = firstStage + levelA - 1;
        levelA = stageLevel[levelA - 1];
      } else {
        b = firstStage + levelB - 1;
        levelB = stageLevel[levelB - 1];
      }
    }

    const index = 3 * this.#edgeCount++;

    if (index + 3 > this.#edges.length) {
      this.#edges = resize(this.#edges, this.#edges.length * 2);
    }

    this.#edges[index] = a;
    this.#edges[index + 1] = b;
    this.#edges[index + 2] = levelA;
  }

  // Resolves a target to a node. A target that does not exist yet resolves to
  // -1, so its ordering is skipped until a later solve finds it.
  #resolveUnit(target: Unit): number {
    const unit = this.#declarations.units.get(target);

    if (unit) {
      return this.#nodeOf(unit);
    }

    if (this.#warns()) {
      warn('A dependency is not in this scheduler. Its ordering is skipped until it is.');
    }

    return -1;
  }

  // A name resolves to a stage, a tag or an id. For a tag that is its start
  // marker, or its end marker when `end` is set.
  #resolveName(target: SchedulerId, end: boolean): number {
    const s = this.#stageIndex.get(target);

    if (s !== undefined) {
      return this.#stageLevel[s] === -1 ? -1 : this.#firstStage + s;
    }

    const tag = this.#tags.get(target);

    if (tag !== undefined) {
      return 2 * tag + (end ? 1 : 0);
    }

    const unit = this.#declarations.ids.get(target);

    if (unit) {
      return this.#nodeOf(unit);
    }

    if (this.#warns()) {
      warn(`Dependency ${String(target)} does not exist. Its ordering is skipped until it does.`);
    }

    return -1;
  }

  // Only an ordinary full solve warns, so refusing and scoped solves never
  // repeat its warnings.
  #warns(): boolean {
    return warningsEnabled && this.#absent === null && !this.#quiet;
  }

  // Grows the per unit, per stage and per level buffers to fit.
  #ensure(units: number, stages: number, levels: number): void {
    if (units > this.#unitLevel.length) {
      this.#unitLevel = new Int32Array(grow(this.#unitLevel.length, units));
    }

    if (stages > this.#stageLevel.length) {
      this.#stageLevel = new Int32Array(grow(this.#stageLevel.length, stages));
    }

    if (levels > this.#depth.length) {
      const capacity = grow(this.#depth.length, levels);

      this.#depth = new Int32Array(capacity);
      this.#levelMarkers = new Int32Array(capacity);
      this.#cursor = new Int32Array(capacity);
      this.#levelStart = new Int32Array(capacity + 1);
      this.#edgeStart = new Int32Array(capacity + 1);
    }
  }

  #ensureNodes(nodes: number): void {
    if (nodes <= this.#levelNodes.length) {
      return;
    }

    const capacity = grow(this.#levelNodes.length, nodes);

    this.#levelNodes = new Int32Array(capacity);
    this.#local = new Int32Array(capacity);
    this.#levelOrder = new Int32Array(capacity);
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

function grow(capacity: number, required: number): number {
  let next = Math.max(capacity, 16);

  while (next < required) {
    next *= 2;
  }

  return next;
}

function resize(source: Int32Array<ArrayBuffer>, capacity: number): Int32Array<ArrayBuffer> {
  const target = new Int32Array(capacity);

  target.set(source);
  return target;
}
