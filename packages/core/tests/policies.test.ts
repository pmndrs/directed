import { describe, expect, test, vi } from 'vitest';
import { catchErrors, detach, exclusive, repeat, Scheduler, when, type Policy } from '../src';

type Frame = { awake: boolean; steps: number; order: string[] };

const frame = (values: Partial<Frame> = {}): Frame => ({
  awake: true,
  steps: 1,
  order: [],
  ...values,
});

const flush = () => new Promise((resolve) => setTimeout(resolve));

const push = (name: string) => (context: Frame) => {
  context.order.push(name);
};

describe('Policies', () => {
  test('a skipped unit counts as done', () => {
    const scheduler = new Scheduler<Frame>();
    const ai = push('ai');

    scheduler.add(ai, { policy: when((context) => context.awake) });
    scheduler.add(push('render'), { after: ai });

    const asleep = frame({ awake: false });
    scheduler.run(asleep);
    expect(asleep.order).toEqual(['render']);

    const awake = frame();
    scheduler.run(awake);
    expect(awake.order).toEqual(['ai', 'render']);
  });

  test('stacks policies outside in', () => {
    const scheduler = new Scheduler<Frame>();
    const trace =
      (name: string): Policy<Frame> =>
      (run) =>
      (context) => {
        context.order.push(`${name} in`);
        run(context);
        context.order.push(`${name} out`);
      };

    scheduler.add(push('unit'), { policy: [trace('outer'), trace('inner')] });

    const context = frame();
    scheduler.run(context);
    expect(context.order).toEqual(['outer in', 'inner in', 'unit', 'inner out', 'outer out']);
  });

  test('repeats a nested scheduler as one block, with its own context', () => {
    const physics = new Scheduler<Frame>().add(push('integrate')).add(push('collide'));
    const root = new Scheduler<{ physics: Frame }>();

    root.add(physics, {
      context: (context) => context.physics,
      policy: repeat((context) => context.steps),
    });

    const context = { physics: frame({ steps: 2 }) };
    root.run(context);
    expect(context.physics.order).toEqual(['integrate', 'collide', 'integrate', 'collide']);
  });

  test('contains errors so the rest of the schedule keeps running', () => {
    const scheduler = new Scheduler<Frame>();
    const onError = vi.fn();
    const broken = () => {
      throw new Error('broken');
    };

    scheduler.add(broken, { policy: catchErrors(onError) });
    scheduler.add(push('render'), { after: broken });

    const context = frame();
    scheduler.run(context);
    expect(context.order).toEqual(['render']);
    expect(onError).toHaveBeenCalledWith(new Error('broken'));
  });

  test('detached work does not make the frame wait', async () => {
    const scheduler = new Scheduler<Frame>();
    const onError = vi.fn();
    const save = () => Promise.reject(new Error('offline'));

    scheduler.add(save, { policy: detach(onError) });
    scheduler.add(push('render'), { after: save });

    const context = frame();
    expect(scheduler.run(context)).toBeUndefined();
    expect(context.order).toEqual(['render']);

    await flush();
    expect(onError).toHaveBeenCalledWith(new Error('offline'));
  });

  test('exclusive work skips frames while it runs, across units that share it', async () => {
    const scheduler = new Scheduler<Frame>();
    const loader = exclusive(vi.fn());
    let finish = () => {};
    const load = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    const loadMore = vi.fn(() => Promise.resolve());

    scheduler.add(load, { policy: loader });
    scheduler.add(loadMore, { policy: loader, after: load });

    scheduler.run(frame());
    scheduler.run(frame());
    expect(load).toHaveBeenCalledTimes(1);
    expect(loadMore).toHaveBeenCalledTimes(0);

    finish();
    await flush();

    scheduler.run(frame());
    expect(load).toHaveBeenCalledTimes(2);
  });
});
