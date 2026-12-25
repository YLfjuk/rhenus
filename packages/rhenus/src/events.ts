type AnyFunction = (payload: any) => unknown;

/**
 * Checks that every event is declared as a function from its payload to its reply. Event
 * names are strings or symbols.
 */
export type EventMap<M> = {
	[K in keyof M]: K extends string | symbol ? AnyFunction : never;
};

// Payload, Reply, and ListenerResult resolve only the event a call names, so the types of a
// call cost the same however many events a bus declares. `pnpm run bench:types` checks this.

/** `undefined` for an event declared without a payload. */
export type Payload<M, K extends keyof M> = {
	// Going through each name keeps this linear when TypeScript asks for all names at once.
	[Name in K]: M[Name] extends (...args: infer A) => unknown ? A[0] : never;
}[K];

/**
 * Type-only. An extension declares an event as returning this when listeners return something
 * other than the reply that emitters get.
 */
export type Read<Result, R> = { readonly "~result": Result; readonly "~reply": R };

export type Reply<M, K extends keyof M> = M[K] extends (...args: any) => infer R
	? R extends Read<unknown, infer Actual>
		? Actual
		: Awaited<R>
	: never;

/** What a listener may return. An event declared as returning `void` accepts anything. */
export type ListenerResult<M, K extends keyof M> = M[K] extends (...args: any) => infer R
	? [R] extends [Read<infer Result, unknown>]
		? Result
		: [Awaited<R>] extends [void]
			? unknown
			: Awaited<R> | PromiseLike<Awaited<R>>
	: never;

/** A union with one member per event, which narrows on `type`. */
export type AnyEvent<M> = {
	[K in keyof M]: { readonly type: K; readonly payload: Payload<M, K> };
}[keyof M];
