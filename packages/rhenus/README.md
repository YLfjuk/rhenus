# rhenus

A typed event bus. It splits into an emitting half and a listening half, connects to other
buses in layers, and cancels work with `AbortSignal`. It has no dependencies and works in
browsers, Node.js 22 or later, Bun, and Deno.

## Install

```sh
npm install rhenus
```

## Listen and emit

Describe each event as a function from its payload to the reply its listeners give:

```ts
import { createBus } from "rhenus";

type Events = {
	save: (doc: Doc) => number;
	toast: (text: string) => void;
	close: () => boolean;
};

const bus = createBus<Events>();

const stop = bus.on("toast", (text) => show(text));
bus.on("save", async (doc) => write(doc));

bus.emit("toast", "Hello");
const sizes = await bus.emitAsync("save", doc); // number[]

stop();
```

`emit` runs listeners synchronously and does not wait for async ones. `emitAsync` waits for
every listener and resolves to their replies, in the order the listeners were added.

`bus.once("toast")` resolves to the next payload, and `bus.onAny` hears every event.

### Stop listening

Each `on` call returns its own subscription. Call it, declare it with `using`, or pass a
signal to stop several listeners together:

```ts
const session = new AbortController();
const { signal } = session;

bus.on("toast", show, { signal });
bus.on("close", () => true, { signal });

session.abort();
```

### Handle failures

One failing listener does not stop the others. `emitAsync` rejects with an `AggregateError`
after all of them settle. Failures from `emit` go to `onError`, and are thrown as uncaught
errors without it:

```ts
const bus = createBus<Events>({ onError: (error) => console.error(error) });
```

## Cancel

Pass a signal to an emit to cancel it. `emitAsync` rejects at once, and listeners that have
not started are skipped. Running listeners receive a signal:

```ts
bus.on("save", async (doc, { signal }) => upload(doc, { signal }));

const request = new AbortController();
const sizes = bus.emitAsync("save", doc, { signal: request.signal });

request.abort();
```

A listener receives three signals:

| Signal       | Aborts when                                      |
| ------------ | ------------------------------------------------ |
| `signal`     | the emitter cancels or the listener stops        |
| `emitSignal` | the emitter cancels                              |
| `stopSignal` | the listener stops, for example by unsubscribing |

Use `emitSignal` to finish work after unsubscribing and still respect the emitter. A
listener that rejects with the signal's reason, as `fetch` does, is not reported as a
failure.

Calling `stop` inside a listener aborts that listener's own `signal`. To listen for one event
without that, pass `{ once: true }`.

## Share half a bus

`bus.emitter` can only emit, and `bus.listener` can only listen. Spread halves of two buses
together to give each side its own direction. The same event name can carry different
payloads each way:

```ts
type ToSystem = { save: (doc: Doc) => number };
type ToUser = { save: (result: { ok: boolean }) => void };

const toSystem = createBus<ToSystem>();
const toUser = createBus<ToUser>();

export const consumer = { ...toSystem.emitter, ...toUser.listener };
export const system = { ...toUser.emitter, ...toSystem.listener };

consumer.on("save", ({ ok }) => show(ok ? "Saved" : "Failed"));
consumer.emit("save", doc);
```

## Connect buses

`forward` sends events from one bus on to another. Each route renames an event or builds the
next one. Events without a route, and routes that return `undefined`, are not forwarded:

```ts
import { createBus, forward } from "rhenus";

type Core = {
	store: (doc: Doc) => void;
	stored: (id: string) => void;
};

const core = createBus<Core>();

forward(toSystem, core, { save: "store" });
forward(core, toUser, {
	stored: () => ({ type: "save", payload: { ok: true } }),
});
```

A forwarded event belongs to the original emit. `emitAsync` waits for every layer, and
failures and cancellation go to the original emitter. Replies do not travel back.

## Subscribe one handler many times

`register` defines an event from its handler. Each subscriber supplies its own `this`, which
the emitter does not need to know:

```ts
import { register } from "rhenus";

const { emit, subscribe } = register(function notify(this: { windowId: string }, text: string) {
	showIn(this.windowId, text);
});

subscribe({ windowId: "main" });
subscribe({ windowId: "settings" });

emit("Saved"); // runs once for each window
```

The handler must be a `function`, because arrow functions have no `this` of their own. Use
`bus.register("toast", handler)` to do the same with an event of an existing bus.

## Observe and enrich

`use` adds hooks around every event of a bus. `before` may return an event with a new
payload, and `after` receives the outcome. Hooks cannot block an event:

```ts
const stopLogging = bus.use({
	before: (event) => console.log(event.type, event.payload),
	after: (event, { replies, errors, duration }) =>
		console.log(event.type, replies, errors, duration),
});

bus.use({
	before: (event) =>
		event.type === "toast" ? { ...event, payload: event.payload.trim() } : undefined,
});
```

## React

Install `react` 19.2 or later. `useEvent` listens while the component is mounted and always
calls the latest function. Unmounting aborts the listener's `signal`:

```tsx
import { useEvent } from "rhenus/react";

function Toasts() {
	const [text, setText] = useState("");
	useEvent(bus, "toast", setText);

	return <p>{text}</p>;
}
```

To supply a bus from context instead of importing it, create a typed provider:

```tsx
import { createBusContext, useEvent } from "rhenus/react";

const { BusProvider, useBus } = createBusContext<typeof consumer>();

function SaveStatus() {
	const [ok, setOk] = useState(false);
	useEvent(useBus(), "save", (result) => setOk(result.ok));

	return <p>{ok ? "Saved" : "Not saved"}</p>;
}

const app = (
	<BusProvider bus={consumer}>
		<SaveStatus />
	</BusProvider>
);
```

## Effect

Install `effect` 4.2.2 or later and extend `createBus`. Events can then declare an `Effect` as their
reply, including the errors that listeners may fail with:

```ts
import { Data, Effect } from "effect";

import { createBus } from "rhenus";
import { effect } from "rhenus/effect";

class DiskFull extends Data.TaggedError("DiskFull") {}

type Files = {
	save: (doc: Doc) => Effect.Effect<number, DiskFull>;
};

const createEffectBus = createBus.extend(effect);
const files = createEffectBus<Files>();

files.on("save", (doc) => (doc.title ? Effect.succeed(doc.title.length) : new DiskFull()));

const sizes = files.effect.emit("save", doc); // Effect<number[], DiskFull>
const plain = files.emitAsync("save", doc); // Promise<number[]>
```

| Helper                | Result                                                                  |
| --------------------- | ----------------------------------------------------------------------- |
| `effect.emit(type)`   | The replies. Fails with declared errors; other failures are defects.    |
| `effect.on(type)`     | Listens until the scope closes, with the surrounding effect's services. |
| `effect.next(type)`   | The next payload.                                                       |
| `effect.stream(type)` | A stream of payloads.                                                   |

Interrupting `effect.emit` cancels the emit, and cancelling an emit interrupts the effects
that listeners returned.

## Devtools

`tanstackDevtools` returns hooks that send a record of every event to
[TanStack Devtools](https://tanstack.com/devtools) in development. Install
`@tanstack/devtools-event-client` to use it. Records arrive as `rhenus:event` on the devtools
event bus; there is no panel for them yet:

```ts
import { tanstackDevtools } from "rhenus/tanstack-devtools";

bus.use(tanstackDevtools({ name: "app" }));
```

To send the same records elsewhere, use `record`:

```ts
import { record } from "rhenus/devtools";

bus.use(record({ name: "app", send: (event) => console.log(event) }));
```

## Write an extension

An extension adds members to the buses of a factory. It is chosen before a bus is created, and
runs once for each bus. Describe the members it adds, computed from the declared events:

```ts
import { createBus } from "rhenus";
import type { Extension, ExtensionTypes } from "rhenus";

type History<M> = { history: { types: () => (keyof M)[] } };

interface HistoryTypes extends ExtensionTypes {
	readonly listener: History<this["events"]>;
}

const history: Extension<HistoryTypes> = () => ({
	listener: ({ onAny }) => {
		const heard: any[] = [];
		onAny((event) => heard.push(event.type));

		return { history: { types: () => heard } };
	},
});

const createRecordedBus = createBus.extend(history);
const recorded = createRecordedBus<Events>();

recorded.history.types(); // ("save" | "toast" | "close")[]
```

Return `emitter` to add members to the emitting half. Return `read`, and describe `reads`, to
change what listeners may return for an event, as the Effect extension does.

When an extension adds a name to both halves, a spread keeps only the last one. Use `combine`
to keep the members of both:

```ts
import { combine } from "rhenus";

const side = combine(files.emitter, recorded.listener);
```

## License

[MIT](../../LICENSE)
