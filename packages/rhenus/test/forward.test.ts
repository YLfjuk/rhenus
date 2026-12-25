import { describe, expect, expectTypeOf, it, vi } from "vite-plus/test";

import { createBus, forward } from "rhenus";
import type { Subscription } from "rhenus";
import { doc, flush } from "./events.ts";
import type { Doc, ToSystem, ToUser } from "./events.ts";

type Core = {
	store: (doc: Doc) => void;
	stored: (id: string) => void;
};

const createManager = (onError?: (error: unknown) => void) => {
	const inbound = createBus<ToSystem>({ onError });
	const outbound = createBus<ToUser>();
	const core = createBus<Core>();
	const stopInbound = forward(inbound, core, { save: "store" });
	forward(core, outbound, {
		stored: (id) => (id ? { type: "save", payload: { ok: true } } : undefined),
	});

	return { core, inbound, stopInbound, consumer: { ...inbound.emitter, ...outbound.listener } };
};

describe("forward", () => {
	it("carries events through layers synchronously", () => {
		const { core, consumer } = createManager();
		const saved = vi.fn();
		core.on("store", ({ id }) => core.emit("stored", id));
		consumer.on("save", (result) => saved(result));

		consumer.emit("save", doc);
		consumer.emit("save", { ...doc, id: "" });
		consumer.emit("close");

		expect(saved).toHaveBeenCalledExactlyOnceWith({ ok: true });
	});

	it("stops forwarding", () => {
		const { core, consumer, stopInbound } = createManager();
		const stored = vi.fn();
		core.on("store", stored);

		stopInbound();
		consumer.emit("save", doc);

		expect(stored).not.toHaveBeenCalled();
	});

	it("makes the original emitter wait, fail, and cancel for every layer", async () => {
		const onError = vi.fn();
		const { core, consumer } = createManager(onError);
		const controller = new AbortController();
		let emitSignal: AbortSignal | undefined;
		const stopWaiting = core.on("store", async (_, context) => {
			emitSignal = context.emitSignal;
			await flush();
		});

		expect(await consumer.emitAsync("save", doc, { signal: controller.signal })).toEqual([]);
		controller.abort();
		expect(emitSignal?.aborted).toBe(true);

		stopWaiting();
		const failure = new Error("disk");
		core.on("store", async () => {
			throw failure;
		});
		await expect(consumer.emitAsync("save", doc)).rejects.toMatchObject({ errors: [failure] });
		expect(onError).not.toHaveBeenCalled();
		consumer.emit("save", doc);
		await flush();
		expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
	});

	it("runs after hooks once every layer settled, even for emit", async () => {
		const { core, consumer, inbound } = createManager(() => {});
		const errors: (readonly unknown[])[] = [];
		inbound.use({ after: (_, outcome) => errors.push(outcome.errors) });
		const failure = new Error("disk");
		core.on("store", async () => {
			await flush();
			throw failure;
		});

		consumer.emit("save", doc);
		expect(errors).toEqual([]);

		await vi.waitFor(() => expect(errors).toEqual([[failure]]));
	});

	it("forwards everything when no routes are given", () => {
		const from = createBus<ToUser>();
		const to = createBus<ToUser>();
		const listener = vi.fn();
		forward(from, to);
		to.on("toast", (text) => listener(text));

		from.emit("toast", "hi");

		expect(listener).toHaveBeenCalledWith("hi");
	});

	it("checks routes against both buses", () => {
		const core = createBus<Core>();
		const outbound = createBus<ToUser>();

		expectTypeOf(forward(core, outbound, {})).toEqualTypeOf<Subscription>();
		// @ts-expect-error A renamed event must accept the same payload.
		forward(core, outbound, { stored: "save" });
		// @ts-expect-error The payload does not match the target event.
		forward(core, outbound, { stored: () => ({ type: "save", payload: 1 }) });
		// @ts-expect-error Without routes, the target must know every event.
		forward(core, outbound);

		const anyText = createBus<{ say: (text: string) => void }>();
		const greeting = createBus<{ say: (text: "hi" | "bye") => void; wave: () => void }>();
		// @ts-expect-error The target's listeners do not expect every text.
		forward(anyText, greeting);
		expectTypeOf(forward).toBeCallableWith(
			greeting,
			createBus<{ say: (text: string) => void; wave: () => void }>(),
		);
		forward(anyText, greeting, { say: () => ({ type: "say", payload: "hi" }) });
	});
});
