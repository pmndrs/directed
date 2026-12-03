import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Schedule, Scheduler, repeat, when } from '../src';

describe('Scheduler', () => {
  let order: string[] = [];

  const aFn = vi.fn(() => {
    order.push('A');
  });

  const bFn = vi.fn(() => {
    order.push('B');
  });

  const cFn = vi.fn(() => {
    order.push('C');
  });

  const dFn = vi.fn(() => {
    order.push('D');
  });

  const eFn = vi.fn(() => {
    order.push('E');
  });

  const fFn = vi.fn(() => {
    order.push('F');
  });

  beforeEach(() => {
    order = [];

    aFn.mockClear();
    bFn.mockClear();
    cFn.mockClear();
    dFn.mockClear();
    eFn.mockClear();
    fFn.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('scheduler with a single runnable', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A' });
    scheduler.build();

    scheduler.run({});

    expect(aFn).toBeCalledTimes(1);

    expect(order).toEqual(['A']);
  });

  test('schedule a runnable with before', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A' });
    scheduler.add(bFn, { id: 'B', before: 'A' });
    scheduler.build();

    scheduler.run({});

    expect(aFn).toBeCalledTimes(1);
    expect(bFn).toBeCalledTimes(1);

    expect(order).toEqual(['B', 'A']);
  });

  test('schedule a runnable with after', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A' });
    scheduler.add(bFn, { id: 'B', after: 'A' });
    scheduler.build();

    scheduler.run({});

    expect(aFn).toBeCalledTimes(1);
    expect(bFn).toBeCalledTimes(1);

    expect(order).toEqual(['A', 'B']);
  });

  test('schedule a runnable without an id', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn);
    scheduler.add(bFn, {
      before: aFn,
    });
    scheduler.build();

    scheduler.run({});

    expect(aFn).toBeCalledTimes(1);
    expect(bFn).toBeCalledTimes(1);

    expect(order).toEqual(['B', 'A']);
  });

  test('schedule a runnable after multiple runnables', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A' });
    scheduler.add(bFn, { id: 'B' });
    scheduler.add(cFn, { id: 'C', after: ['A', 'B'] });
    scheduler.add(dFn, { id: 'D', after: 'C' });
    scheduler.build();

    scheduler.run({});

    expect(aFn).toBeCalledTimes(1);
    expect(bFn).toBeCalledTimes(1);
    expect(cFn).toBeCalledTimes(1);
    expect(dFn).toBeCalledTimes(1);

    expect(order).toEqual(['A', 'B', 'C', 'D']);
  });

  test('schedule a runnable with tag', () => {
    const group1 = Symbol();
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A', tag: group1 });
    scheduler.add(bFn, { id: 'B', after: 'A', tag: group1 });
    scheduler.build();

    scheduler.run({});

    expect(aFn).toBeCalledTimes(1);
    expect(bFn).toBeCalledTimes(1);

    expect(order).toEqual(['A', 'B']);
    expect(scheduler.hasTag(group1)).toBe(true);
  });

  test('schedule multiple runnables at once with a single tag', () => {
    const group1 = Symbol();
    const scheduler = new Scheduler();

    scheduler.add([aFn, bFn, cFn], {
      tag: group1,
    });
    scheduler.build();

    scheduler.run({});

    expect(aFn).toBeCalledTimes(1);
    expect(bFn).toBeCalledTimes(1);
    expect(cFn).toBeCalledTimes(1);

    expect(order).toEqual(['A', 'B', 'C']);
  });

  test('schedule multiple runnables in addition order', () => {
    const scheduler = new Scheduler();

    scheduler.add(dFn);
    scheduler.add(aFn);
    scheduler.add(bFn);
    scheduler.add(cFn);
    scheduler.build();

    scheduler.run({});

    expect(order).toEqual(['D', 'A', 'B', 'C']);
  });

  test('schedule a runnable before and after a tag', () => {
    const group1 = Symbol();
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A', tag: group1 });
    scheduler.add(bFn, { id: 'B', after: 'A', tag: group1 });
    scheduler.add(cFn, { id: 'C', before: group1 });
    scheduler.add(dFn, { id: 'D', after: group1 });
    scheduler.build();

    scheduler.run({});

    expect(aFn).toBeCalledTimes(1);
    expect(bFn).toBeCalledTimes(1);
    expect(cFn).toBeCalledTimes(1);
    expect(dFn).toBeCalledTimes(1);

    expect(order).toEqual(['C', 'A', 'B', 'D']);
  });

  test('schedule another runnable into a tag', () => {
    const group1 = Symbol();
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A', tag: group1 });
    scheduler.add(bFn, { id: 'B', after: 'A', tag: group1 });

    scheduler.add(cFn, { id: 'C', before: group1 });
    scheduler.add(dFn, { id: 'D', after: group1 });

    scheduler.add(eFn, { id: 'E', tag: group1 });
    scheduler.build();

    scheduler.run({});

    expect(aFn).toBeCalledTimes(1);
    expect(bFn).toBeCalledTimes(1);
    expect(cFn).toBeCalledTimes(1);
    expect(dFn).toBeCalledTimes(1);
    expect(eFn).toBeCalledTimes(1);

    // B and E are both ready once A runs, so declaration order decides.
    expect(order).toEqual(['C', 'A', 'B', 'E', 'D']);
  });

  test('orders tags with stages', () => {
    const group1 = Symbol();
    const group2 = Symbol();
    const group3 = Symbol();

    const scheduler = new Scheduler();

    scheduler.createStage(group2, { before: group1 });
    scheduler.createStage(group3, { after: group1 });

    scheduler.add(aFn, { tag: group1, id: 'A' });
    scheduler.add(bFn, { stage: group2, id: 'B' });
    scheduler.add(cFn, { stage: group3, id: 'C' });
    scheduler.build();

    scheduler.run({});

    expect(aFn).toBeCalledTimes(1);
    expect(bFn).toBeCalledTimes(1);
    expect(cFn).toBeCalledTimes(1);

    expect(order).toEqual(['B', 'A', 'C']);
  });

  test('scheduling async runnables', async () => {
    const scheduler = new Scheduler();

    const aFn = async () => {
      order.push('A');
    };

    const bFn = async () => {
      // Don't resolve until the next tick
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          order.push('B');
          resolve();
        }, 100);
      });
    };

    const cFn = () => {
      order.push('C');
    };

    scheduler.add(aFn, { id: 'A' });
    scheduler.add(bFn, { after: 'A', id: 'B' });
    scheduler.add(cFn, { after: 'B', id: 'C' });
    scheduler.build();

    await scheduler.run({});

    expect(order).toEqual(['A', 'B', 'C']);
  });

  test('remove runnables from the schedule', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A' });
    scheduler.add(bFn, { id: 'B' });
    scheduler.add(cFn, { id: 'C' });
    scheduler.build();

    scheduler.run({});

    expect(order).toEqual(['A', 'B', 'C']);

    scheduler.remove(bFn);
    scheduler.build();

    order = [];
    scheduler.run({});

    expect(order).toEqual(['A', 'C']);
  });

  test('can check if a runnable is in the schedule', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A' });
    scheduler.add(bFn, { id: 'B' });
    scheduler.add(cFn, { id: 'C' });
    scheduler.build();

    expect(scheduler.has(aFn)).toBe(true);
    expect(scheduler.has(dFn)).toBe(false);
  });

  test('does not allow the same runnable to be added more than once', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn);

    expect(() => scheduler.add(aFn)).toThrow('Unit already exists in this scheduler');
  });

  test('does not allow duplicate runnables in a group', () => {
    const scheduler = new Scheduler();

    expect(() => scheduler.add([aFn, aFn])).toThrow('A unit can only be added once');
    expect(scheduler.has(aFn)).toBe(false);
  });

  test('resolves forward dependencies when the schedule is built', () => {
    const scheduler = new Scheduler();

    scheduler.add(bFn, { id: 'B', before: 'A', after: 'C' });
    scheduler.add(aFn, { id: 'A' });
    scheduler.add(cFn, { id: 'C' });
    scheduler.build();
    scheduler.run({});

    expect(order).toEqual(['C', 'B', 'A']);
  });

  test('skips a dependency until its target exists', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scheduler = new Scheduler();

    scheduler.add(aFn);
    scheduler.add(bFn, { after: 'C' });
    scheduler.run({});

    expect(order).toEqual(['A', 'B']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Dependency C does not exist'));

    order = [];
    scheduler.add(cFn, { id: 'C' });
    scheduler.run({});

    expect(order).toEqual(['A', 'C', 'B']);
  });

  test('refuses the unit that closes a cycle and runs the rest', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A', after: 'B' });
    scheduler.add(bFn, { id: 'B', after: 'A' });
    scheduler.add(cFn);

    scheduler.run({});

    expect(order).toEqual(['A', 'C']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Unit B would close a cycle'));
  });

  test('refuses a newcomer without disturbing the stages it conflicts with', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scheduler = new Scheduler();

    scheduler.createStage(['input', 'render']);
    scheduler.add(aFn, { stage: 'input' });
    scheduler.add(bFn, { stage: 'render' });
    scheduler.add(cFn, { stage: 'render', before: 'input' });

    scheduler.run({});

    expect(order).toEqual(['A', 'B']);
  });

  test('runs a refused unit once the cycle is gone', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A', after: 'B' });
    scheduler.add(bFn, { id: 'B', after: 'A' });
    scheduler.run({});

    order = [];
    scheduler.remove(aFn);
    scheduler.run({});

    expect(order).toEqual(['B']);
  });

  test('rejects a tag that is already an ID', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'physics' });

    expect(() => scheduler.add(bFn, { tag: 'physics' })).toThrow('Tag physics is already an ID');
  });

  test('keeps the canonical schedule unchanged until the scheduler is rebuilt', async () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A' });
    scheduler.build();

    const firstSchedule = scheduler.schedule;

    scheduler.add(bFn, { after: 'A' });

    expect(scheduler.schedule).toBe(firstSchedule);
    expect(Object.isFrozen(firstSchedule)).toBe(true);

    await firstSchedule.run({});

    expect(order).toEqual(['A']);

    order = [];
    scheduler.build();

    expect(scheduler.schedule).not.toBe(firstSchedule);

    await scheduler.run({});

    expect(order).toEqual(['A', 'B']);

    order = [];
    await firstSchedule.run({});

    expect(order).toEqual(['A']);
  });

  test('builds deferred changes before running', async () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A' });
    scheduler.build();

    const firstSchedule = scheduler.schedule;

    scheduler.add(bFn, { after: 'A' });

    await scheduler.run({});

    expect(scheduler.schedule).not.toBe(firstSchedule);
    expect(order).toEqual(['A', 'B']);
  });

  test('returns the canonical schedule when built', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn);

    expect(scheduler.build()).toBe(scheduler.schedule);
  });

  test('unregisters a runnable ID when the runnable is removed', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A' });
    scheduler.remove(aFn);
    scheduler.add(bFn, { id: 'A' });

    expect(scheduler.getRunnable('A')).toBe(bFn);
  });

  test('exposes the solved order on the built schedule', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A' });
    scheduler.add(bFn, { id: 'B', before: 'A' });

    const schedule = scheduler.build();

    expect(schedule).toBeInstanceOf(Schedule);
    expect(schedule.runnables).toEqual([bFn, aFn]);
    expect(Object.isFrozen(schedule.runnables)).toBe(true);
  });

  test('runs synchronously when no runnable is async', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn);

    expect(scheduler.run({})).toBeUndefined();
    expect(order).toEqual(['A']);
  });

  test('declares an update loop with stages', () => {
    const scheduler = new Scheduler();

    scheduler.createStage(['input', 'physics', 'render']);

    scheduler.add(aFn, { stage: 'render' });
    scheduler.add(bFn, { stage: 'input' });
    scheduler.add(cFn, { stage: 'physics' });

    scheduler.run({});

    expect(order).toEqual(['B', 'C', 'A']);
  });

  test('composes schedulers as single units', () => {
    const worldA = new Scheduler();
    const worldB = new Scheduler();

    worldA.add(aFn);
    worldA.add(bFn, { before: aFn });
    worldB.add(cFn);

    const root = new Scheduler();

    root.add(worldA, { after: worldB });
    root.add(worldB);
    root.add(dFn, { after: worldA });

    root.run({});

    expect(order).toEqual(['C', 'B', 'A', 'D']);
  });

  test('applies changes to a nested scheduler without rebuilding the parent', () => {
    const world = new Scheduler();
    const root = new Scheduler();

    world.add(aFn);
    root.add(world);

    const schedule = root.build();

    world.add(bFn, { before: aFn });
    root.run({});

    expect(order).toEqual(['B', 'A']);
    expect(root.schedule).toBe(schedule);
  });

  test('nests a scheduler that needs less context than its parent provides', () => {
    const seen: number[] = [];
    const world = new Scheduler<{ frame: number }>();
    const root = new Scheduler<{ frame: number; delta: number }>();

    world.add(({ frame }) => {
      seen.push(frame);
    });
    root.add(world);
    root.add(new Scheduler());

    root.run({ frame: 1, delta: 0 });

    expect(seen).toEqual([1]);
  });

  test('lists a nested scheduler as itself', () => {
    const world = new Scheduler();
    const root = new Scheduler();

    root.add(world, { id: 'world' });
    root.add(aFn, { after: 'world' });

    expect(root.getRunnable('world')).toBe(world);
    expect(root.build().runnables).toEqual([world, aFn]);
  });

  test('derives the context of a nested scheduler', () => {
    const seen: string[] = [];
    const world = new Scheduler<{ world: string }>();
    const root = new Scheduler<{ frame: number }>();

    world.add((context) => {
      seen.push(context.world);
    });
    root.add(world, { context: ({ frame }) => ({ world: `world-${frame}` }) });

    root.run({ frame: 1 });

    expect(seen).toEqual(['world-1']);
  });

  test('keeps the contents of a nested scheduler out of reach of its parent', () => {
    const world = new Scheduler();
    const root = new Scheduler();

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    world.add(aFn);
    root.add(world);
    root.add(bFn, { before: aFn });
    root.run({});

    expect(order).toEqual(['A', 'B']);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('A dependency is not in this scheduler')
    );
  });

  test('runs work after a tag only once every member has run, in any add order', () => {
    const adds: ((scheduler: Scheduler) => void)[] = [
      (scheduler) => scheduler.add(aFn, { tag: 'physics' }),
      (scheduler) => scheduler.add(new Scheduler().add(bFn), { tag: 'physics' }),
      (scheduler) => scheduler.add(cFn, { tag: 'physics' }),
      (scheduler) => scheduler.add(dFn, { after: 'physics' }),
    ];
    const orders = [
      [0, 1, 2, 3],
      [3, 0, 1, 2],
      [1, 3, 2, 0],
      [2, 1, 3, 0],
    ];

    for (const addOrder of orders) {
      const scheduler = new Scheduler();

      for (const index of addOrder) {
        adds[index](scheduler);
      }

      order = [];
      scheduler.run({});

      expect(order).toHaveLength(4);
      expect(order.at(-1)).toBe('D');
    }
  });

  test('scopes tags to the scheduler that declares them', () => {
    const world = new Scheduler();
    const root = new Scheduler();

    world.add(aFn, { tag: 'render' });
    world.add(bFn, { before: 'render' });

    root.add(cFn, { tag: 'render' });
    root.add(world, { after: 'render' });
    root.add(dFn, { before: 'render' });

    root.run({});

    expect(order).toEqual(['D', 'C', 'B', 'A']);
    expect(root.hasTag('render')).toBe(true);

    world.add(eFn, { tag: 'ai' });

    expect(root.hasTag('ai')).toBe(false);
  });

  test('orders nested schedulers with stages', () => {
    const physics = new Scheduler().add(bFn);
    const render = new Scheduler().add(cFn);
    const root = new Scheduler();

    root.createStage(['input', 'physics', 'render']);
    root.add(render, { stage: 'render' });
    root.add(physics, { stage: 'physics' });
    root.add(aFn, { stage: 'input' });

    root.run({});

    expect(order).toEqual(['A', 'B', 'C']);
  });

  test('breaks ties by priority, then by declaration order', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn, { priority: -1 });
    scheduler.add(bFn);
    scheduler.add(cFn, { priority: 1 });
    scheduler.add(dFn);

    scheduler.run({});
    expect(order).toEqual(['C', 'B', 'D', 'A']);
  });

  test('never lets priority override a constraint', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn);
    scheduler.add(bFn, { after: aFn, priority: 10 });
    scheduler.add(cFn, { priority: 5 });

    scheduler.run({});
    expect(order).toEqual(['C', 'A', 'B']);
  });

  test('ranks tagged units by priority like any other', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn, { priority: 1 });
    scheduler.add(bFn, { tag: 'physics', priority: 10 });

    scheduler.run({});
    expect(order).toEqual(['B', 'A']);
  });

  test('updates a unit in place, keeping its position among ties', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn).add(bFn).add(cFn);
    scheduler.update(bFn, { after: cFn });
    scheduler.run({});
    expect(order).toEqual(['A', 'C', 'B']);

    order = [];
    scheduler.update(bFn, {});
    scheduler.run({});
    expect(order).toEqual(['A', 'B', 'C']);
  });

  test('refuses the update that closes a cycle', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scheduler = new Scheduler();

    scheduler.add(aFn, { id: 'A' });
    scheduler.add(bFn, { id: 'B', after: 'A' });
    scheduler.update(aFn, { id: 'A', after: 'B' });
    scheduler.run({});

    expect(order).toEqual(['B']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Unit A would close a cycle'));
  });

  test('applies a changed policy', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn).add(bFn);
    scheduler.run({});

    order = [];
    scheduler.update(aFn, { policy: when(() => false) });
    scheduler.run({});
    expect(order).toEqual(['B']);
  });

  test('only updates a unit that was added', () => {
    const scheduler = new Scheduler();

    expect(() => scheduler.update(aFn, {})).toThrow('Unit is not in this scheduler');
  });

  test('runs a stage uninterrupted', () => {
    const scheduler = new Scheduler();

    scheduler.createStage('physics');
    scheduler.add(aFn, { stage: 'physics' });
    scheduler.add(bFn);
    scheduler.add(cFn, { stage: 'physics' });

    scheduler.run({});
    expect(order).toEqual(['A', 'C', 'B']);
  });

  test('orders work against a stage member as against the whole stage', () => {
    const scheduler = new Scheduler();

    scheduler.add(aFn, { after: 'B' });
    scheduler.createStage('physics');
    scheduler.add(bFn, { id: 'B', stage: 'physics' });
    scheduler.add(cFn, { stage: 'physics' });

    scheduler.run({});
    expect(order).toEqual(['B', 'C', 'A']);
  });

  test('refuses work that would have to run inside a stage it is not in', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scheduler = new Scheduler();

    scheduler.createStage('physics');
    scheduler.add(aFn, { id: 'A', stage: 'physics' });
    scheduler.add(bFn, { id: 'B', stage: 'physics', after: 'A' });
    scheduler.add(cFn, { id: 'C', after: 'A', before: 'B' });

    scheduler.run({});
    expect(order).toEqual(['A', 'B']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Unit C would close a cycle'));
  });

  test('repeats a stage as one block', () => {
    const scheduler = new Scheduler();

    scheduler.createStage('physics', { policy: repeat(() => 2) });
    scheduler.add(aFn, { stage: 'physics' });
    scheduler.add(bFn, { stage: 'physics' });
    scheduler.add(cFn);

    scheduler.run({});
    expect(order).toEqual(['A', 'B', 'A', 'B', 'C']);
  });

  test('nests stages', () => {
    const scheduler = new Scheduler();

    scheduler.createStage(['update', 'render']);
    scheduler.createStage('animation', { stage: 'update' });
    scheduler.add(aFn, { stage: 'render' });
    scheduler.add(bFn, { stage: 'animation' });
    scheduler.add(cFn, { stage: 'update' });

    scheduler.run({});
    expect(order).toEqual(['B', 'C', 'A']);
  });

  test('runs every unit of a large schedule', () => {
    const scheduler = new Scheduler();
    let count = 0;

    scheduler.add(Array.from({ length: 200 }, () => () => void count++));
    scheduler.run({});

    expect(count).toBe(200);
  });

  test('updates a stage in place', () => {
    const scheduler = new Scheduler();

    scheduler.createStage('update');
    scheduler.createStage('render');
    scheduler.add(aFn, { stage: 'update' });
    scheduler.add(bFn, { stage: 'render' });
    scheduler.run({});
    expect(order).toEqual(['A', 'B']);

    order = [];
    scheduler.updateStage('update', { after: 'render', policy: repeat(() => 2) });
    scheduler.run({});
    expect(order).toEqual(['B', 'A', 'A']);
  });

  test('runs the work of a removed stage outside any stage', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scheduler = new Scheduler();

    scheduler.createStage('physics', { policy: repeat(() => 2) });
    scheduler.add(aFn, { stage: 'physics' });
    scheduler.add(bFn);
    scheduler.removeStage('physics');
    scheduler.run({});

    expect(order).toEqual(['A', 'B']);
    expect(scheduler.hasStage('physics')).toBe(false);
  });
});
