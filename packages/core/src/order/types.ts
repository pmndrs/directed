export type SchedulerId = string | symbol;

/** What a unit orders against: an id, a tag, or another unit. */
export type Target<Unit> = SchedulerId | Unit;

export type Targets<Unit> = Target<Unit> | Target<Unit>[];

export interface Ordering<Unit> {
  before?: Targets<Unit>;
  after?: Targets<Unit>;
}

/** Where a unit sits: its name, ordering, tags and priority. */
export interface Placement<Unit> extends Ordering<Unit> {
  id?: SchedulerId;
  tag?: SchedulerId | SchedulerId[];
  /**
   * Breaks ties between units whose constraints are met at the same time.
   * Higher runs first. Never overrides a constraint. An integer, default 0.
   */
  priority?: number;
}
