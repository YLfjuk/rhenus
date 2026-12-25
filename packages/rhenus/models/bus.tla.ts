/**
 * Runs the real dispatcher through every order of adding, stopping, and emitting, with up to
 * three listeners that may stop or add others while an emit runs. The dispatcher keeps its
 * listener lists between emits, so the risk is a list that missed a change.
 *
 * Run it with `pnpm run test:model`.
 */
import { createDispatcher } from "../src/dispatcher.ts";

type EventName = "a" | "b";
type Target = "a" | "any";
type Script = "none" | "stop-last" | "add";
type Listener = { stop: () => void; target: Target; live: boolean };

let bus = createDispatcher(() => {});
let listeners: Listener[] = [];
/** The listeners that the current emit ran. */
let ran: number[] = [];
let fault = "";

const stopAt = (index: number) => {
	const listener = listeners[index];
	if (!listener) return;
	listener.live = false;
	listener.stop();
};

export const add = (target: Target, script: Script) => {
	const index = listeners.length;
	if (index === 3) return;

	const run = () => {
		ran.push(index);
		const self = listeners[index];
		if (!self || !self.live) fault = "ran a stopped listener";
		if (script === "stop-last") stopAt(listeners.length - 1);
		if (script === "add") add(target, "none");
	};
	const type = target === "any" ? undefined : target;
	const stop = bus.listen(type, run, false);
	listeners.push({ stop, target, live: true });
};

export const stop = (index: 0 | 1 | 2) => stopAt(index);

export const emit = (type: EventName) => {
	const heard = listeners.flatMap(({ target, live }, index) =>
		live && (target === type || target === "any") ? [index] : [],
	);
	bus.emit(type);

	const expected = heard.filter((index) => ran.includes(index) || listeners[index]?.live);
	if (ran.join() !== expected.join()) fault = `ran ${ran.join()} of ${expected.join()}`;
	ran = [];
};

/**
 * An emit runs the listeners that were there when it started, in the order they were added,
 * except those stopped before their turn.
 */
export const runsTheRightListeners = () => fault === "";
