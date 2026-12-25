/**
 * Times the paths that applications run most, and the memory each one allocates. Results
 * depend on the machine, so compare two runs on the same one.
 *
 * Run it with `pnpm run bench`.
 */
import { bench, group, run } from "mitata";

import { createBus, forward } from "rhenus";

type Events = { tick: (step: number) => number };

let total = 0;
const count = (step: number) => (total += step);

const createCrowd = (listeners: number) => {
	const bus = createBus<Events>();
	for (let i = 0; i < listeners; i++) bus.on("tick", (step) => (total += step));

	return bus;
};

const one = createCrowd(1);
const ten = createCrowd(10);
const hundred = createCrowd(100);

group("emit", () => {
	const empty = createBus<Events>();
	bench("no listeners", () => empty.emit("tick", 1));
	bench("1 listener", () => one.emit("tick", 1));
	bench("10 listeners", () => ten.emit("tick", 1));
	bench("100 listeners", () => hundred.emit("tick", 1));

	const first = createBus<Events>();
	const second = createBus<Events>();
	const third = createBus<Events>();
	forward(first, second);
	forward(second, third);
	third.on("tick", count);
	bench("through 3 buses", () => first.emit("tick", 1));

	const watched = createCrowd(1);
	watched.use({ after: ({ payload }) => void (total += payload) });
	bench("with an after hook", () => watched.emit("tick", 1));
});

group("emitAsync", () => {
	const { signal } = new AbortController();
	const slow = createBus<Events>();
	slow.on("tick", async (step) => step);
	bench("10 listeners that reply at once", async () => ten.emitAsync("tick", 1));
	bench("10 listeners, with a signal", async () => ten.emitAsync("tick", 1, { signal }));
	bench("1 async listener", async () => slow.emitAsync("tick", 1));
});

group("subscribe", () => {
	bench("on and stop", () => one.on("tick", count)());
	bench("on and stop, beside 100 others", () => hundred.on("tick", count)());
	bench("on, emit, and stop, beside 100 others", () => {
		const stop = hundred.on("tick", count);
		hundred.emit("tick", 1);
		stop();
	});
	bench("create a bus", () => createBus<Events>());
});

await run();
