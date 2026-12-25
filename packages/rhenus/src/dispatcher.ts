import { createListenerIndex } from "./listener-index.ts";
import { DeliveryContext, Registration } from "./registration.ts";
import type { Delivery, ListenerContext, Run } from "./registration.ts";
import { createSubscription } from "./subscription.ts";
import type { Subscription } from "./subscription.ts";

export type EmitOptions = {
	/** Cancels the emit: skips listeners that have not started and signals the others. */
	readonly signal?: AbortSignal | undefined;
};

export type ListenOptions = {
	/** Stops listening when aborted. */
	readonly signal?: AbortSignal | undefined;
	/** Stops listening after one event, without aborting the work that event started. */
	readonly once?: boolean | undefined;
};

export type Outcome = {
	readonly replies: readonly unknown[];
	readonly errors: readonly unknown[];
	/** Milliseconds from the emit until every listener settled. */
	readonly duration: number;
};

type RawEvent = { readonly type: PropertyKey; readonly payload: unknown };

/** `any` accepts hooks written for any set of events. */
type RawHooks = {
	readonly before?: ((event: any) => RawEvent | void) | undefined;
	readonly after?: ((event: any, outcome: Outcome) => void) | undefined;
};

/** Turns what a listener returned into its reply, or a promise of it. */
export type ReadResult = (result: unknown, context: ListenerContext) => unknown;

/** Holds a reply, or `undefined` for a listener that failed or does not reply. */
type Settled = { readonly reply: unknown } | undefined;
type Pending = Settled | Promise<Settled>;

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
	typeof value === "object" &&
	value !== null &&
	"then" in value &&
	typeof value.then === "function";

const allSettled = (results: readonly Pending[]): results is readonly Settled[] =>
	!results.some((result) => result instanceof Promise);

const settle = (results: readonly Pending[]) =>
	Promise.all(results.map((result) => Promise.resolve(result)));

const repliesOf = (results: readonly Settled[]) =>
	results.flatMap((result) => (result ? [result.reply] : []));

const unlessAborted = <T>(signal: AbortSignal, work: Promise<T>) =>
	new Promise<T>((resolve, reject) => {
		// A listener may have aborted the signal while the event was being delivered.
		signal.throwIfAborted();
		const onAbort = () => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
		void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
	});

const subscriptionStopped = () => new DOMException("The subscription stopped", "AbortError");
const busDisposed = () => new DOMException("The bus was disposed", "AbortError");

const succeed = (registration: Registration, reply: unknown): Settled => {
	if (registration.once) registration.unlink?.();

	return registration.replies ? { reply } : undefined;
};

/**
 * Rejecting with the reason of an aborted signal is how a listener reports that it was
 * cancelled, so it is not a failure.
 */
const fail = (registration: Registration, delivery: Delivery, error: unknown): undefined => {
	if (registration.once) registration.unlink?.();
	const { emitSignal } = delivery;
	if (emitSignal?.aborted && emitSignal.reason === error) return;
	if (registration.wasStoppedWith(error)) return;
	delivery.fail(error);
};

/** Delivers events without knowing their types. `createBus` adds the types. */
export const createDispatcher = (onError: (error: unknown) => void, read?: ReadResult) => {
	const listeners = createListenerIndex();
	let hooks: readonly RawHooks[] = [];
	let nextId = 0;

	const detach = (registration: Registration) => {
		registration.listening = false;
		listeners.remove(registration);
	};

	const stop = (registration: Registration, reason: () => unknown) => {
		detach(registration);
		registration.stop(reason);
	};

	const listen = (
		type: PropertyKey | undefined,
		run: Run,
		replies: boolean,
		{ signal, once = false }: ListenOptions = {},
	): Subscription => {
		if (signal?.aborted) return createSubscription(() => {});

		const registration = new Registration({ id: nextId++, type, run, replies, once });
		listeners.add(registration);

		if (signal) {
			const onAbort = () => stop(registration, () => signal.reason);
			signal.addEventListener("abort", onAbort, { once: true });
			registration.unlink = () => signal.removeEventListener("abort", onAbort);
		}

		return createSubscription(() => stop(registration, subscriptionStopped));
	};

	const deliver = (
		type: PropertyKey,
		payload: unknown,
		delivery: Delivery,
		results: Pending[] | undefined,
	) => {
		for (const registration of listeners.find(type)) {
			if (delivery.emitSignal?.aborted) return;
			if (!registration.listening) continue;
			if (registration.once) detach(registration);

			try {
				const context = new DeliveryContext(registration, delivery);
				const returned = registration.run(
					registration.type === undefined ? { type, payload } : payload,
					context,
				);
				const result = read ? read(returned, context) : returned;
				const settled = isThenable(result)
					? Promise.resolve(result).then(
							(reply) => succeed(registration, reply),
							(error: unknown) => fail(registration, delivery, error),
						)
					: succeed(registration, result);
				results?.push(settled);
			} catch (error) {
				fail(registration, delivery, error);
			}
		}
	};

	const runHook = (hook: () => void) => {
		try {
			hook();
		} catch (error) {
			onError(error);
		}
	};

	const dispatch = (
		type: PropertyKey,
		payload: unknown,
		delivery: Delivery,
		results: Pending[] | undefined,
	) => {
		if (hooks.length === 0) {
			deliver(type, payload, delivery, results);
			return;
		}

		const active = hooks;
		const observed = active.some((hook) => hook.after);
		const start = observed ? performance.now() : 0;
		let current = payload;
		for (const hook of active) {
			runHook(() => {
				const changed = hook.before?.({ type, payload: current });
				if (changed) current = changed.payload;
			});
		}

		if (!observed) {
			deliver(type, current, delivery, results);
			return;
		}

		const errors: unknown[] = [];
		const own: Pending[] = [];
		const collect = (error: unknown) => {
			errors.push(error);
			delivery.fail(error);
		};
		deliver(type, current, { ...delivery, fail: collect, awaited: true }, own);
		results?.push(...own);

		const finish = (settled: readonly Settled[]) => {
			const outcome = {
				replies: repliesOf(settled),
				errors,
				duration: performance.now() - start,
			};
			for (const hook of active) {
				runHook(() => hook.after?.({ type, payload: current }, outcome));
			}
		};
		if (allSettled(own)) finish(own);
		else void settle(own).then(finish);
	};

	/** Continues another bus's emit here. Failures and cancellation stay with that emit. */
	const relay = (type: PropertyKey, payload: unknown, delivery: Delivery): unknown => {
		if (!delivery.awaited) {
			dispatch(type, payload, delivery, undefined);
			return undefined;
		}

		const results: Pending[] = [];
		dispatch(type, payload, delivery, results);

		return allSettled(results) ? undefined : settle(results);
	};

	const unawaited: Delivery = { emitSignal: undefined, fail: onError, awaited: false };

	const emit = (type: PropertyKey, payload?: unknown, { signal }: EmitOptions = {}) => {
		if (signal?.aborted) return;

		dispatch(
			type,
			payload,
			signal ? { ...unawaited, emitSignal: signal } : unawaited,
			undefined,
		);
	};

	const emitAsync = async (
		type: PropertyKey,
		payload?: unknown,
		{ signal }: EmitOptions = {},
	): Promise<any[]> => {
		signal?.throwIfAborted();

		const errors: unknown[] = [];
		const results: Pending[] = [];
		const collect = (error: unknown) => errors.push(error);
		dispatch(type, payload, { emitSignal: signal, fail: collect, awaited: true }, results);

		const settled = allSettled(results)
			? results
			: await (signal ? unlessAborted(signal, settle(results)) : settle(results));
		signal?.throwIfAborted();
		if (errors.length > 0) {
			throw new AggregateError(
				errors,
				`${errors.length} listener(s) of "${String(type)}" failed`,
			);
		}

		return repliesOf(settled);
	};

	const use = (hook: RawHooks): Subscription => {
		// A copy, so that adding the same hooks twice gives two subscriptions.
		const own = { ...hook };
		hooks = [...hooks, own];

		return createSubscription(() => {
			hooks = hooks.filter((other) => other !== own);
		});
	};

	const stopAll = () => {
		for (const registration of listeners.all()) stop(registration, busDisposed);
	};

	return { listen, relay, emit, emitAsync, use, stopAll };
};

export type Dispatcher = ReturnType<typeof createDispatcher>;
