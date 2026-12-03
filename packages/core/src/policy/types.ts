import type { Runnable } from '../execution/types';

/**
 * Decides whether, how often and how a unit runs, never where. It takes the
 * unit's run and returns the run to use in its place, which calls the original
 * zero or more times. Returning a promise makes the frame wait for it.
 *
 * Each policy returns its own runnable, so every call is made from a site that
 * only ever sees one kind of policy, which lets the engine inline the chain.
 */
export type Policy<Context = unknown> = (run: Runnable<Context>) => Runnable<Context>;

/** Policies apply outside in, so the first wraps all that follow. */
export type PolicyList<Context = unknown> = Policy<Context> | Policy<Context>[];

/** A policy that never reads the context, so it fits a unit of any context. */
export type AnyContextPolicy = <Context>(run: Runnable<Context>) => Runnable<Context>;

export type ErrorHandler = (error: unknown) => void;
