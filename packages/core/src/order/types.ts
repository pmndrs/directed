export type SchedulerId = string | symbol;

/** What work orders against: an id, a tag, a stage, or another unit. */
export type Target<Unit> = SchedulerId | Unit;

export type Targets<Unit> = Target<Unit> | Target<Unit>[];

export interface Ordering<Unit> {
  before?: Targets<Unit>;
  after?: Targets<Unit>;
}

/** Where a stage sits: its ordering, the stage it runs inside, and its priority. */
export interface StagePlacement<Unit> extends Ordering<Unit> {
  /** The stage this runs inside. Work belongs to at most one stage. */
  stage?: SchedulerId;
  /**
   * Breaks ties between work whose constraints are met at the same time.
   * Higher runs first. Never overrides a constraint. An integer, default 0.
   */
  priority?: number;
}

/** Where a unit sits: its name, tags, stage, ordering and priority. */
export interface Placement<Unit> extends StagePlacement<Unit> {
  id?: SchedulerId;
  tag?: SchedulerId | SchedulerId[];
}
