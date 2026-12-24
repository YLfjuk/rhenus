import { expect, expectTypeOf, it } from "@effect/vitest";
import { Cause, Context, Data, Deferred, Effect, Exit, Fiber, Stream } from "effect";
import { describe, vi } from "vite-plus/test";

import { combine, createBus, forward } from "rhenus";
import { effect } from "rhenus/effect";
import { doc } from "./events.ts";
import type { Doc, ToUser } from "./events.ts";

class DiskFull extends Data.TaggedError("DiskFull")<{ readonly free: number }> {}

class Disk extends Context.Service<Disk, { readonly write: (doc: Doc) => number }>()("test/Disk") {}

type Events = {
	save: (doc: Doc) => Effect.Effect<number, DiskFull>;
	saved: (id: string) => Effect.Effect<void>;
	close: () => boolean;
};

const createEffectBus = createBus.extend(effect);

describe("reading effects", () => {
	it("gives emitters the success value of an effect listener", async () => {
		const bus = createEffectBus<Events>();
		bus.on("save", ({ title }) => Effect.succeed(title.length));
		bus.on("save", async () => 1);
		bus.on("save", () => 2);
		bus.on("close", () => true);

		const sizes = await bus.emitAsync("save", doc);

		expectTypeOf(sizes).toEqualTypeOf<number[]>();
		expect(sizes).toEqual([doc.title.length, 1, 2]);
		expect(await bus.emitAsync("close")).toEqual([true]);
	});

	it("rejects with the error itself outside Effect", async () => {
		const onError = vi.fn();
		const bus = createEffectBus<Events>({ onError });
		const full = new DiskFull({ free: 0 });
		bus.on("save", () => Effect.fail(full));

		const error: unknown = await bus.emitAsync("save", doc).catch((reason: unknown) => reason);
		expect(error).toMatchObject({ errors: [full] });

		bus.emit("save", doc);
		await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(full));
	});

	it("checks the errors and services of effect listeners", () => {
		const bus = createEffectBus<Events>();

		// @ts-expect-error The event does not declare this error.
		bus.on("save", () => Effect.fail("other"));
		// @ts-expect-error Nothing provides the service.
		bus.on("save", (saved) => Effect.map(Disk, (disk) => disk.write(saved)));
		// @ts-expect-error The success value must be a number.
		bus.on("save", () => Effect.succeed("saved"));
		bus.on("saved", () => Effect.succeed("ignored"));

		expect(bus.on).toBeTypeOf("function");
	});
});

describe("effect.emit", () => {
	it.effect("fails with the errors that the event declares", () =>
		Effect.gen(function* () {
			const bus = createEffectBus<Events>();
			bus.on("save", () => Effect.fail(new DiskFull({ free: 3 })));

			const emit = bus.effect.emit("save", doc);
			const free = yield* emit.pipe(
				Effect.as(0),
				Effect.catchTag("DiskFull", (error) => Effect.succeed(error.free)),
			);

			expectTypeOf(emit).toEqualTypeOf<Effect.Effect<number[], DiskFull>>();
			expectTypeOf(bus.effect.emit("close")).toEqualTypeOf<Effect.Effect<boolean[]>>();
			expect(free).toBe(3);
		}),
	);

	it.effect(
		"keeps every failure in the order they happened, with undeclared ones as defects",
		() =>
			Effect.gen(function* () {
				const bus = createEffectBus<Events>();
				const full = new DiskFull({ free: 0 });
				const bug = new Error("bug");
				bus.on("save", () => Effect.fail(full));
				bus.on("save", () => {
					throw bug;
				});

				const exit = yield* Effect.exit(bus.effect.emit("save", doc));

				expect(Exit.isFailure(exit) && exit.cause.reasons).toEqual([
					Cause.makeDieReason(bug),
					Cause.makeFailReason(full),
				]);
			}),
	);

	it.effect("treats a failure forwarded from another bus as a defect", () =>
		Effect.gen(function* () {
			const first = createEffectBus<{ save: (doc: Doc) => Effect.Effect<void> }>();
			const next = createEffectBus<Events>();
			const full = new DiskFull({ free: 0 });
			forward(first, next, { save: "save" });
			next.on("save", () => Effect.fail(full));

			const defect = yield* first.effect
				.emit("save", doc)
				.pipe(Effect.as(undefined), Effect.catchDefect(Effect.succeed));

			expect(defect).toBe(full);
		}),
	);

	it.live("interrupts listeners when it is interrupted, without reporting a failure", () =>
		Effect.gen(function* () {
			const onError = vi.fn();
			const bus = createEffectBus<Events>({ onError });
			const started = yield* Deferred.make<void>();
			const interrupted = yield* Deferred.make<void>();
			bus.on("save", () =>
				Deferred.succeed(started, undefined).pipe(
					Effect.andThen(Effect.never),
					Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
				),
			);

			const emit = yield* Effect.forkChild(bus.effect.emit("save", doc));
			yield* Deferred.await(started);
			yield* Fiber.interrupt(emit);
			yield* Deferred.await(interrupted);

			expect(onError).not.toHaveBeenCalled();
		}),
	);
});

describe("effect.on", () => {
	it.effect("uses surrounding services, until its scope closes", () =>
		Effect.gen(function* () {
			const bus = createEffectBus<Events>();
			const listen = bus.effect.on("save", (saved) =>
				Effect.map(Disk, (disk) => disk.write(saved)),
			);

			const during = yield* Effect.scoped(
				Effect.andThen(listen, bus.effect.emit("save", doc)),
			).pipe(Effect.provideService(Disk, { write: ({ title }) => title.length }));

			expect(during).toEqual([doc.title.length]);
			expect(yield* bus.effect.emit("save", doc)).toEqual([]);
		}),
	);

	it.live("interrupts running handlers when its scope closes", () =>
		Effect.gen(function* () {
			const onError = vi.fn();
			const bus = createEffectBus<Events>({ onError });
			const started = yield* Deferred.make<void>();
			const interrupted = yield* Deferred.make<void>();

			yield* Effect.scoped(
				Effect.gen(function* () {
					yield* bus.effect.on("saved", () =>
						Deferred.succeed(started, undefined).pipe(
							Effect.andThen(Effect.never),
							Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
						),
					);
					bus.emit("saved", "1");
					yield* Deferred.await(started);
				}),
			);
			yield* Deferred.await(interrupted);

			expect(onError).not.toHaveBeenCalled();
		}),
	);
});

describe("next and stream", () => {
	it.live("receives payloads on a combined side", () =>
		Effect.gen(function* () {
			const toSystem = createEffectBus<Events>();
			const toUser = createEffectBus<ToUser>();
			const consumer = combine(toSystem.emitter, toUser.listener);
			toSystem.on("close", () => {
				toUser.emit("toast", "one");
				toUser.emit("toast", "two");
				toUser.emit("toast", "three");
				return true;
			});

			const next = yield* Effect.forkChild(consumer.effect.next("toast"));
			const stream = yield* consumer.effect
				.stream("toast")
				.pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
			yield* Effect.sleep("10 millis");
			expect(yield* consumer.effect.emit("close")).toEqual([true]);

			const toast = yield* Fiber.join(next);
			expectTypeOf(toast).toEqualTypeOf<string>();
			expect(toast).toBe("one");
			expect(yield* Fiber.join(stream)).toEqual(["one", "two"]);
		}),
	);
});
