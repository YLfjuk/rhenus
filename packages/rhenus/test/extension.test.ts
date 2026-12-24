import { describe, expect, expectTypeOf, it, vi } from "vite-plus/test";

import { combine, createBus } from "rhenus";
import type { Bus, Emitter, Extension, ExtensionTypes, Listener, Read } from "rhenus";
import { doc } from "./events.ts";
import type { ToSystem, ToUser } from "./events.ts";

type Sent<M> = { readonly log: { readonly sent: () => (keyof M)[] } };
type Heard<M> = { readonly log: { readonly heard: () => (keyof M)[] } };

interface LogTypes extends ExtensionTypes {
	readonly emitter: Sent<this["events"]>;
	readonly listener: Heard<this["events"]>;
}

const log: Extension<LogTypes> = () => {
	const sent: any[] = [];

	return {
		emitter: () => ({ log: { sent: () => sent } }),
		listener: ({ onAny }) => {
			const heard: any[] = [];
			onAny(({ type }) => heard.push(type));

			return { log: { heard: () => heard } };
		},
	};
};

type Box<T> = { readonly boxed: T };
type Boxed<M> = {
	[K in keyof M]: M[K] extends (...args: infer P) => Box<infer T>
		? (...args: P) => Read<Box<T>, T>
		: M[K];
};

interface BoxTypes extends ExtensionTypes {
	readonly reads: Boxed<this["events"]>;
}

const box: Extension<BoxTypes> = () => ({
	read: (result) =>
		typeof result === "object" && result !== null && "boxed" in result ? result.boxed : result,
});

const failing: Extension = () => ({
	read: () => {
		throw new Error("unreadable");
	},
});

describe("extensions", () => {
	it("adds members to the matching half, typed by the bus's events", () => {
		const createLoggedBus = createBus.extend(log);
		const bus = createLoggedBus<ToUser>();
		const other = createLoggedBus<ToSystem>();
		other.emit("close");
		bus.emit("toast", "hi");

		const heard = bus.log.heard();

		expectTypeOf(heard).toEqualTypeOf<("save" | "toast")[]>();
		expect(heard).toEqual(["toast"]);
		expect(bus.log.sent()).toEqual([]);
		expect(Object.keys(bus.emitter.log)).toEqual(["sent"]);
		expect(Object.keys(bus.listener.log)).toEqual(["heard"]);
		// @ts-expect-error The listening half cannot see what was sent.
		expect(bus.listener.log.sent).toBeUndefined();
		// @ts-expect-error Other factories are not affected.
		expect(createBus<ToUser>().log).toBeUndefined();
		expectTypeOf(bus).toEqualTypeOf<Bus<ToUser, ExtensionTypes & LogTypes>>();
	});

	it("keeps the members of both halves when they are combined", () => {
		const createLoggedBus = createBus.extend(log);
		const toSystem = createLoggedBus<ToSystem>();
		const toUser = createLoggedBus<ToUser>();

		const consumer = combine(toSystem.emitter, toUser.listener);
		toUser.emit("toast", "hi");

		expect(consumer.log.heard()).toEqual(["toast"]);
		expect(consumer.log.sent()).toEqual([]);
		expectTypeOf(consumer.log.sent()).toEqualTypeOf<("save" | "close")[]>();
		expectTypeOf(consumer).toExtend<Emitter<ToSystem> & Listener<ToUser>>();
	});

	it("reads what listeners return, together with other extensions", async () => {
		type Events = { size: (text: string) => Box<number>; close: () => boolean };
		const bus = createBus.extend(box).extend(log)<Events>();
		bus.on("size", (text) => ({ boxed: text.length }));
		bus.on("close", () => true);
		// @ts-expect-error The listener must return a boxed number.
		bus.on("size", () => ({ boxed: "3" }));

		const sizes = await bus.emitAsync("size", "abc");

		expectTypeOf(sizes).toEqualTypeOf<number[]>();
		expect(sizes).toEqual([3, "3"]);
		expect(await bus.emitAsync("close")).toEqual([true]);
		expect(bus.log.heard()).toEqual(["size", "close"]);
	});

	it("reports a failure to read like a listener's own", () => {
		const onError = vi.fn();
		const bus = createBus.extend(failing)<ToSystem>({ onError });
		bus.on("save", () => 1);

		bus.emit("save", doc);

		expect(onError.mock.calls).toEqual([[new Error("unreadable")]]);
	});
});
