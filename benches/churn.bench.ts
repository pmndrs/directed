import { assert, bench, group } from '@pmndrs/labs';
import { Scheduler } from '@directed/core';
import { counters, flat, nested, type Counter } from './fixtures';

// Adding and removing work between frames, as components mounting and
// unmounting do. Each change forces a solve on the next run. In the nested
// tree only the changed world is solved again.

group('add and remove between runs, 128 runnables @churn', () => {
  bench('flat', function* () {
    const scheduler = flat(128);
    const context: Counter = { count: 0 };
    const extra = (context: Counter) => {
      context.count++;
    };
    scheduler.build();

    const result = yield () => {
      context.count = 0;
      scheduler.add(extra);
      scheduler.run(context);
      scheduler.remove(extra);
      scheduler.run(context);
      return context.count;
    };

    assert.equal(result, 257);
    return result;
  });

  bench('nested 8x16', function* () {
    const root = nested(8, 16);
    const world = flat(16);
    const context: Counter = { count: 0 };
    const extra = (context: Counter) => {
      context.count++;
    };
    root.add(world);
    root.build();

    const result = yield () => {
      context.count = 0;
      world.add(extra);
      root.run(context);
      world.remove(extra);
      root.run(context);
      return context.count;
    };

    assert.equal(result, 289);
    return result;
  });

  bench('in one stage of six, 1k', function* () {
    const stages = ['start', 'input', 'physics', 'update', 'render', 'finish'];
    const scheduler = new Scheduler<Counter>().createStage(stages);
    const context: Counter = { count: 0 };
    const extra = (context: Counter) => {
      context.count++;
    };

    counters(1000).forEach((runnable, i) => {
      scheduler.add(runnable, { stage: stages[i % stages.length] });
    });
    scheduler.build();

    const result = yield () => {
      context.count = 0;
      scheduler.add(extra, { stage: 'update' });
      scheduler.run(context);
      scheduler.remove(extra);
      scheduler.run(context);
      return context.count;
    };

    assert.equal(result, 2001);
    return result;
  });
});
