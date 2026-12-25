import { describe, expect, it, vi } from "vite-plus/test";

import { createBus } from "rhenus";
import { deferred, doc, flush, untilAborted } from "./events.ts";
import type { ToSystem } from "./events.ts";

describe("cancelling an emit", () => {
	it("rejects at once and signals running listeners", async () => {
		const bus = createBus<ToSystem>();
		const controller = new AbortController();
		const aborted = vi.fn();
		bus.on("save", (_, { signal }) => {
			signal.addEventListener("abort", aborted);
			return new Promise<number>(() => {});
		});

		const replies = bus.emitAsync("save", doc, { signal: controller.signal });
		controller.abort(new Error("cancelled"));

		await expect(replies).rejects.toThrow("cancelled");
		expect(aborted).toHaveBeenCalledOnce();
	});

	it("rejects when a listener cancels it and another keeps running", async () => {
		const bus = createBus<ToSystem>();
		const controller = new AbortController();
		bus.on("save", () => new Promise<number>(() => {}));
		bus.on("save", () => {
			controller.abort(new Error("cancelled"));
			return 1;
		});

		const replies = bus.emitAsync("save", doc, { signal: controller.signal });

		await expect(replies).rejects.toThrow("cancelled");
	});

	it("skips listeners that have not started", () => {
		const bus = createBus<ToSystem>();
		const controller = new AbortController();
		const second = vi.fn(() => true);
		bus.on("close", () => {
			controller.abort();
			return true;
		});
		bus.on("close", second);

		bus.emit("close", undefined, { signal: controller.signal });
		bus.emit("close", undefined, { signal: controller.signal });

		expect(second).not.toHaveBeenCalled();
	});
});

describe("listener signals", () => {
	it("still signals a cancelled emit after the subscription stopped", async () => {
		const bus = createBus<ToSystem>();
		const controller = new AbortController();
		const aborted: string[] = [];
		const stop = bus.on("save", (_, { signal, emitSignal, stopSignal }) => {
			signal.addEventListener("abort", () => aborted.push("signal"));
			emitSignal.addEventListener("abort", () => aborted.push("emitSignal"));
			stopSignal.addEventListener("abort", () => aborted.push("stopSignal"));
			return new Promise<number>(() => {});
		});
		const replies = bus.emitAsync("save", doc, { signal: controller.signal });

		stop();
		expect(aborted.toSorted()).toEqual(["signal", "stopSignal"]);

		controller.abort(new Error("cancelled"));
		expect(aborted).toHaveLength(3);
		expect(aborted.at(-1)).toBe("emitSignal");
		await expect(replies).rejects.toThrow("cancelled");
	});

	it("reports what already happened when first read late", async () => {
		const bus = createBus<ToSystem>();
		const gate = deferred();
		const stop = bus.on("save", async (_, context) => {
			await gate.promise;
			expect(context.signal.aborted).toBe(true);
			expect(context.stopSignal.aborted).toBe(true);
			expect(context.emitSignal.aborted).toBe(false);
			return 1;
		});

		const replies = bus.emitAsync("save", doc);
		stop();
		gate.resolve();

		expect(await replies).toEqual([1]);
	});

	it("does not treat a cancelled listener as a failure", async () => {
		const onError = vi.fn();
		const bus = createBus<ToSystem>({ onError });
		const controller = new AbortController();
		const stop = bus.on("save", (_, { signal }) => untilAborted(signal));
		bus.on("save", () => 2);

		const replies = bus.emitAsync("save", doc);
		stop();
		expect(await replies).toEqual([2]);

		bus.on("save", (_, { emitSignal }) => untilAborted(emitSignal));
		bus.emit("save", doc, { signal: controller.signal });
		controller.abort();
		await flush();
		expect(onError).not.toHaveBeenCalled();
	});

	it("reports other failures of a cancelled listener", async () => {
		const onError = vi.fn();
		const bus = createBus<ToSystem>({ onError });
		const stop = bus.on("save", async (_, { signal }) => {
			await untilAborted(signal).catch(() => {});
			throw new Error("cleanup");
		});

		bus.emit("save", doc);
		stop();
		await flush();

		expect(onError).toHaveBeenCalledExactlyOnceWith(new Error("cleanup"));
	});

	it("does not abort the work of a listener that ran once", async () => {
		const bus = createBus<ToSystem>();
		const gate = deferred();
		bus.on(
			"close",
			async (_, { signal }) => {
				await gate.promise;
				return !signal.aborted;
			},
			{ once: true },
		);

		const replies = bus.emitAsync("close");
		gate.resolve();

		expect(await replies).toEqual([true]);
	});
});
