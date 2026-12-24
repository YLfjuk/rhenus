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

const nobody: readonly Registration[] = [];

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

const rejectOnAbort = <T>(signal: AbortSignal, run: () => Promise<T>) =>
	new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
		void run()
			.then(resolve, reject)
			.finally(() => signal.removeEventListener("abort", onAbort));
	});

/** Delivers events without knowing their types. `createBus` adds the types. */
export const createDispatcher = (onError: (error: unknown) => void, read?: ReadResult) => {
	const byType = new Map<PropertyKey, Set<Registration>>();
	const forAll = new Set<Registration>();
	// Rebuilt lists replace cached ones, so an emit keeps the listeners it started with.
	const ordered = new Map<PropertyKey, readonly Registration[]>();
	let hooks: readonly RawHooks[] = [];
	let nextId = 0;

	const forgetOrder = (type: PropertyKey | undefined) => {
		if (type === undefined) ordered.clear();
		else ordered.delete(type);
	};

	const detach = (registration: Registration) => {
		if (!registration.listening) return;

		registration.listening = false;
		forgetOrder(registration.type);
		if (registration.type === undefined) {
			forAll.delete(registration);
			return;
		}

		const siblings = byType.get(registration.type);
		siblings?.delete(registration);
		if (siblings?.size === 0) byType.delete(registration.type);
	};

	const stop = (registration: Registration, reason: unknown) => {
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
		if (type === undefined) {
			forAll.add(registration);
		} else {
			const siblings = byType.get(type);
			if (siblings) siblings.add(registration);
			else byType.set(type, new Set([registration]));
		}
		forgetOrder(type);

		if (signal) {
			const onAbort = () => stop(registration, signal.reason);
			signal.addEventListener("abort", onAbort, { once: true });
			registration.unlink = () => signal.removeEventListener("abort", onAbort);
		}

		return createSubscription(() =>
			stop(registration, new DOMException("The subscription stopped", "AbortError")),
		);
	};

	const listenersOf = (type: PropertyKey): readonly Registration[] => {
		const cached = ordered.get(type);
		if (cached) return cached;

		const own = byType.get(type);
		// Do not cache a type nobody listens to; emitted names may be unbounded.
		if (!own) return forAll.size === 0 ? nobody : [...forAll];

		const listeners =
			forAll.size === 0 ? [...own] : [...own, ...forAll].toSorted((a, b) => a.id - b.id);
		ordered.set(type, listeners);

		return listeners;
	};

	const deliver = (
		type: PropertyKey,
		payload: unknown,
		delivery: Delivery,
		results: Pending[] | undefined,
	) => {
		for (const registration of listenersOf(type)) {
			if (delivery.emitSignal?.aborted) return;
			if (!registration.listening) continue;
			if (registration.once) detach(registration);

			// Rejecting with the reason of an aborted signal is how a listener reports that it
			// was cancelled, so it is not a failure.
			const failed = (error: unknown): undefined => {
				if (registration.once) registration.unlink?.();
				const { emitSignal } = delivery;
				if (emitSignal?.aborted && emitSignal.reason === error) return;
				if (registration.wasStoppedWith(error)) return;
				delivery.fail(error);
			};
			const settled = (reply: unknown): Settled => {
				if (registration.once) registration.unlink?.();

				return registration.replies ? { reply } : undefined;
			};

			try {
				const context = new DeliveryContext(registration, delivery);
				const returned = registration.run(
					registration.type === undefined ? { type, payload } : payload,
					context,
				);
				const result = read ? read(returned, context) : returned;
				if (isThenable(result)) {
					const pending = Promise.resolve(result).then(settled, failed);
					results?.push(pending);
				} else {
					const done = settled(result);
					results?.push(done);
				}
			} catch (error) {
				failed(error);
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
		const start = performance.now();
		let current = payload;
		for (const hook of active) {
			runHook(() => {
				const changed = hook.before?.({ type, payload: current });
				if (changed) current = changed.payload;
			});
		}

		if (!active.some((hook) => hook.after)) {
			deliver(type, current, delivery, results);
			return;
		}

		const errors: unknown[] = [];
		const own: Pending[] = [];
		const fail = (error: unknown) => {
			errors.push(error);
			delivery.fail(error);
		};
		deliver(type, current, { ...delivery, fail }, own);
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

		const run = async () => {
			const errors: unknown[] = [];
			const results: Pending[] = [];
			const fail = (error: unknown) => errors.push(error);
			dispatch(type, payload, { emitSignal: signal, fail, awaited: true }, results);
			const settled = await settle(results);
			if (errors.length > 0) {
				throw new AggregateError(
					errors,
					`${errors.length} listener(s) of "${String(type)}" failed`,
				);
			}

			return repliesOf(settled);
		};

		return signal ? rejectOnAbort(signal, run) : run();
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
		const reason = new DOMException("The bus was disposed", "AbortError");
		const own = [...byType.values()].flatMap((registrations) => [...registrations]);
		for (const registration of [...own, ...forAll]) stop(registration, reason);
	};

	return { listen, relay, emit, emitAsync, use, stopAll };
};

export type Dispatcher = ReturnType<typeof createDispatcher>;
