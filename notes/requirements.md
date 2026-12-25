# rhenus requirements

rhenus is a typed event bus.

## Events

- An event map declares each event as a function from its payload to its reply. Event names
  are strings or symbols, and payloads are a single value.
- Event names, payloads, and replies are checked at compile time on every side of a bus.
- Event types belong to a bus. There is no global event map.

## Emitting

- `emit` runs listeners synchronously, in the order they were added, and does not wait for
  async ones.
- `emitAsync` resolves to a flat list of replies, never to promises inside a list.
- One failing listener never stops the others. Every failure is reported exactly once.
- An emitter can cancel an emit. Listeners that have not started are skipped, and running
  ones are signalled.

## Listening

- Each call that adds a listener returns its own subscription, whichever function it is given.
- A listener added during an emit waits for the next one. A listener removed during an emit
  does not run.
- A subscription stops by calling it, with `using`, or with an `AbortSignal`.
- Stopping signals the listener's running work, and the listener decides what to do. That
  signal never hides a later cancellation by the emitter.

## Composition

These must need only small amounts of code from users:

- Give a consumer only the emitting half, only the listening half, or the emitting half of
  one bus with the listening half of another. Both directions may share event names.
- Connect buses in layers, where each layer can rename, enrich, act on, drop, or pass on an
  event. Waiting, failures, and cancellation work through every layer.
- Put a private bus between two public ones, for a manager that keeps internal events to
  itself.
- Define a handler once and subscribe it many times, each time with context the emitter does
  not know about.
- Stop listeners on several buses together.

## Hooks and extensions

- Hooks observe every event and its outcome, and can replace a payload. They cannot block or
  delay an event.
- Extensions are chosen before a bus is created, and every bus from that factory has them.
- An extension adds members to the emitting half, the listening half, or both. Each half
  gets only its own members, and combining two halves keeps the members of both.
- An extension can change what an event's declared reply means, for listeners and for
  emitters, in types and at run time.
- The core exposes only platform types, such as `AbortSignal`, `Promise`, and `Disposable`,
  and has no dependencies. It uses each one only when a feature needs it, so buses work in any
  modern JavaScript runtime.

## Integrations

Each integration is a separate entry point with optional peer dependencies.

- React: hooks take the bus as an argument. An optional, typed provider supplies one from
  context. A hook follows its component when the bus changes.
- Effect: an extension that lets events declare an `Effect` as their reply. Listeners may
  return effects, and emitters get the success value. Helpers under `effect` emit, listen,
  await one event, and stream events. A declared error reaches `effect.emit` with its type,
  and any other failure is a defect. Listeners last as long as their scope, use services
  from the surrounding effect, and are interrupted when their signal aborts. Interrupting an
  emit cancels it.
- Devtools: hooks produce tool-independent records of events. TanStack Devtools is the first
  destination.

## Performance

- Emitting costs the same however many listeners other events have.
- Synchronous events create no promises or signals, including through layers.
- Adding and stopping a listener costs the same however many listeners a bus has.
- The types of a call cost the same however many events a bus declares. Types that accept any
  bus may grow in proportion to its events, but no faster.
