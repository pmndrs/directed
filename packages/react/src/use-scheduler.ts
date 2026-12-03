import type {
  AddOptions,
  AddSchedulerOptions,
  ProvidesContext,
  Runnable,
  ScheduleItem,
  Scheduler,
} from '@directed/core';
import { useLayoutEffect } from 'react';

/**
 * Adds a unit to a scheduler while the component is mounted. Changed options
 * update the unit in place, so it keeps its position among its peers.
 */
export function useScheduler<Context = unknown>(
  scheduler: Scheduler<Context>,
  runnable: Runnable<Context>,
  options?: AddOptions<Context>
): void;
export function useScheduler<Context, ChildContext>(
  scheduler: Scheduler<Context>,
  child: Scheduler<ChildContext> & ProvidesContext<Context, ChildContext>,
  options?: AddOptions<Context>
): void;
export function useScheduler<Context, ChildContext>(
  scheduler: Scheduler<Context>,
  child: Scheduler<ChildContext>,
  options: AddSchedulerOptions<Context, ChildContext>
): void;
export function useScheduler(
  scheduler: Scheduler<any>,
  item: ScheduleItem<any>,
  options?: AddOptions<any> | AddSchedulerOptions<any, any>
) {
  // The overloads above check the pairing, so items and options are passed
  // through as is.
  useLayoutEffect(() => {
    scheduler.add(item as Runnable<any>, options);

    return () => {
      scheduler.remove(item);
    };
    // Options are left out on purpose. The update below applies them, so
    // changing them never removes the unit.
  }, [item, scheduler]);

  // Runs after every render with fresh options. An update with unchanged
  // options does nothing, so this is cheap.
  useLayoutEffect(() => {
    scheduler.update(item as Runnable<any>, options);
  });
}
