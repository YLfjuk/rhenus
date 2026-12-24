import { Cause, Effect, Exit, Queue, Stream } from "effect";
import type { Scope } from "effect";

import type { Extension, ExtensionTypes, ListenerContext, Payload, Read, Reply } from "./index.ts";

type AnyEffect = Effect.Effect<any, any, any>;

type Handled<A> = [A] extends [void] ? unknown : A;

type ReadEffect<F> = F extends (...args: infer P) => infer R
	? [R] extends [Effect.Effect<infer A, infer E, any>]
		? (...args: P) => Read<A | PromiseLike<A> | Effect.Effect<Handled<A>, E>, A>
		: F
	: F;

/** Events as a bus with the Effect extension reads them: an `Effect<A, E>` replies with `A`. */
export type EffectEvents<M> = { [K in keyof M]: ReadEffect<M[K]> };

type EventError<M, K extends keyof M> = M[K] extends (...args: any[]) => infer R
	? [R] extends [AnyEffect]
		? Effect.Error<R>
		: never
	: never;

type PayloadArgs<P> = undefined extends P ? [payload?: P] : [payload: P];

export type EffectEmitter<M> = {
	readonly effect: {
		/**
		 * Succeeds with the listeners' replies. Fails with the errors the event declares; any
		 * other failure is a defect. When several listeners fail, the cause has all of their
		 * errors. Interrupting this effect cancels the emit.
		 */
		readonly emit: <K extends keyof M>(
			type: K,
			...args: PayloadArgs<Payload<M, K>>
		) => Effect.Effect<Reply<EffectEvents<M>, K>[], EventError<M, K>>;
	};
};

export type EffectListener<M> = {
	readonly effect: {
		/**
		 * Listens until the scope closes, which also interrupts running handlers. Handlers use
		 * the services of the surrounding effect.
		 */
		readonly on: <K extends keyof M, R = never>(
			type: K,
			handler: (
				payload: Payload<M, K>,
				context: ListenerContext,
			) => Effect.Effect<Handled<Reply<EffectEvents<M>, K>>, EventError<M, K>, R>,
		) => Effect.Effect<void, never, R | Scope.Scope>;
		/** Succeeds with the next payload. */
		readonly next: <K extends keyof M>(type: K) => Effect.Effect<Payload<M, K>>;
		/** Emits every payload from when the stream starts. The buffer is unbounded. */
		readonly stream: <K extends keyof M>(type: K) => Stream.Stream<Payload<M, K>>;
	};
};

export interface EffectTypes extends ExtensionTypes {
	readonly emitter: EffectEmitter<this["events"]>;
	readonly listener: EffectListener<this["events"]>;
	readonly reads: EffectEvents<this["events"]>;
}

/** `effect.on` provides services, and the types rule them out for every other listener. */
const isRunnable = (value: unknown): value is Effect.Effect<unknown, unknown> =>
	Effect.isEffect(value);

/**
 * Lets events declare an `Effect` as their reply, lets listeners return effects, and adds
 * helpers under `effect`.
 */
export const effect: Extension<EffectTypes> = () => {
	// The causes behind the errors of each running `effect.emit`, found by its signal. They
	// belong to this bus, so a failure forwarded from another bus is a defect here.
	const causesByEmit = new WeakMap<AbortSignal, Map<unknown, Cause.Cause<any>>>();

	const run = async (
		listener: Effect.Effect<unknown, unknown>,
		{ signal, emitSignal }: ListenerContext,
	) => {
		const exit = await Effect.runPromiseExit(listener, { signal });
		if (Exit.isSuccess(exit)) return exit.value;
		if (signal.aborted && Cause.hasInterruptsOnly(exit.cause)) throw signal.reason;

		const error = Cause.squash(exit.cause);
		causesByEmit.get(emitSignal)?.set(error, exit.cause);
		throw error;
	};

	return {
		read: (result, context) => (isRunnable(result) ? run(result, context) : result),
		emitter: ({ emitAsync }) => ({
			effect: {
				emit: (type, payload?: unknown) =>
					Effect.callback<any[], any>((resume, signal) => {
						const causes = new Map<unknown, Cause.Cause<any>>();
						causesByEmit.set(signal, causes);
						const fail = (error: unknown) => {
							const errors = error instanceof AggregateError ? error.errors : [error];
							const reasons = errors.flatMap(
								(one) => (causes.get(one) ?? Cause.die(one)).reasons,
							);
							resume(Effect.failCause(Cause.fromReasons(reasons)));
						};
						void emitAsync(type, payload, { signal }).then(
							(replies) => resume(Effect.succeed(replies)),
							fail,
						);
					}),
			},
		}),
		listener: ({ on, once }) => ({
			effect: {
				on: (type, handler) =>
					Effect.contextWith((services) =>
						Effect.acquireRelease(
							Effect.sync(() =>
								on(type, (payload, context) =>
									Effect.provideContext(handler(payload, context), services),
								),
							),
							(stop) => Effect.sync(stop),
						).pipe(Effect.asVoid),
					),
				next: (type) => Effect.promise((signal) => once(type, { signal })),
				stream: (type) =>
					Stream.callback((queue) =>
						Effect.acquireRelease(
							Effect.sync(() =>
								on(type, (payload) => {
									Queue.offerUnsafe(queue, payload);
								}),
							),
							(stop) => Effect.sync(stop),
						),
					),
			},
		}),
	};
};
