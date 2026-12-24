import { describe, expect, expectTypeOf, it, vi } from "vite-plus/test";

import { createBus, register } from "rhenus";
import type { ToUser } from "./events.ts";

describe("register", () => {
	it("runs the handler with each subscriber's this", async () => {
		const shown: string[] = [];
		const { emit, emitAsync, subscribe } = register(function notify(
			this: { windowId: string },
			text: string,
		) {
			shown.push(`${this.windowId} ${text}`);
			return text.length;
		});
		const stop = subscribe({ windowId: "main" });
		subscribe({ windowId: "settings" });

		emit("Saved");
		stop();
		const replies = emitAsync("Again");

		expectTypeOf(replies).toEqualTypeOf<Promise<number[]>>();
		expect(await replies).toEqual([5]);
		expect(shown).toEqual(["main Saved", "settings Saved", "settings Again"]);
		// @ts-expect-error The handler needs a windowId.
		subscribe();
		// @ts-expect-error The payload is a string.
		emit(1);
	});

	it("needs neither a payload nor a context when the handler takes none", async () => {
		const { emitAsync, subscribe } = register(() => "pong");
		subscribe();

		expect(await emitAsync()).toEqual(["pong"]);
	});

	it("names the handler in failures", async () => {
		const { emitAsync, subscribe } = register(function explode() {
			throw new Error("boom");
		});
		subscribe();

		await expect(emitAsync()).rejects.toThrow('1 listener(s) of "explode" failed');
	});

	it("pairs an event of an existing bus", () => {
		const bus = createBus<ToUser>();
		const heard = vi.fn();
		const toast = bus.register("toast", function show(this: { windowId: string }, text) {
			heard(this.windowId, text);
		});
		toast.subscribe({ windowId: "main" });
		bus.on("toast", (text) => heard("bus", text));

		toast.emit("hi");

		expect(heard.mock.calls).toEqual([
			["main", "hi"],
			["bus", "hi"],
		]);
	});
});
