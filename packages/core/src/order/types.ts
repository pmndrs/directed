export type SchedulerId = string | symbol;

/** What a unit orders against: an id, a tag, or another unit. */
export type Target<Unit> = SchedulerId | Unit;

export type Targets<Unit> = Target<Unit> | Target<Unit>[];

export interface Ordering<Unit> {
  before?: Targets<Unit>;
  after?: Targets<Unit>;
}

/** Where a unit sits: its ordering and the tags it belongs to. */
export interface Placement<Unit> extends Ordering<Unit> {
  tag?: SchedulerId | SchedulerId[];
}
