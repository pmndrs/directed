# Directed

📅 A flexible, minimal scheduler written in TypeScript. Directed is powered by a directed acyclic graph (DAG) allowing for dependency-based scheduling.

```
npm install directed
```

## Quickstart

```js
import { Scheduler } from 'directed'

const applyGravity = (state) => {}
const moveBody = (state) => {}

const scheduler = new Scheduler()
scheduler.add(moveBody)
scheduler.add(applyGravity, { before: moveBody })

scheduler.run(state)
```

### React

```js
import { Scheduler } from 'directed'
import { useScheduler } from 'directed/react'

const applyGravity = (state) => {}
const moveBody = (state) => {}

const scheduler = new Scheduler()

// You can create a hook bound to your scheduler.
function useMyScheduler(runnable, options) {
  return useScheduler(scheduler, runnable, options)
}

function Foo({ children }) {
  useMyScheduler(moveBody)
  useMyScheduler(applyGravity, { before: moveBody })

  return children
}
```

> [!TIP]
> See the [Scheduler tests](packages/core/tests/scheduler.test.ts) for more usage examples until the API documentation is complete.

## Lifecycle

> Declare → Build → Run

Declare. Register runnables, tags, and dependencies. This is the mutable phase. All changes to the scheduler happen here.

Build. Resolve and validate the declared dependencies before execution. The resulting schedule is an immutable snapshot of the declared work.

Run. Execute the built schedule once against a context. Runtime policy is applied as each runnable is executed.

## What's the big deal?

Scheduling update functions is simple when you have visibility of an entire static app, you just call them in the order required. The problem comes when the app scales and you no longer have full visibiilty, or if the app is dynamic and updates may or may not exist at any given time. You need to be confident that data is updated in the correct order at all times.

One solution is to arrange updates by a priority number. But this quickly gets back to needing visibility of the entire app, and the problem only gets worse with external libraries. As web devs we all remember the z-index wars.

The most flexible solution is to instead tell the scheduler the dependencies for each update and let it solve for the correct order for us. Any new insertions will respect the already defined dependencies.

Dependencies can be declared before their targets. Directed resolves and validates the complete graph when `build()` is called explicitly or when `run()` encounters deferred changes. An explicit build is useful when you want to validate and publish a new schedule before execution. A build atomically replaces `scheduler.schedule`.

A dependency with no target is not an error. Its ordering is skipped, with a warning in development, and applies on the next build that finds the target. This lets work declare its place before the work it refers to exists, as happens when components mount in any order.

```js
scheduler.add(B, { before: A, after: C })
scheduler.add(A)
scheduler.add(C)

scheduler.run(state)
// Executes with the order C -> B -> A
```

Work that would close a cycle is refused, with a warning in development. Everything else builds as if it had never been added, and it is accepted once the cycle is gone.

```js
scheduler.add(A, { before: B })
scheduler.add(B, { before: A })
scheduler.add(C)
// A -> C, and B is refused
```

Directed takes this a step further by allowing tags to be used as dependencies. This allows you to schedule without needing to know any of the internal functions.

```js
scheduler.add(A, { tag: 'render' })
scheduler.add(B, { before: 'render' })
scheduler.add(C, { after: 'render' })

scheduler.run(state)
// Executes with the order B -> A -> C
```

Tags are created implicitly when work is tagged. They carry no ordering of their own and members interleave freely by their own dependencies.

## Stages

When you want explicitly ordered groups, like a Unity-style update loop, declare stages. A stage is a tag with declared ordering, using the same before and after options as work. Its ordering binds every member, including members added later.

```js
scheduler.createStage(['input', 'update', 'render'])

scheduler.add(A, { tag: 'render' })
scheduler.add(B, { tag: 'input' })
scheduler.add(C, { tag: 'update' })

scheduler.run(state)
// Executes with the order B -> C -> A
```

An array declares a linear chain of stages. Options apply to the chain as a whole, so a chain can be inserted between existing stages.

Stages can be declared without visibility of the whole app. `scheduler.createStage('physics', { before: 'update' })` slots physics before update, no matter who declared update.

## Priority

Priority breaks ties between work that is free to run. Higher goes first.

```js
scheduler.add(A)
scheduler.add(B, { priority: 1 })
// B -> A
```

It never overrides a constraint.

```js
scheduler.add(A)
scheduler.add(B, { after: A, priority: 1 })
// A -> B
```

## Updating

Replace a unit's options in place. Options left out are cleared, and the unit keeps its position among ties.

```js
scheduler.add(A, { after: B })
scheduler.update(A, { after: C, priority: 1 })
```

`useScheduler` updates in place when its options change.

## Composition

A scheduler is a complete unit. Add one to another and the parent orders it as a single runnable, like a nested state machine. Larger behavior is built by composing small schedulers.

```js
const worldA = new Scheduler()
const worldB = new Scheduler()

const root = new Scheduler()
root.add(worldB)
root.add(worldA, { after: worldB })

root.run(state)
// Executes all of worldB, then all of worldA
```

A parent never sees inside a nested scheduler. Dependencies resolve only against the scheduler they are declared in, so work in one unit cannot order itself against work inside another. Such a reference finds no target and is skipped. Changes to a nested scheduler are solved by that scheduler alone and never rebuild its parent. Building the parent also solves every changed scheduler nested in it.

A nested scheduler runs with its parent's context when that provides everything it needs. Otherwise give it a context derived from the parent's.

```js
root.add(worldA, { context: (frame) => ({ ...frame, world: a }) })
```

## Policies

Order decides where work runs. A policy decides whether it runs, how often, and whether the frame waits for it. Give one, or a list that applies outside in.

```js
import { when, repeat, catchErrors, detach, exclusive } from 'directed'

scheduler.add(debugDraw, { policy: when((state) => state.debug) })
scheduler.add(physics, { policy: repeat((state) => state.fixed.steps) })
root.add(worldA, { policy: catchErrors((error) => report('A', error)) })
scheduler.add(saveProgress, { policy: detach(console.error) })
scheduler.add(streamAssets, { policy: exclusive(console.error) })
```

A skipped unit counts as done, so work after it still runs. Policies read state but never write it. Advance clocks and timers with ordinary work early in the order, so every unit sees the same values for the frame. A policy covers one unit, so to repeat or guard a group, nest it in a scheduler. A policy on a nested scheduler sees the context that scheduler runs with.

A policy is a function that receives the unit's run and the context.

```js
const when = (test) => (run, state) => (test(state) ? run(state) : undefined)
```

## API

> [!CAUTION]
> Not quite done yet! The mutable API can be found in [Scheduler](packages/core/src/scheduler.ts), and the immutable artifact in [Schedule](packages/core/src/execution/schedule.ts). The [glossary](packages/core/glossary.md) maps each domain to its folder.
