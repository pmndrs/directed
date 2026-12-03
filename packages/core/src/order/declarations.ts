import { warn, warningsEnabled } from '../dev';
import type { Ordering, Placement, SchedulerId } from './types';

/** A declared unit, as Order sees it. */
export interface Declared<Unit> {
  readonly item: Unit;
  placement?: Placement<Unit>;
  /** Position in declaration order. */
  index: number;
  /** When it was last declared, relative to every unit and stage. */
  sequence: number;
}

export interface DeclaredStage<Unit> {
  readonly options?: Ordering<Unit>;
  readonly sequence: number;
}

/** What the solver reads. */
export interface ReadonlyDeclarations<Unit> {
  /** Units in declaration order. A unit's index is its position. */
  readonly list: readonly Declared<Unit>[];
  readonly units: ReadonlyMap<Unit, Declared<Unit>>;
  readonly ids: ReadonlyMap<SchedulerId, Declared<Unit>>;
  readonly stages: ReadonlyMap<SchedulerId, DeclaredStage<Unit>>;
}

/**
 * Everything declared about order: units in declaration order, their ids, and
 * stages. It owns the rules for names, so an id never collides with another
 * id, a tag or a stage.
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
  readonly #members = new Map<SchedulerId, number>();
  #sequence = 0;
  // Removed units leave a gap in the list until `compact`, so removing many
  // units does not shift the list once per unit. Compacting starts at the
  // first gap, so removing the newest unit stays cheap.
  #firstGap = -1;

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
    return this.#stages.has(id) || this.#members.has(id);
  }

  /**
   * Declares a unit at the end of declaration order. The entry's placement,
   * index and sequence are filled in here.
   */
  add(entry: Entry, placement: Placement<Unit> | undefined): void {
    this.#check(placement);

    entry.placement = copyPlacement(placement);
    entry.index = this.#list.length;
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
    this.#check(placement, entry);

    const next = copyPlacement(placement);

    if (samePlacement(entry.placement, next)) {
      return false;
    }

    this.#unregister(entry);
    entry.placement = next;
    entry.sequence = this.#sequence++;
    this.#register(entry);
    return true;
  }

  remove(item: Unit): Entry | undefined {
    const entry = this.#units.get(item);

    if (!entry) {
      return undefined;
    }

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
   * Declares stages. An array declares a chain, with the options applying to
   * the chain as a whole.
   */
  addStages(ids: SchedulerId[], options?: Ordering<Unit>): void {
    if (new Set(ids).size !== ids.length) {
      throw new Error('A stage can only be created once');
    }

    for (const id of ids) {
      if (this.#ids.has(id) || this.#stages.has(id)) {
        throw new Error(`ID ${String(id)} already exists in the schedule`);
      }
    }

    for (let i = 0; i < ids.length; i++) {
      this.#stages.set(ids[i], {
        options: copyOrdering({
          before: i === ids.length - 1 ? options?.before : undefined,
          after: i === 0 ? options?.after : ids[i - 1],
        }),
        sequence: this.#sequence++,
      });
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

      if ((this.#members.get(id) ?? 0) > own) {
        throw new Error(`ID ${String(id)} is already a tag`);
      }
    }

    for (const tag of toArray(placement.tag)) {
      const owner = this.#ids.get(tag);

      if ((owner && owner !== self) || tag === id) {
        throw new Error(`Tag ${String(tag)} is already an ID`);
      }
    }

    if (
      warningsEnabled &&
      placement.priority !== undefined &&
      !Number.isInteger(placement.priority)
    ) {
      warn(`Priority ${placement.priority} is not an integer. It is truncated to one.`);
    }
  }

  #register(entry: Entry): void {
    const { id, tag } = entry.placement ?? {};

    if (id !== undefined) {
      this.#ids.set(id, entry);
    }

    for (const t of toArray(tag)) {
      this.#members.set(t, (this.#members.get(t) ?? 0) + 1);
    }
  }

  #unregister(entry: Entry): void {
    const { id, tag } = entry.placement ?? {};

    if (id !== undefined) {
      this.#ids.delete(id);
    }

    for (const t of toArray(tag)) {
      const count = this.#members.get(t)! - 1;

      if (count === 0) {
        this.#members.delete(t);
      } else {
        this.#members.set(t, count);
      }
    }
  }
}

export function toArray<T>(value: T | T[] | undefined): T[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

function copyList<T>(value: T | T[] | undefined): T | T[] | undefined {
  return Array.isArray(value) ? [...value] : value;
}

function sameList<T>(a: T | T[] | undefined, b: T | T[] | undefined): boolean {
  const left = toArray(a);
  const right = toArray(b);

  return left.length === right.length && left.every((value, i) => value === right[i]);
}

function copyOrdering<Unit>(options?: Ordering<Unit>): Ordering<Unit> | undefined {
  return options && { before: copyList(options.before), after: copyList(options.after) };
}

function copyPlacement<Unit>(placement?: Placement<Unit>): Placement<Unit> | undefined {
  return (
    placement && {
      ...copyOrdering(placement),
      id: placement.id,
      tag: copyList(placement.tag),
      priority: placement.priority,
    }
  );
}

function samePlacement<Unit>(a?: Placement<Unit>, b?: Placement<Unit>): boolean {
  return (
    a?.id === b?.id &&
    a?.priority === b?.priority &&
    sameList(a?.tag, b?.tag) &&
    sameList(a?.before, b?.before) &&
    sameList(a?.after, b?.after)
  );
}
