# Glossary

Directed splits scheduling into five domains. Each answers one question and stays out of the others. Every domain directed implements has a folder in `src`, and `scheduler.ts` is the composition root where they meet.

| Domain    | Answers                                        | Lives in                                    |
| --------- | ---------------------------------------------- | ------------------------------------------- |
| Order     | Where does a unit run relative to other units? | `src/order`                                 |
| Policy    | Whether and how often does a unit run?         | `src/policy`                                |
| Execution | How does a frame's sequence run?               | `src/execution`                             |
| Resources | What data do units read?                       | The app, or a runtime like pmndrs/scheduler |
| Driver    | When does a frame happen?                      | The app, or a runtime like pmndrs/scheduler |

No domain folder imports the composition root. Execution depends on nothing, Policy only on Execution, and Order is generic over units so it depends on neither.

## Composition

The `Scheduler` is where the domains meet. Units and constraints are declared into it, Order solves them into a sequence, Policy wraps each unit, and the result is a `Schedule` for Execution to run.

- **Unit**: anything added to a scheduler, either a runnable or a nested scheduler.
- **Scheduler**: the mutable handle units are declared into. It is itself a unit, so schedulers nest. A parent orders a nested scheduler as one unit and never sees inside it.
- **Build**: solves a scheduler and the changed schedulers nested in it. Solving is incremental: when every change lies within one stage, only that stage is solved again.
- **Update**: replaces a unit's or a stage's options in place. It keeps its position in declaration order, and counts as the newest declaration for cycles. A change to only policies or context swaps it in without solving again.

## Order

Solves declarations into a fixed sequence. Never decides whether something runs.

- **Tag**: an open label, created by giving work membership. Work can carry many, across stages. Ordering against a tag binds every member.
- **Stage**: a declared, ordered block of work that runs uninterrupted. Work belongs to at most one stage, and stages nest. Ordering against anything inside a stage orders against the whole stage, so work that would have to run inside a stage it is not in is refused. Unlike a nested scheduler, its work stays visible by name.
- **Dependency**: a before or after constraint naming a unit, id or tag in the same scheduler. One with no target is skipped until it has one.
- **Priority**: an integer that breaks ties and nothing else. Among the units whose constraints are met, the highest priority runs first, then the one declared first. It never overrides a constraint, and it only compares within one scheduler.
- **Refusal**: a unit or stage whose ordering would close a cycle is refused. Declarations are accepted in the order they were made, so the one that closes the cycle is refused, and the rest solve as if it had never been made. A refused unit does not run until the cycle is gone.

## Policy

Wraps a single unit's run. It decides whether the unit runs, how many times, and whether it hands the frame a promise. It never changes where the unit runs.

- **Policy**: `(run) => run`. Takes the unit's run and returns the run to use in its place, which calls the original zero or more times.
- **Stacking**: a list of policies applies outside in.
- A policy reads resources but never writes them. It may keep private state, and units that share an instance share that state.
- A skipped unit counts as done.
- Policies apply to units. A block of work is a unit only as a stage or a nested scheduler, so to govern a block, give the policy to one of those. Tags order work, they never group it for policy.

## Execution

Runs a solved sequence once per call. Never decides order or whether a unit runs.

- **Runnable**: a function that takes the context. What execution calls.
- **Schedule**: the immutable sequence a build produces, and the loop that runs it.
- A frame runs synchronously until a runnable returns a promise. From then on, the rest of that frame is awaited in order.

## Resources

Plain data carried in the context, such as clocks, timers and wake requests. Has no behavior.

- Advanced by ordinary runnables, usually in an early stage, so every unit reads the same values for the frame.
- A nested scheduler can run with a context derived from its parent's, which scopes its resources.

## Driver

Calls `run` on the root scheduler once per frame, from a loop, an event or a test. Directed has no driver. Decides when frames happen, never what runs in them.

## Context

The value passed to `run` and on to every unit. It is how resources reach units. It is not a domain of its own.
