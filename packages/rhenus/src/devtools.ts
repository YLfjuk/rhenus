import type { Hooks } from "./index.ts";

export type EventRecord = {
	/** Unique among all recorded buses on this page or in this process. */
	readonly id: number;
	readonly bus: string;
	readonly type: string;
	readonly payload: unknown;
	/** Milliseconds since the Unix epoch. */
	readonly startedAt: number;
	/** Milliseconds from the emit until every listener settled. */
	readonly duration: number;
	readonly replies: readonly unknown[];
	readonly errors: readonly unknown[];
};

export type RecordOptions = {
	/** Tells the records of several buses apart. */
	readonly name: string;
	readonly send: (record: EventRecord) => void;
};

let nextId = 0;

/** Creates hooks that send one record per event, after all of its listeners settle. */
export const record = ({ name, send }: RecordOptions): Hooks<any> => ({
	after: (
		{ type, payload }: { type: PropertyKey; payload: unknown },
		{ replies, errors, duration },
	) =>
		send({
			id: nextId++,
			bus: name,
			type: String(type),
			payload,
			startedAt: Date.now() - duration,
			duration,
			replies,
			errors,
		}),
});
