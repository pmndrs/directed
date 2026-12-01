import { assert, bench, group } from '@pmndrs/labs';
import { flat, nested, type Counter } from './fixtures';

// Running a built schedule is the per-frame path. Flat and nested hold the same
// 128 runnables, so the difference is the cost of nesting.

group('run 128 runnables @run', () => {
  bench('flat', function* () {
    const scheduler = flat(128);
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

  bench('flat schedule', function* () {
    const schedule = flat(128).build();
    const context: Counter = { count: 0 };

    const result = yield () => {
      context.count = 0;
      schedule.run(context);
      return context.count;
    };

    assert.equal(result, 128);
    return result;
  });

  bench('nested 8x16', function* () {
    const scheduler = nested(8, 16);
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
});
