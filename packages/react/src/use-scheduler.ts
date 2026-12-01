import type {
  AddOptions,
  AddSchedulerOptions,
  ProvidesContext,
  Runnable,
  ScheduleItem,
  Scheduler,
} from '@directed/core';
import { useLayoutEffect } from 'react';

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
  useLayoutEffect(() => {
    // The overloads above check the pairing, so it is passed through as is.
    scheduler.add(item as Runnable<any>, options);

    return () => {
      scheduler.remove(item);
    };
  }, [item, scheduler]);
}
