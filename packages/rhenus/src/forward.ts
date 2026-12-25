import type { Emits, Hears } from "./bus.ts";
import type { ListenOptions } from "./dispatcher.ts";
import type { AnyEvent, Payload } from "./events.ts";
import { createSubscription } from "./subscription.ts";
import type { Subscription } from "./subscription.ts";

/** Events that can receive everything the events in `A` send. */
type Accepting<A> = { [K in keyof A]: (payload: Payload<A, K>) => unknown };

type NamesAccepting<B, P> = {
	[K in keyof B]: P extends Payload<B, K> ? K : never;
}[keyof B];

/**
 * Maps an event to the name to forward it as, or to a function that builds the event to
 * forward and may return `undefined` to drop it. Events without a route are not forwarded.
 */
export type Routes<A, B> = {
	readonly [K in keyof A]?:
		| NamesAccepting<B, Payload<A, K>>
		| ((payload: Payload<A, K>) => AnyEvent<B> | undefined);
};

type UntypedEvent = { readonly type: PropertyKey; readonly payload: unknown };
type UntypedRoute = PropertyKey | ((payload: unknown) => UntypedEvent | undefined);

/**
 * Sends events from one bus on to another, as part of the same emit: `emitAsync` waits for
 * both, and failures and cancellation belong to the original emitter. Replies do not travel
 * back.
 */
export function forward<A, B extends Accepting<A>>(from: Hears<A>, to: Emits<B>): Subscription;
export function forward<A, B>(
	from: Hears<A>,
	to: Emits<B>,
	routes: NoInfer<Routes<A, B>>,
	options?: Pick<ListenOptions, "signal">,
): Subscription;
export function forward(
	from: Hears<any>,
	to: Emits<any>,
	routes?: object,
	options?: Pick<ListenOptions, "signal">,
): Subscription {
	const listen = from["~listen"];
	const relay = to["~relay"];

	if (!routes) {
		return listen(
			undefined,
			({ type, payload }: UntypedEvent, { delivery }) => relay(type, payload, delivery),
			false,
			options,
		);
	}

	const subscriptions = Reflect.ownKeys(routes).flatMap((type) => {
		const route: UntypedRoute | undefined = Reflect.get(routes, type);
		if (route === undefined) return [];
		if (typeof route !== "function") {
			return listen(
				type,
				(payload, { delivery }) => relay(route, payload, delivery),
				false,
				options,
			);
		}

		return listen(
			type,
			(payload, { delivery }) => {
				const event = route(payload);

				return event && relay(event.type, event.payload, delivery);
			},
			false,
			options,
		);
	});

	return createSubscription(() => {
		for (const stop of subscriptions) stop();
	});
}
