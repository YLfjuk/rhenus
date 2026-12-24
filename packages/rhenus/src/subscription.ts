/** Stops listening when called, or when a `using` declaration goes out of scope. */
export type Subscription = Disposable & (() => void);

export const createSubscription = (stop: () => void): Subscription =>
	Object.assign(() => stop(), { [Symbol.dispose]: () => stop() });
