import { assert, bench, group } from '@pmndrs/labs';
import { Scheduler } from '@directed/core';
import { counters, type Counter } from './fixtures';

// Building solves the declared constraints into a schedule. Each shape stresses
// a different part of the solve.

group('build 1k runnables @build', () => {
  bench('independent', function* () {
    const scheduler = new Scheduler<Counter>().add(counters(1000));

    const result = yield () => scheduler.build().runnables.length;

    assert.equal(result, 1000);
    return result;
  });

  bench('chain', function* () {
    const scheduler = new Scheduler<Counter>();
    const runnables = counters(1000);

    for (let i = 0; i < runnables.length; i++) {
      scheduler.add(runnables[i], i > 0 ? { after: runnables[i - 1] } : {});
    }

    const result = yield () => scheduler.build().runnables.length;

    assert.equal(result, 1000);
    return result;
  });

  bench('4 stages', function* () {
    const stages = ['input', 'physics', 'update', 'render'];
    const scheduler = new Scheduler<Counter>().createStage(stages);
    const runnables = counters(1000);

    for (let i = 0; i < runnables.length; i++) {
      scheduler.add(runnables[i], { tag: stages[i % stages.length] });
    }

    const result = yield () => scheduler.build().runnables.length;

    assert.equal(result, 1000);
    return result;
  });

  bench('4 stages, mixed priorities', function* () {
    const stages = ['input', 'physics', 'update', 'render'];
    const scheduler = new Scheduler<Counter>().createStage(stages);
    const runnables = counters(1000);

    for (let i = 0; i < runnables.length; i++) {
      scheduler.add(runnables[i], { tag: stages[i % stages.length], priority: i % 7 });
    }

    const result = yield () => scheduler.build().runnables.length;

    assert.equal(result, 1000);
    return result;
  });
});
