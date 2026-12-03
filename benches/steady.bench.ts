import { assert, bench, group } from '@pmndrs/labs';
import { Scheduler, when, type AddOptions } from '@directed/core';
import { counters, type Counter } from './fixtures';

// A frame where nothing changes. React calls update on every render with the
// same options, then the frame runs. Neither should allocate. The options are
// made once, so only the scheduler's own allocations are measured.

group('steady state, 128 runnables @steady', () => {
  bench('run with policies', function* () {
    const scheduler = new Scheduler<Counter>();
    const gate = when<Counter>(() => true);

    for (const runnable of counters(128)) {
      scheduler.add(runnable, { policy: gate });
    }

    const context: Counter = { count: 0 };
    scheduler.build();

    const result = yield () => {
      context.count = 0;
      scheduler.run(context);
      return context.count;
    };

    assert.equal(result, 128);
    return result;
  });

  bench('unchanged updates, then run', function* () {
    const scheduler = new Scheduler<Counter>().createStage(['input', 'update', 'render']);
    const runnables = counters(128);
    const gate = when<Counter>(() => true);
    const options: AddOptions<Counter>[] = runnables.map((_, i) => ({
      id: `job${i}`,
      stage: 'update',
      after: i > 0 ? [runnables[i - 1]] : [],
      priority: i % 3,
      policy: [gate],
    }));

    runnables.forEach((runnable, i) => scheduler.add(runnable, options[i]));

    const context: Counter = { count: 0 };
    scheduler.build();

    const result = yield () => {
      for (let i = 0; i < runnables.length; i++) {
        scheduler.update(runnables[i], options[i]);
      }

      context.count = 0;
      scheduler.run(context);
      return context.count;
    };

    assert.equal(result, 128);
    return result;
  });
});
