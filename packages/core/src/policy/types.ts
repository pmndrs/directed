import type { Runnable } from '../execution/types';

/**
 * Decides whether, how often and how a unit runs, never where. It receives the
 * unit's run and the context, and calls run zero or more times. Returning a
 * promise makes the frame wait for it.
 */
export type Policy<Context = unknown> = (
  run: Runnable<Context>,
  context: Context
) => void | Promise<void>;

/** Policies apply outside in, so the first wraps all that follow. */
export type PolicyList<Context = unknown> = Policy<Context> | Policy<Context>[];

/** A policy that never reads the context, so it fits a unit of any context. */
export type AnyContextPolicy = <Context>(
  run: Runnable<Context>,
  context: Context
) => void | Promise<void>;

export type ErrorHandler = (error: unknown) => void;
