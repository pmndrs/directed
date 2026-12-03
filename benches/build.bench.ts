import { assert, bench, group } from '@pmndrs/labs';
import { Scheduler, type AddOptions, type Runnable } from '@directed/core';
import { counters, type Counter } from './fixtures';

// Building solves the declared constraints into a schedule. Each shape stresses
// a different part of the solve. A build only solves what changed, so every
// iteration renames the first runnable, which changes nothing about the order.
function rebuild(
  scheduler: Scheduler<Counter>,
  first: Runnable<Counter>,
  options: AddOptions<Counter> = {}
) {
  let flip = false;

  return () => {
    flip = !flip;
    scheduler.update(first, { ...options, id: flip ? 'first' : 'renamed' });
    return scheduler.build().runnables.length;
  };
}

group('build 1k runnables @build', () => {
  bench('independent', function* () {
    const runnables = counters(1000);
    const scheduler = new Scheduler<Counter>().add(runnables);

    const result = yield rebuild(scheduler, runnables[0]);

    assert.equal(result, 1000);
    return result;
  });

  bench('chain', function* () {
    const scheduler = new Scheduler<Counter>();
    const runnables = counters(1000);

    for (let i = 0; i < runnables.length; i++) {
      scheduler.add(runnables[i], i > 0 ? { after: runnables[i - 1] } : {});
    }

    const result = yield rebuild(scheduler, runnables[0]);

    assert.equal(result, 1000);
    return result;
  });

  bench('4 stages', function* () {
    const stages = ['input', 'physics', 'update', 'render'];
    const scheduler = new Scheduler<Counter>().createStage(stages);
    const runnables = counters(1000);

    for (let i = 0; i < runnables.length; i++) {
      scheduler.add(runnables[i], { stage: stages[i % stages.length] });
    }

    const result = yield rebuild(scheduler, runnables[0], { stage: stages[0] });

    assert.equal(result, 1000);
    return result;
  });

  bench('4 stages, mixed priorities', function* () {
    const stages = ['input', 'physics', 'update', 'render'];
    const scheduler = new Scheduler<Counter>().createStage(stages);
    const runnables = counters(1000);

    for (let i = 0; i < runnables.length; i++) {
      scheduler.add(runnables[i], { stage: stages[i % stages.length], priority: i % 7 });
    }

    const result = yield rebuild(scheduler, runnables[0], { stage: stages[0] });

    assert.equal(result, 1000);
    return result;
  });
});
