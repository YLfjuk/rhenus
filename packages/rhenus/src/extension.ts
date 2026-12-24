import type { EmitOptions, ListenOptions, ReadResult } from "./dispatcher.ts";
import type { ListenerContext } from "./registration.ts";
import type { Subscription } from "./subscription.ts";

/** Events whose names and payloads are not checked. */
export type UntypedEvents = Record<PropertyKey, (payload: any) => any>;

/**
 * Describes what an extension adds to the types of a bus. Extend this interface and compute
 * each property from `this["events"]`.
 */
export interface ExtensionTypes {
	/** The declared events. `createBus` fills this in. */
	readonly events: unknown;
	/** Members added to the emitting half. */
	readonly emitter: unknown;
	/** Members added to the listening half. */
	readonly listener: unknown;
	/** The declared events with replies wrapped in `Read`, when the extension reads them. */
	readonly reads: unknown;
}

/** Intersecting sets `this["events"]`, which every other property is computed from. */
type Applied<X extends ExtensionTypes, M> = X & { readonly events: M };

export type AddedTo<X extends ExtensionTypes, M, Half extends "emitter" | "listener"> = Applied<
	X,
	M
>[Half];

export type ReadEvents<X extends ExtensionTypes, M> = unknown extends Applied<X, M>["reads"]
	? M
	: Applied<X, M>["reads"];

/** The emitting half as an extension sees it, which works for any events. */
export type UntypedEmitter = {
	readonly emit: (type: PropertyKey, payload?: unknown, options?: EmitOptions) => void;
	readonly emitAsync: (
		type: PropertyKey,
		payload?: unknown,
		options?: EmitOptions,
	) => Promise<any[]>;
};

/** The listening half as an extension sees it, which works for any events. */
export type UntypedListener = {
	readonly on: (
		type: PropertyKey,
		listener: (payload: any, context: ListenerContext) => unknown,
		options?: ListenOptions,
	) => Subscription;
	readonly onAny: (
		listener: (event: { type: any; payload: any }, context: ListenerContext) => unknown,
		options?: ListenOptions,
	) => Subscription;
	readonly once: (type: PropertyKey, options?: Pick<ListenOptions, "signal">) => Promise<any>;
};

export type ExtensionParts<X extends ExtensionTypes> = {
	/** Returns the members to add. Group them under one name to avoid collisions. */
	readonly emitter?: (emitter: UntypedEmitter) => AddedTo<X, UntypedEvents, "emitter"> & object;
	/** Returns the members to add. Group them under one name to avoid collisions. */
	readonly listener?: (
		listener: UntypedListener,
	) => AddedTo<X, UntypedEvents, "listener"> & object;
	/**
	 * Turns what a listener returned into its reply, or a promise of it. Throwing or rejecting
	 * fails the listener. Return values it does not recognize unchanged.
	 */
	readonly read?: ReadResult;
};

/** Runs once for each bus. Pass it to `createBus.extend`. */
export type Extension<X extends ExtensionTypes = ExtensionTypes> = {
	(): ExtensionParts<X>;
	/** Type-only. Lets TypeScript infer the types. */
	readonly "~types"?: X;
};
