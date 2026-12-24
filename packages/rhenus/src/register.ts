import { createBus } from "./bus.ts";
import type { BusOptions, Pair } from "./bus.ts";
import type { ListenerContext } from "./registration.ts";

/**
 * Creates one event from its handler. Each `subscribe` adds the handler with its own `this`,
 * and `emit` runs it for every subscription. Error messages use the function's name.
 */
export function register<P = undefined, R = unknown, C extends object = object>(
	handler: (this: C, payload: P, context: ListenerContext) => R,
	options?: BusOptions,
): Pair<C, P, R>;
export function register(
	handler: (this: object, payload: unknown, context: ListenerContext) => unknown,
	options?: BusOptions,
): Pair<object, any, unknown> {
	const bus = createBus<Record<string, (payload: any) => unknown>>(options);

	return bus.register(handler.name || "anonymous", handler);
}
