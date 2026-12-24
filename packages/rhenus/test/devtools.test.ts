import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createBus } from "rhenus";
import { record } from "rhenus/devtools";
import type { EventRecord } from "rhenus/devtools";
import { doc } from "./events.ts";
import type { ToSystem } from "./events.ts";

describe("record", () => {
	it("sends one record per event, after its listeners settle", async () => {
		const records: EventRecord[] = [];
		const bus = createBus<ToSystem>();
		const stop = bus.use(record({ name: "core", send: (event) => records.push(event) }));
		bus.on("save", async () => 1);
		bus.on("close", () => {
			throw new Error("stuck");
		});

		await bus.emitAsync("save", doc);
		await expect(bus.emitAsync("close")).rejects.toThrow(AggregateError);
		stop();
		await bus.emitAsync("save", doc);

		expect(records).toMatchObject([
			{ bus: "core", type: "save", payload: doc, replies: [1], errors: [] },
			{ bus: "core", type: "close", replies: [], errors: [new Error("stuck")] },
		]);
		expect(new Set(records.map(({ id }) => id)).size).toBe(2);
	});
});

describe("tanstackDevtools", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.resetModules();
	});

	it("dispatches records to the TanStack Devtools event bus in development", async () => {
		vi.stubEnv("NODE_ENV", "development");
		const target = new EventTarget();
		vi.stubGlobal("__TANSTACK_EVENT_TARGET__", target);
		target.addEventListener("tanstack-connect", () =>
			target.dispatchEvent(new CustomEvent("tanstack-connect-success")),
		);
		const dispatched: unknown[] = [];
		target.addEventListener("tanstack-dispatch-event", (event) => {
			if (event instanceof CustomEvent) dispatched.push(event.detail);
		});
		const { tanstackDevtools } = await import("rhenus/tanstack-devtools");
		const bus = createBus<ToSystem>();
		bus.use(tanstackDevtools({ name: "core" }));

		bus.emit("save", doc);

		expect(dispatched).toMatchObject([
			{ type: "rhenus:event", pluginId: "rhenus", payload: { bus: "core", type: "save" } },
		]);
	});
});
