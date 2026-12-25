/**
 * Counts the type instantiations of each API with one event and with a hundred. The two
 * counts should stay close: a call must not pay for events it does not name.
 *
 * Run it with `pnpm run bench:types`, and add `--updateSnapshots` to record new baselines.
 */
import { bench } from "@ark/attest";
import { Effect } from "effect";

import { combine, createBus, forward } from "rhenus";
import type { Listener } from "rhenus";
import { effect } from "rhenus/effect";

type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
type Events<Name extends string> = { [K in Name]: (payload: { name: K }) => number };
type One = Events<"e00">;
type Hundred = Events<`e${Digit}${Digit}`>;
type EffectEvents = {
	[K in keyof Hundred]: (payload: { name: K }) => Effect.Effect<number, Error>;
};

const one = createBus<One>();
const hundred = createBus<Hundred>();
const effects = createBus.extend(effect)<EffectEvents>();
/** Like `useEvent` and any helper that accepts every bus. */
const accept = <M>(bus: Listener<M>) => bus;

bench.baseline(() => {
	const bus = createBus<{ ready: (at: string) => boolean }>();
	bus.on("ready", (at) => at === "");
	bus.emit("ready", "");
	return bus.emitAsync("ready", "");
});

bench("create, 1 event", () => createBus<One>()).types([2, "instantiations"]);
bench("create, 100 events", () => createBus<Hundred>()).types([2, "instantiations"]);

bench("on, 1 event", () => one.on("e00", ({ name }) => name.length)).types([115, "instantiations"]);
bench("on, 100 events", () => hundred.on("e00", ({ name }) => name.length)).types([
	115,
	"instantiations",
]);

bench("emit, 1 event", () => one.emit("e00", { name: "e00" })).types([91, "instantiations"]);
bench("emit, 100 events", () => hundred.emit("e00", { name: "e00" })).types([91, "instantiations"]);

bench("emitAsync, 1 event", () => one.emitAsync("e00", { name: "e00" })).types([
	131,
	"instantiations",
]);
bench("emitAsync, 100 events", () => hundred.emitAsync("e00", { name: "e00" })).types([
	131,
	"instantiations",
]);

bench("combine, 100 events", () => combine(one.emitter, hundred.listener)).types([
	7,
	"instantiations",
]);
bench("forward all, 100 events", () => forward(hundred, hundred)).types([2467, "instantiations"]);
bench("forward one, 100 events", () => forward(hundred, hundred, { e01: "e01" })).types([
	2779,
	"instantiations",
]);
bench("infer from a bus, 100 events", () => accept(hundred)).types([1946, "instantiations"]);

bench("effect: on, 100 events", () => effects.on("e00", () => Effect.succeed(1))).types([
	152,
	"instantiations",
]);
bench("effect: emit, 100 events", () => effects.effect.emit("e00", { name: "e00" })).types([
	229,
	"instantiations",
]);
