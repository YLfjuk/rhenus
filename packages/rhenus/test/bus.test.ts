import { describe, expect, expectTypeOf, it, vi } from "vite-plus/test";

import { createBus } from "rhenus";
import type { Emitter, Listener } from "rhenus";
import { deferred, doc, flush } from "./events.ts";
import type { ToSystem, ToUser } from "./events.ts";

describe("emit", () => {
	it("runs listeners synchronously, in the order they were added", () => {
		const bus = createBus<ToUser>();
		const calls: string[] = [];
		bus.on("toast", (text) => calls.push(`first ${text}`));
		bus.onAny((event) => calls.push(`any ${event.type}`));
		bus.on("toast", (text) => calls.push(`last ${text}`));

		bus.emit("toast", "hi");

		expect(calls).toEqual(["first hi", "any toast", "last hi"]);
	});

	it("reports each failure and still runs the other listeners", async () => {
		const onError = vi.fn();
		const bus = createBus<ToUser>({ onError });
		const last = vi.fn();
		bus.on("toast", () => {
			throw new Error("sync");
		});
		bus.on("toast", async () => {
			throw new Error("async");
		});
		bus.on("toast", last);

		bus.emit("toast", "hi");
		await flush();

		expect(last).toHaveBeenCalledOnce();
		expect(onError.mock.calls).toEqual([[new Error("sync")], [new Error("async")]]);
	});

	it("applies changes made during an emit to the right emit", () => {
		const bus = createBus<ToUser>();
		const late = vi.fn();
		const removed = vi.fn();
		bus.on("toast", () => {
			stop();
			bus.on("toast", late);
		});
		const stop = bus.on("toast", removed);

		bus.emit("toast", "one");
		expect(removed).not.toHaveBeenCalled();
		expect(late).not.toHaveBeenCalled();

		bus.emit("toast", "two");
		expect(late).toHaveBeenCalledOnce();
	});

	it("checks event names, payloads, and replies", () => {
		const bus = createBus<ToSystem>();

		// @ts-expect-error Unknown event.
		bus.emit("open");
		// @ts-expect-error Missing payload.
		bus.emit("save");
		// @ts-expect-error The listener must reply with a number.
		bus.on("save", () => "saved");
		// @ts-expect-error Event names are strings or symbols.
		createBus<{ 1: () => void }>();

		const titles: string[] = [];
		bus.onAny((event) => {
			if (event.type === "save") titles.push(event.payload.title);
		});
		bus.emit("save", doc);
		expect(titles).toEqual([doc.title]);
	});

	it("accepts events declared as an interface, with symbol names", () => {
		const opened = Symbol("opened");
		interface Events {
			[opened](path: string): void;
		}
		const bus = createBus<Events>();
		const listener = vi.fn();
		bus.on(opened, listener);

		bus.emit(opened, "/a");

		expect(listener.mock.calls[0]?.[0]).toBe("/a");
	});
});

describe("emitAsync", () => {
	it("resolves to the replies in listener order, without nested promises", async () => {
		const bus = createBus<{ size: (text: string) => Promise<number> }>();
		const slow = deferred();
		bus.on("size", async (text) => {
			await slow.promise;
			return text.length;
		});
		bus.on("size", () => 0);
		bus.onAny(() => "ignored");

		const replies = bus.emitAsync("size", "abc");
		slow.resolve();

		expectTypeOf(replies).toEqualTypeOf<Promise<number[]>>();
		expect(await replies).toEqual([3, 0]);
	});

	it("keeps an undefined reply", async () => {
		const bus = createBus<{ find: () => string | undefined }>();
		bus.on("find", () => undefined);

		expect(await bus.emitAsync("find")).toEqual([undefined]);
	});

	it("collects every failure after all listeners settle", async () => {
		const onError = vi.fn();
		const bus = createBus<ToSystem>({ onError });
		const slow = deferred();
		const settled = vi.fn();
		bus.on("close", () => {
			throw new Error("sync");
		});
		bus.on("close", async () => {
			await slow.promise;
			settled();
			throw new Error("async");
		});

		const replies = bus.emitAsync("close");
		slow.resolve();
		const error: unknown = await replies.catch((reason: unknown) => reason);

		expect(settled).toHaveBeenCalledOnce();
		expect(error).toBeInstanceOf(AggregateError);
		expect(error).toMatchObject({ errors: [new Error("sync"), new Error("async")] });
		expect(onError).not.toHaveBeenCalled();
	});
});

describe("subscriptions", () => {
	it("gives each call its own subscription, even for the same function", () => {
		const bus = createBus<ToUser>();
		const listener = vi.fn();
		const stop = bus.on("toast", listener);
		bus.on("toast", listener);

		stop();
		stop();
		bus.emit("toast", "hi");

		expect(listener).toHaveBeenCalledOnce();
	});

	it("stops at the end of a using block", () => {
		const bus = createBus<ToUser>();
		const listener = vi.fn();
		{
			using subscription = bus.on("toast", listener);
			bus.emit("toast", "in");
			expect(subscription).toBeTypeOf("function");
		}
		bus.emit("toast", "out");

		expect(listener).toHaveBeenCalledOnce();
	});

	it("stops listeners on several buses with one signal", () => {
		const system = createBus<ToSystem>();
		const user = createBus<ToUser>();
		const listener = vi.fn(() => true);
		const controller = new AbortController();
		const { signal } = controller;
		system.on("close", listener, { signal });
		user.on("toast", listener, { signal });

		controller.abort();
		system.emit("close");
		user.emit("toast", "hi");
		user.on("toast", listener, { signal });
		user.emit("toast", "hi");

		expect(listener).not.toHaveBeenCalled();
	});

	it("listens once, and lets go of the signal it was given", async () => {
		const bus = createBus<ToUser>();
		const listener = vi.fn(async () => {});
		const { signal } = new AbortController();
		const release = vi.spyOn(signal, "removeEventListener");
		bus.on("toast", listener, { once: true, signal });

		await bus.emitAsync("toast", "one");
		bus.emit("toast", "two");

		expect(listener).toHaveBeenCalledOnce();
		expect(release).toHaveBeenCalledOnce();
	});

	it("resolves once to the next payload, or rejects when aborted", async () => {
		const bus = createBus<ToUser>();
		const controller = new AbortController();
		const next = bus.once("toast");
		const aborted = bus.once("save", { signal: controller.signal });

		bus.emit("toast", "hi");
		controller.abort(new Error("gone"));

		expect(await next).toBe("hi");
		await expect(aborted).rejects.toThrow("gone");
		await expect(bus.once("save", { signal: controller.signal })).rejects.toThrow("gone");
	});

	it("stops every listener when the bus is disposed", () => {
		const bus = createBus<ToUser>();
		const listener = vi.fn();
		bus.on("toast", listener);
		bus.onAny(listener);

		bus[Symbol.dispose]();
		bus.emit("toast", "hi");

		expect(listener).not.toHaveBeenCalled();
	});
});

describe("sides", () => {
	it("combines halves of two buses that share an event name", async () => {
		const toSystem = createBus<ToSystem>();
		const toUser = createBus<ToUser>();
		const consumer = { ...toSystem.emitter, ...toUser.listener };
		const system = { ...toUser.emitter, ...toSystem.listener };
		const saved = vi.fn();
		consumer.on("save", (result) => saved(result.ok));
		system.on("save", ({ title }) => {
			system.emit("save", { ok: true });
			return title.length;
		});

		expect(await consumer.emitAsync("save", doc)).toEqual([7]);
		expect(saved).toHaveBeenCalledWith(true);

		expectTypeOf(consumer).toExtend<Emitter<ToSystem> & Listener<ToUser>>();
		// @ts-expect-error The consumer hears toast, but cannot emit it.
		consumer.emit("toast", "hi");
		// @ts-expect-error The consumer emits close, but cannot hear it.
		consumer.on("close", () => true);
		expect("on" in toSystem.emitter).toBe(false);
		expect("emit" in toSystem.listener).toBe(false);
	});
});
