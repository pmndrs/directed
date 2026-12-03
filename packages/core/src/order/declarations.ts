import { warn, warningsEnabled } from '../dev';
import { sameList, toArray } from '../list';
import type { Ordering, Placement, SchedulerId, StagePlacement, Target, Targets } from './types';

/** A declared unit, as Order sees it. */
export interface Declared<Unit> {
  readonly item: Unit;
  placement?: Placement<Unit>;
  /** Index in the unit list. Kept dense by `compact`. */
  index: number;
  /** Where it was declared among units and stages. Breaks ties, so kept on update. */
  position: number;
  /** When it was last declared, relative to every unit and stage. */
  sequence: number;
  /** Written by the solver: the solve that last included this unit, and where. */
  solveStamp: number;
  solveIndex: number;
}

export interface DeclaredStage<Unit> {
  placement?: StagePlacement<Unit>;
  readonly position: number;
  sequence: number;
}

/** What a unit was before the changes since the last solve. */
export interface Change<Unit> {
  /** Whether it was declared at the last solve. */
  existed: boolean;
  placement?: Placement<Unit>;
}

export interface Changes<Unit> {
  /** Whether any stage was declared, changed or removed. */
  stages: boolean;
  units: ReadonlyMap<Declared<Unit>, Change<Unit>>;
}

/** What the solver reads. */
export interface ReadonlyDeclarations<Unit> {
  /** Units in declaration order. A unit's index is its position in this list. */
  readonly list: readonly Declared<Unit>[];
  readonly units: ReadonlyMap<Unit, Declared<Unit>>;
  readonly ids: ReadonlyMap<SchedulerId, Declared<Unit>>;
  /** Stages in declaration order. */
  readonly stages: ReadonlyMap<SchedulerId, DeclaredStage<Unit>>;
  isTag(id: SchedulerId): boolean;
  /** The units that name this stage as theirs. */
  membersOf(stage: SchedulerId): ReadonlySet<Declared<Unit>> | undefined;
  /** The units and stages whose ordering names this target. */
  referrersOf(target: Target<Unit>): ReadonlySet<Declared<Unit> | DeclaredStage<Unit>> | undefined;
  /** What changed since the last call. Each change is handed out once. */
  takeChanges(): Changes<Unit>;
}

/**
 * Everything declared about order: units in declaration order, their ids, and
 * stages. It owns the rules for names, so ids, tags and stages never collide,
 * and stages never nest inside themselves. It also keeps the indexes and the
 * record of changes that let the solver solve only what changed.
 */
export class Declarations<
  Unit,
  Entry extends Declared<Unit> = Declared<Unit>,
> implements ReadonlyDeclarations<Unit> {
  readonly #list: Entry[] = [];
  readonly #units = new Map<Unit, Entry>();
  readonly #ids = new Map<SchedulerId, Entry>();
  readonly #stages = new Map<SchedulerId, DeclaredStage<Unit>>();
  // How many units carry each tag, so checking a name is a lookup.
  readonly #tagged = new Map<SchedulerId, number>();
  readonly #members = new Map<SchedulerId, Set<Entry>>();
  readonly #referrers = new Map<Target<Unit>, Set<Entry | DeclaredStage<Unit>>>();
  #position = 0;
  #sequence = 0;
  // Removed units leave a gap in the list until `compact`, so removing many
  // units does not shift the list once per unit. Compacting starts at the
  // first gap, so removing the newest unit stays cheap.
  #firstGap = -1;
  #changes = new Map<Entry, Change<Unit>>();
  #spare = new Map<Entry, Change<Unit>>();
  #stagesChanged = false;

  get list(): readonly Entry[] {
    return this.#list;
  }

  get units(): ReadonlyMap<Unit, Entry> {
    return this.#units;
  }

  get ids(): ReadonlyMap<SchedulerId, Entry> {
    return this.#ids;
  }

  get stages(): ReadonlyMap<SchedulerId, DeclaredStage<Unit>> {
    return this.#stages;
  }

  isTag(id: SchedulerId): boolean {
    return this.#tagged.has(id);
  }

  isStage(id: SchedulerId): boolean {
    return this.#stages.has(id);
  }

  membersOf(stage: SchedulerId): ReadonlySet<Entry> | undefined {
    return this.#members.get(stage);
  }

  referrersOf(target: Target<Unit>): ReadonlySet<Entry | DeclaredStage<Unit>> | undefined {
    return this.#referrers.get(target);
  }

  takeChanges(): Changes<Unit> {
    const units = this.#changes;
    const stages = this.#stagesChanged;

    this.#spare.clear();
    this.#changes = this.#spare;
    this.#spare = units;
    this.#stagesChanged = false;
    return { stages, units };
  }

  /**
   * Declares a unit at the end of declaration order. The entry's placement,
   * index, position and sequence are filled in here.
   */
  add(entry: Entry, placement: Placement<Unit> | undefined): void {
    this.#check(placement);
    this.#record(entry, false);

    entry.placement = copyPlacement(placement);
    entry.index = this.#list.length;
    entry.position = this.#position++;
    entry.sequence = this.#sequence++;

    this.#register(entry);
    this.#units.set(entry.item, entry);
    this.#list.push(entry);
  }

  /**
   * Replaces a unit's placement. It keeps its position, but counts as the
   * newest declaration. Returns false when nothing changed.
   */
  update(entry: Entry, placement: Placement<Unit> | undefined): boolean {
    // An unchanged placement was already checked and copied, so this path,
    // which React takes on every render, allocates nothing.
    if (samePlacement(entry.placement, placement)) {
      return false;
    }

    this.#check(placement, entry);
    this.#record(entry, true);
    this.#unregister(entry);
    entry.placement = copyPlacement(placement);
    entry.sequence = this.#sequence++;
    this.#register(entry);
    return true;
  }

  remove(item: Unit): Entry | undefined {
    const entry = this.#units.get(item);

    if (!entry) {
      return undefined;
    }

    this.#record(entry, true);
    this.#unregister(entry);
    this.#units.delete(item);

    if (this.#firstGap === -1 || entry.index < this.#firstGap) {
      this.#firstGap = entry.index;
    }

    entry.index = -1;
    return entry;
  }

  /** Closes the gaps removed units left, so indices match positions again. */
  compact(): void {
    if (this.#firstGap === -1) {
      return;
    }

    const list = this.#list;
    let count = this.#firstGap;

    for (let i = count; i < list.length; i++) {
      const entry = list[i];

      if (entry.index !== -1) {
        entry.index = count;
        list[count++] = entry;
      }
    }

    list.length = count;
    this.#firstGap = -1;
  }

  /**
   * Declares stages. An array declares a chain: its ordering applies to the
   * chain as a whole, and its parent stage and priority to every stage in it.
   */
  addStages(ids: SchedulerId[], placement?: StagePlacement<Unit>): void {
    if (new Set(ids).size !== ids.length) {
      throw new Error('A stage can only be created once');
    }

    for (const id of ids) {
      if (this.#ids.has(id) || this.#stages.has(id)) {
        throw new Error(`ID ${String(id)} already exists in the schedule`);
      }

      if (this.#tagged.has(id)) {
        throw new Error(`Stage ${String(id)} is already a tag`);
      }
    }

    this.#checkStage(placement?.stage);
    this.#checkPriority(placement?.priority);
    this.#checkNesting(ids, placement?.stage);

    for (let i = 0; i < ids.length; i++) {
      const stage: DeclaredStage<Unit> = {
        placement: copyStagePlacement({
          before: i === ids.length - 1 ? placement?.before : undefined,
          after: i === 0 ? placement?.after : ids[i - 1],
          stage: placement?.stage,
          priority: placement?.priority,
        }),
        position: this.#position++,
        sequence: this.#sequence++,
      };

      this.#stages.set(ids[i], stage);
      this.#refer(stage, stage.placement);
    }

    this.#stagesChanged = true;
  }

  /**
   * Replaces a stage's placement. It keeps its position, but counts as the
   * newest declaration. Returns false when nothing changed.
   */
  updateStage(id: SchedulerId, placement: StagePlacement<Unit> | undefined): boolean {
    const stage = this.#stages.get(id);

    if (stage === undefined) {
      throw new Error(`Stage ${String(id)} does not exist`);
    }

    if (sameStagePlacement(stage.placement, placement)) {
      return false;
    }

    this.#checkStage(placement?.stage);
    this.#checkPriority(placement?.priority);
    this.#checkNesting([id], placement?.stage);
    this.#unrefer(stage, stage.placement);
    stage.placement = copyStagePlacement(placement);
    stage.sequence = this.#sequence++;
    this.#refer(stage, stage.placement);
    this.#stagesChanged = true;
    return true;
  }

  /**
   * Removes a stage. Work that named it runs outside any stage until a stage
   * of that name exists again.
   */
  removeStage(id: SchedulerId): boolean {
    const stage = this.#stages.get(id);

    if (stage === undefined) {
      return false;
    }

    this.#unrefer(stage, stage.placement);
    this.#stages.delete(id);
    this.#stagesChanged = true;
    return true;
  }

  // Keeps the first state seen since the last solve, so a change records what
  // the unit was when the solver last looked.
  #record(entry: Entry, existed: boolean): void {
    if (!this.#changes.has(entry)) {
      this.#changes.set(entry, { existed, placement: existed ? entry.placement : undefined });
    }
  }

  // A stage named as the parent may not exist yet, but once every stage in
  // its chain does, none of them may be its own ancestor.
  #checkNesting(ids: SchedulerId[], parent: SchedulerId | undefined): void {
    for (let stage = parent; stage !== undefined;) {
      if (ids.includes(stage)) {
        throw new Error('A stage cannot run inside itself');
      }

      stage = this.#stages.get(stage)?.placement?.stage;
    }
  }

  // When updating, `self` is the unit whose id and tags are being replaced,
  // so its own are not collisions.
  #check(placement: Placement<Unit> | undefined, self?: Entry): void {
    if (!placement) {
      return;
    }

    const id = placement.id;

    if (id !== undefined) {
      const owner = this.#ids.get(id);

      if ((owner && owner !== self) || this.#stages.has(id)) {
        throw new Error(`ID ${String(id)} already exists in the schedule`);
      }

      const own = toArray(self?.placement?.tag).filter((tag) => tag === id).length;

      if ((this.#tagged.get(id) ?? 0) > own) {
        throw new Error(`ID ${String(id)} is already a tag`);
      }
    }

    for (const tag of toArray(placement.tag)) {
      const owner = this.#ids.get(tag);

      if ((owner && owner !== self) || tag === id) {
        throw new Error(`Tag ${String(tag)} is already an ID`);
      }

      if (this.#stages.has(tag)) {
        throw new Error(`Tag ${String(tag)} is already a stage`);
      }
    }

    if (placement.stage !== undefined && placement.stage === id) {
      throw new Error(`Stage ${String(id)} is already an ID`);
    }

    this.#checkStage(placement.stage, self);
    this.#checkPriority(placement.priority);
  }

  // A stage named before it is declared is fine, but the name must not belong
  // to an id or a tag.
  #checkStage(stage: SchedulerId | undefined, self?: Entry): void {
    if (stage === undefined) {
      return;
    }

    const owner = this.#ids.get(stage);

    if (owner && owner !== self) {
      throw new Error(`Stage ${String(stage)} is already an ID`);
    }

    if (this.#tagged.has(stage)) {
      throw new Error(`Stage ${String(stage)} is already a tag`);
    }
  }

  #checkPriority(priority: number | undefined): void {
    if (warningsEnabled && priority !== undefined && !Number.isInteger(priority)) {
      warn(`Priority ${priority} is not an integer. It is truncated to one.`);
    }
  }

  #register(entry: Entry): void {
    const placement = entry.placement;

    if (placement === undefined) {
      return;
    }

    if (placement.id !== undefined) {
      this.#ids.set(placement.id, entry);
    }

    for (const tag of toArray(placement.tag)) {
      this.#tagged.set(tag, (this.#tagged.get(tag) ?? 0) + 1);
    }

    if (placement.stage !== undefined) {
      let members = this.#members.get(placement.stage);

      if (members === undefined) {
        members = new Set();
        this.#members.set(placement.stage, members);
      }

      members.add(entry);
    }

    this.#refer(entry, placement);
  }

  #unregister(entry: Entry): void {
    const placement = entry.placement;

    if (placement === undefined) {
      return;
    }

    if (placement.id !== undefined) {
      this.#ids.delete(placement.id);
    }

    for (const tag of toArray(placement.tag)) {
      const count = this.#tagged.get(tag)! - 1;

      if (count === 0) {
        this.#tagged.delete(tag);
      } else {
        this.#tagged.set(tag, count);
      }
    }

    if (placement.stage !== undefined) {
      this.#members.get(placement.stage)?.delete(entry);
    }

    this.#unrefer(entry, placement);
  }

  #refer(referrer: Entry | DeclaredStage<Unit>, ordering: Ordering<Unit> | undefined): void {
    this.#referAll(referrer, ordering?.before);
    this.#referAll(referrer, ordering?.after);
  }

  #referAll(referrer: Entry | DeclaredStage<Unit>, targets: Targets<Unit> | undefined): void {
    if (Array.isArray(targets)) {
      for (const target of targets) this.#referTo(referrer, target);
    } else if (targets !== undefined) {
      this.#referTo(referrer, targets);
    }
  }

  #referTo(referrer: Entry | DeclaredStage<Unit>, target: Target<Unit>): void {
    let referrers = this.#referrers.get(target);

    if (referrers === undefined) {
      referrers = new Set();
      this.#referrers.set(target, referrers);
    }

    referrers.add(referrer);
  }

  #unrefer(referrer: Entry | DeclaredStage<Unit>, ordering: Ordering<Unit> | undefined): void {
    this.#unreferAll(referrer, ordering?.before);
    this.#unreferAll(referrer, ordering?.after);
  }

  #unreferAll(referrer: Entry | DeclaredStage<Unit>, targets: Targets<Unit> | undefined): void {
    if (Array.isArray(targets)) {
      for (const target of targets) this.#referrers.get(target)?.delete(referrer);
    } else if (targets !== undefined) {
      this.#referrers.get(targets)?.delete(referrer);
    }
  }
}

function copyList<T>(value: T | T[] | undefined): T | T[] | undefined {
  return Array.isArray(value) ? [...value] : value;
}

function copyOrdering<Unit>(options?: Ordering<Unit>): Ordering<Unit> | undefined {
  return options && { before: copyList(options.before), after: copyList(options.after) };
}

function copyStagePlacement<Unit>(
  placement?: StagePlacement<Unit>
): StagePlacement<Unit> | undefined {
  return (
    placement && {
      ...copyOrdering(placement),
      stage: placement.stage,
      priority: placement.priority,
    }
  );
}

function copyPlacement<Unit>(placement?: Placement<Unit>): Placement<Unit> | undefined {
  return (
    placement && {
      ...copyStagePlacement(placement),
      id: placement.id,
      tag: copyList(placement.tag),
    }
  );
}

function sameStagePlacement<Unit>(a?: StagePlacement<Unit>, b?: StagePlacement<Unit>): boolean {
  return (
    a?.stage === b?.stage &&
    a?.priority === b?.priority &&
    sameList(a?.before, b?.before) &&
    sameList(a?.after, b?.after)
  );
}

function samePlacement<Unit>(a?: Placement<Unit>, b?: Placement<Unit>): boolean {
  return a?.id === b?.id && sameList(a?.tag, b?.tag) && sameStagePlacement(a, b);
}
