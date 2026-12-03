/** A unit of work. Returning a promise makes the frame wait for it. */
export type Runnable<Context = unknown> = (context: Context) => void | Promise<void>;
