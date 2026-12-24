import { createContext, use, useEffect, useEffectEvent } from "react";
import type { ReactNode } from "react";

import type { Listener, ListenerContext, ListenerResult, Payload } from "./index.ts";

/**
 * Listens while the component is mounted, and always calls the latest `listener`. Unmounting,
 * or changing `bus` or `type`, also aborts the listener's running work.
 */
export function useEvent<M, K extends keyof M>(
	bus: Listener<M>,
	type: K,
	listener: (payload: Payload<M, K>, context: ListenerContext) => ListenerResult<M, K>,
): void {
	const onEvent = useEffectEvent(listener);

	useEffect(() => bus.on(type, (payload, context) => onEvent(payload, context)), [bus, type]);
}

export type BusProviderProps<B> = {
	readonly bus: B;
	readonly children?: ReactNode;
};

/** Creates a provider and a hook for one type of bus, or for any side or combination. */
export function createBusContext<B extends object>() {
	const BusContext = createContext<B | undefined>(undefined);

	function BusProvider(props: BusProviderProps<B>): ReactNode {
		const { bus, children } = props;

		return <BusContext value={bus}>{children}</BusContext>;
	}

	function useBus(): B {
		const bus = use(BusContext);
		if (!bus) throw new Error("useBus needs a BusProvider above it");

		return bus;
	}

	return { BusProvider, useBus };
}
