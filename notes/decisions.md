# rhenus decisions and limitations

This file records the design decisions behind the [requirements](requirements.md), known
limitations, and work that is not done yet.

## Types

**Events as functions.** A function type states the payload and the reply in one place, and
works in a `type` or an `interface`. A single payload keeps room for the options argument.

**String-keyed brands.** `~emits` and `~hears` exist only as types, so TypeScript can infer
the events of a side. `~relay` and `~listen` are the internal functions that `forward` needs.
String keys, unlike unique symbols, are the same type in every installed copy of the package.

**Function properties.** Members are typed as properties rather than methods, because they do
not use `this` and are meant to be destructured and spread.

**Untyped dispatcher.** The dispatcher handles names and payloads without types. `createBus`,
`register`, and `forward` connect it to the event map.

## Emitting

**Failures after everyone runs.** `emit` reports each failure as it happens and `emitAsync`
collects them, so neither lets one listener decide whether another runs.

**Cancellation is not a failure.** A listener that rejects with the exact reason of one of its
aborted signals was cancelled. Any other error it throws while stopping is reported.

**Three signals.** An `AbortSignal` fires once. If one signal covered both causes, a listener
that ignored unsubscribing would never learn that the emitter cancelled. `signal` is the
convenient default, and `emitSignal` and `stopSignal` keep the causes apart.

**Signals and reasons on demand.** Signals are created when a listener reads them, and the
error that says why a listener stopped is created when something reads it. Creating either
costs more than a whole emit. This also means that emitting and listening need no web APIs
until a listener uses a signal.

**Work that finished stays finished.** If every listener replies synchronously, `emitAsync`
has its result before it returns. Cancelling after that does not change the result.

**`once` does not abort.** A listener that runs once has stopped listening, but its work is
wanted, so it is detached without aborting `stopSignal`. Stopping it explicitly while it runs
does abort.

## Composition

**Halves by spreading.** Members work without `this`, so `{ ...a.emitter, ...b.listener }`
needs no API of its own. `combine` exists for extensions that add the same name to both halves.

**Forwarding shares one emit.** A forwarded event keeps the original emit's signal, failure
handling, and waiting. Routes are a table rather than one mapping function, so a layer listens
only to the events it forwards.

**Replies stay in their bus.** Routes may change an event, so a reply from the next layer has
no reliable type in the first. A listener that needs one calls `emitAsync` on the next bus.

**The target must accept what the source sends.** Without routes, every payload of the source
must fit the same event of the target. The target may accept more payloads and more events.

**`after` waits for layers.** An `after` hook runs when forwarded listeners have settled too,
even for `emit`, so its errors and duration are complete.

**Hooks only observe and enrich.** A `before` hook runs synchronously, and an error in it is
reported without affecting the event. Dropping events is the job of a route.

## Extensions

**Chosen before a bus exists.** `createBus.extend` returns a new factory. A bus therefore has
one fixed type, both halves are extended consistently, and an extension can take part in how
events are declared and read. The two steps also let TypeScript infer the extensions while
the caller states the events.

**Types computed from the events.** `ExtensionTypes` is an interface whose properties refer to
`this["events"]`. Intersecting it with the declared events computes the members, and
intersecting several extensions merges them.

**`Read` separates two views of a reply.** A listener returns one type and an emitter gets
another, such as an `Effect` and its success value. The wrapper stays inside the event type, so
`Emitter`, `Listener`, `forward`, and the React hooks work on extended buses unchanged.

**Extensions run once per bus.** An extension can keep state for one bus, such as which
failures came from its own listeners.

**Declared errors only.** The type of `effect.emit` promises the errors of its own event. A
failure that the event does not declare, or that another bus forwarded, is a defect, because
nothing checked its type.

## Performance

**One list per event.** A bus keeps the ordered list of listeners for each event it emitted,
and drops the list when a listener is added or removed. Rebuilding it costs less than emitting
to the listeners in it.

**Types that resolve one event.** `Payload`, `Reply`, and `ListenerResult` match the event a
call names and no others. `forward` infers events from one type-only property of each half,
because inferring from every member evaluates every event.

**Checks.** Four tools cover different risks:

- `test/bus.oracle.test.ts` compares buses with a simple model over generated histories. It
  also limits the work each history may take, which `pnpm run test:gaps` measures while it
  looks for faults that the comparison would miss.
- `models/bus.tla.ts` runs the dispatcher through every order of a few actions, to find a
  listener list that missed a change.
- `bench/types.bench.ts` records the type instantiations of each API. The counts do not depend
  on the machine, so CI checks them.
- `bench/runtime.bench.ts` times common paths. It has no recorded results, because times
  depend on the machine.

## Limitations

- Reading `signal` when the emitter passed a signal is the slowest path, because it combines
  two signals. Reading `emitSignal` or `stopSignal` avoids that.
- Buses that forward to each other in a circle recurse until the stack overflows.
- `after` hooks never run for an emit with a listener that never settles.
- `emitAsync` rejects with an `AggregateError` that holds errors as `unknown`. Only
  `effect.emit` types them.
- `effect.emit` matches a failure to its cause by the error value. If a listener throws a value
  that equals another listener's declared error, both count as declared.
- Closing the scope of `effect.on` interrupts running handlers without waiting for them.
- Runtimes without `AbortSignal.any` cannot read `signal` in a listener when the emitter
  passed one. `emitSignal` and `stopSignal` work there.
- `using` and `Symbol.dispose` need a runtime or a polyfill that supports them.

## Not done yet

- A TanStack Devtools panel. Records reach its event bus, but nothing displays them.
- The first release. The package is `private` until then.
