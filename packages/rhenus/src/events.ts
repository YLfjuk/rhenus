type AnyFunction = (payload: any) => unknown;
type FunctionOf<T> = Extract<T, AnyFunction>;

/**
 * Checks that every event is declared as a function from its payload to its reply. Event
 * names are strings or symbols.
 */
export type EventMap<M> = {
	[K in keyof M]: K extends string | symbol ? AnyFunction : never;
};

export type Payload<M, K extends keyof M> =
	Parameters<FunctionOf<M[K]>> extends [] ? undefined : Parameters<FunctionOf<M[K]>>[0];

/**
 * Type-only. An extension declares an event as returning this when listeners return something
 * other than the reply that emitters get.
 */
export type Read<Result, R> = { readonly "~result": Result; readonly "~reply": R };

type ReplyOf<R> = R extends Read<unknown, infer Actual> ? Actual : Awaited<R>;

export type Reply<M, K extends keyof M> = ReplyOf<ReturnType<FunctionOf<M[K]>>>;

type ResultOf<R> = [R] extends [Read<infer Result, unknown>]
	? Result
	: [Awaited<R>] extends [void]
		? unknown
		: Awaited<R> | PromiseLike<Awaited<R>>;

/** What a listener may return. An event declared as returning `void` accepts anything. */
export type ListenerResult<M, K extends keyof M> = ResultOf<ReturnType<FunctionOf<M[K]>>>;

/** A union with one member per event, which narrows on `type`. */
export type AnyEvent<M> = {
	[K in keyof M]: { readonly type: K; readonly payload: Payload<M, K> };
}[keyof M];
