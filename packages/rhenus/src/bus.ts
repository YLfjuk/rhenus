import { combine } from "./combine.ts";
import { createDispatcher } from "./dispatcher.ts";
import type { Dispatcher, EmitOptions, ListenOptions, Outcome, ReadResult } from "./dispatcher.ts";
import type { AnyEvent, EventMap, ListenerResult, Payload, Reply } from "./events.ts";
import type { AddedTo, Extension, ExtensionTypes, ReadEvents, UntypedEvents } from "./extension.ts";
import type { ListenerContext } from "./registration.ts";
import type { Subscription } from "./subscription.ts";

export type EmitArgs<P> = undefined extends P
	? [payload?: P, options?: EmitOptions]
	: [payload: P, options?: EmitOptions];

/** The half of a bus that sends events. */
export type Emitter<M> = {
	/** Type-only. Lets TypeScript infer the events. */
	readonly "~emits"?: M;
	readonly "~relay": Dispatcher["relay"];
	/**
	 * Runs the listeners synchronously and does not wait for async ones. Failures go to the
	 * bus's `onError`.
	 */
	readonly emit: <K extends keyof M>(type: K, ...args: EmitArgs<Payload<M, K>>) => void;
	/**
	 * Resolves to the listeners' replies, in the order they were added. Rejects with an
	 * `AggregateError` after every listener settles if any of them failed, and with the
	 * signal's reason as soon as the emit is cancelled.
	 */
	readonly emitAsync: <K extends keyof M>(
		type: K,
		...args: EmitArgs<Payload<M, K>>
	) => Promise<Reply<M, K>[]>;
};

/** The half of a bus that receives events. */
export type Listener<M> = {
	/** Type-only. Lets TypeScript infer the events. */
	readonly "~hears"?: M;
	readonly "~listen": Dispatcher["listen"];
	readonly on: <K extends keyof M>(
		type: K,
		listener: (payload: Payload<M, K>, context: ListenerContext) => ListenerResult<M, K>,
		options?: ListenOptions,
	) => Subscription;
	/** `emitAsync` waits for these listeners too, but ignores what they return. */
	readonly onAny: (
		listener: (event: AnyEvent<M>, context: ListenerContext) => unknown,
		options?: ListenOptions,
	) => Subscription;
	/** Resolves to the next payload. Rejects with the signal's reason if it aborts first. */
	readonly once: <K extends keyof M>(
		type: K,
		options?: Pick<ListenOptions, "signal">,
	) => Promise<Payload<M, K>>;
};

/**
 * What `forward` needs of each half. Inferring events from these costs far less than from
 * every member of a half.
 */
export type Emits<M> = Pick<Emitter<M>, "~emits" | "~relay">;
export type Hears<M> = Pick<Listener<M>, "~hears" | "~listen">;

/** Hooks run in the order they were added. One that throws is reported and skipped. */
export type Hooks<M> = {
	/** Runs before the listeners. Return an event to replace the payload. */
	readonly before?: ((event: AnyEvent<M>) => AnyEvent<M> | void) | undefined;
	/** Runs after every listener settles. */
	readonly after?: ((event: AnyEvent<M>, outcome: Outcome) => void) | undefined;
};

export type Pair<C, P, R> = {
	readonly emit: (...args: EmitArgs<P>) => void;
	readonly emitAsync: (...args: EmitArgs<P>) => Promise<Awaited<R>[]>;
	/** Adds the handler with `context` as its `this`. */
	readonly subscribe: (
		...args: object extends C
			? [context?: C, options?: ListenOptions]
			: [context: C, options?: ListenOptions]
	) => Subscription;
};

type Whole<M, E, L> = E &
	L &
	Disposable & {
		readonly emitter: E;
		readonly listener: L;
		readonly use: (hooks: Hooks<M>) => Subscription;
		/** Defines a handler once, to subscribe many times with a different `this`. */
		readonly register: <K extends keyof M, C extends object = object>(
			type: K,
			handler: (
				this: C,
				payload: Payload<M, K>,
				context: ListenerContext,
			) => ListenerResult<M, K>,
		) => Pair<C, Payload<M, K>, Reply<M, K>>;
	};

/** `X` lists the extensions of the `createBus` that made the bus. */
export type Bus<M, X extends ExtensionTypes = ExtensionTypes> = Whole<
	ReadEvents<X, M>,
	Emitter<ReadEvents<X, M>> & AddedTo<X, M, "emitter">,
	Listener<ReadEvents<X, M>> & AddedTo<X, M, "listener">
>;

export type BusOptions = {
	/**
	 * Receives failures from `emit` and from hooks. By default they are thrown as uncaught
	 * errors.
	 */
	readonly onError?: ((error: unknown) => void) | undefined;
};

export type CreateBus<X extends ExtensionTypes = ExtensionTypes> = {
	<M extends EventMap<M>>(options?: BusOptions): Bus<M, X>;
	/** Returns a `createBus` whose buses also have this extension. */
	readonly extend: <Y extends ExtensionTypes>(extension: Extension<Y>) => CreateBus<X & Y>;
};

type UntypedEmitArgs = [payload?: any, options?: EmitOptions];

const throwUncaught = (error: unknown) => {
	queueMicrotask(() => {
		throw error;
	});
};

const composeReads = (reads: readonly ReadResult[]): ReadResult | undefined =>
	reads.length === 0
		? undefined
		: (result, context) => reads.reduce((value, read) => read(value, context), result);

const makeBus = (
	extensions: readonly Extension<any>[],
	{ onError = throwUncaught }: BusOptions = {},
): Bus<UntypedEvents> => {
	// Each bus gets its own parts, so an extension can keep state for one bus.
	const parts = extensions.map((extension) => extension());
	const read = composeReads(parts.flatMap((part) => part.read ?? []));
	const dispatcher = createDispatcher(onError, read);

	const baseEmitter: Emitter<UntypedEvents> = {
		"~relay": dispatcher.relay,
		emit: dispatcher.emit,
		emitAsync: dispatcher.emitAsync,
	};

	const baseListener: Listener<UntypedEvents> = {
		"~listen": dispatcher.listen,
		on: (type, run, options) => dispatcher.listen(type, run, true, options),
		onAny: (run, options) => dispatcher.listen(undefined, run, false, options),
		once: (type, { signal } = {}) =>
			new Promise((resolve, reject) => {
				if (signal?.aborted) {
					reject(signal.reason);
					return;
				}

				const onAbort = () => {
					stop();
					reject(signal?.reason);
				};
				const receive = (payload: any) => {
					signal?.removeEventListener("abort", onAbort);
					resolve(payload);
				};
				const stop = dispatcher.listen(type, receive, false, { once: true });
				signal?.addEventListener("abort", onAbort, { once: true });
			}),
	};

	const emitter = parts.reduce(
		(side, part) => (part.emitter ? combine(side, part.emitter(baseEmitter)) : side),
		baseEmitter,
	);
	const listener = parts.reduce(
		(side, part) => (part.listener ? combine(side, part.listener(baseListener)) : side),
		baseListener,
	);

	return {
		...combine(emitter, listener),
		emitter,
		listener,
		use: dispatcher.use,
		register: (
			type,
			handler: (this: any, payload: any, context: ListenerContext) => unknown,
		) => ({
			emit: (...args: UntypedEmitArgs) => dispatcher.emit(type, ...args),
			emitAsync: (...args: UntypedEmitArgs) => dispatcher.emitAsync(type, ...args),
			subscribe: (...[context, options]) =>
				dispatcher.listen(
					type,
					(payload, meta) => handler.call(context ?? {}, payload, meta),
					true,
					options,
				),
		}),
		[Symbol.dispose]: dispatcher.stopAll,
	};
};

function createFactory<X extends ExtensionTypes>(
	extensions: readonly Extension<any>[],
): CreateBus<X>;
function createFactory(extensions: readonly Extension<any>[]): CreateBus<any> {
	return Object.assign((options?: BusOptions) => makeBus(extensions, options), {
		extend: (extension: Extension<any>) => createFactory([...extensions, extension]),
	});
}

/**
 * Creates a bus for one set of events. `createBus.extend(extension)` returns a `createBus`
 * with more features.
 */
export const createBus: CreateBus = /* @__PURE__ */ createFactory([]);
