import { describe, expect, it, vi } from "vite-plus/test";

import { createBus } from "rhenus";
import type { Hooks } from "rhenus";
import { doc } from "./events.ts";
import type { ToSystem } from "./events.ts";

describe("hooks", () => {
	it("observes events and their outcome until removed", async () => {
		const bus = createBus<ToSystem>();
		const lines: string[] = [];
		const logger: Hooks<any> = {
			before: (event) => {
				lines.push(`> ${event.type}`);
			},
			after: (event, { replies, errors }) => {
				lines.push(`< ${event.type} ${replies.length} ${errors.length}`);
			},
		};
		const stop = bus.use(logger);
		bus.on("save", async () => 1);
		bus.on("save", () => {
			throw new Error("full");
		});

		await expect(bus.emitAsync("save", doc)).rejects.toThrow(AggregateError);
		stop();
		await expect(bus.emitAsync("save", doc)).rejects.toThrow(AggregateError);

		expect(lines).toEqual(["> save", "< save 1 1"]);
	});

	it("replaces a payload for later hooks and for listeners", () => {
		const bus = createBus<ToSystem>();
		const titles: string[] = [];
		bus.use({
			before: (event) =>
				event.type === "save"
					? { ...event, payload: { ...event.payload, title: event.payload.title.trim() } }
					: undefined,
		});
		bus.use({
			before: (event) => {
				if (event.type === "save") titles.push(event.payload.title);
			},
		});
		bus.on("save", ({ title }) => titles.push(title));

		bus.emit("save", doc);

		expect(titles).toEqual(["Draft", "Draft"]);
	});

	it("cannot block an event, even by throwing", async () => {
		const onError = vi.fn();
		const bus = createBus<ToSystem>({ onError });
		bus.use({
			before: () => {
				throw new Error("before");
			},
			after: () => {
				throw new Error("after");
			},
		});
		bus.on("save", () => 1);

		expect(await bus.emitAsync("save", doc)).toEqual([1]);
		expect(onError.mock.calls).toEqual([[new Error("before")], [new Error("after")]]);
		// @ts-expect-error A hook returns an event or nothing.
		bus.use({ before: () => false });
	});
});
