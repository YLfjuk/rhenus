/**
 * Law: a bus delivers, waits, fails, and cancels as `notes/requirements.md` says, whatever
 * happened to it before and whatever its listeners do while they run.
 *
 * A history is a list of actions on two buses. The first forwards `a` to the second as `b`.
 * Listeners follow a script, so a history can stop, add, cancel, fail, and emit during an
 * emit. The driver performs the actions on real buses and records what a user could see after
 * each one. The model predicts the same record. It keeps one plain list of listeners and
 * filters it for every emit, so it shares no index, cache, or fast path with the bus.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";

import { createBus, forward } from "rhenus";
import type { ListenerContext, Subscription } from "rhenus";

type Side = 0 | 1;
type EventName = "a" | "b";
type Target = EventName | "any";
type Script =
	| "reply"
	| "resolve"
	| "throw"
	| "reject"
	/** Records when each of its signals aborts. */
	| "watch"
	/** Like `watch`, and settles only when `signal` aborts, by rejecting with its reason. */
	| "wait"
	/** Like `wait`, but ignores a cancelled emit and settles only when it is stopped. */
	| "wait-for-stop"
	/** Stops itself, and only then reads its signals. */
	| "stop-self"
	| "stop-next"
	| "add"
	/** Emits `b` on its own bus when it hears `a`. */
	| "echo"
	/** Cancels the latest emit that has a signal. */
	| "cancel";
/** An emit has no signal, its own, or the one of the latest emit that has one. */
type Signal = "none" | "own" | "latest";
type Action =
	| { do: "on"; bus: Side; to: Target; script: Script; once: boolean; session: boolean }
	| { do: "stop"; listener: number }
	| { do: "emit"; bus: Side; type: EventName; wait: boolean; signal: Signal }
	| { do: "cancel"; emit: number }
	/** Aborts the signal that `session` listeners were added with. */
	| { do: "end-session" }
	| { do: "use"; bus: Side; hook: "enrich" | "observe" }
	| { do: "unuse"; hook: number }
	| { do: "dispose"; bus: Side };

/** What a user can see of one action, once everything it caused has settled. */
type Seen = {
	calls: string[];
	/** `emitAsync` promises that settled, in the order of their emits. */
	outcomes: string[];
	/** What `onError` received. Its order is not promised, so it is sorted. */
	failures: string[];
	/** Signals that aborted, sorted. */
	aborts: string[];
	hooks: string[];
};

const nothingSeen = (): Seen => ({
	calls: [],
	outcomes: [],
	failures: [],
	aborts: [],
	hooks: [],
});
const sorted = (seen: Seen): Seen => ({
	calls: seen.calls,
	outcomes: seen.outcomes.toSorted(),
	failures: seen.failures.toSorted(),
	aborts: seen.aborts.toSorted(),
	hooks: seen.hooks.toSorted(),
});
const describeOutcome = (replies: readonly unknown[], errors: readonly string[]) =>
	`replies [${replies.join()}] errors [${errors.toSorted().join()}]`;
/** `emitAsync` gives either replies or errors. */
const describeResult = (replies: readonly unknown[], errors: readonly string[]) =>
	describeOutcome(errors.length > 0 ? [] : replies, errors);

// ---------------------------------------------------------------------------------- Model

type ModelListener = {
	id: number;
	bus: Side;
	to: Target;
	script: Script | "forward";
	once: boolean;
	session: boolean;
	attached: boolean;
	stopped: string | undefined;
	runs: Run[];
};
type Emission = {
	id: number;
	bus: Side;
	wait: boolean;
	signal: { aborted: boolean; emissions: Emission[] };
	finished: boolean;
	runs: Run[];
};
/** One call of one listener. */
type Run = {
	listener: ModelListener;
	emission: Emission;
	node: Node;
	watched: boolean;
	pending: boolean;
	/** `signal` aborts once, for whichever cause comes first. */
	signalled: boolean;
	reply: number | undefined;
};
/** One event on one bus. A forwarded event is a child of the event it came from. */
type Node = {
	parent: Run | undefined;
	type: EventName;
	payload: number;
	runs: Run[];
	errors: string[];
	observers: number;
	delivering: boolean;
	finished: boolean;
};

const unsubscribed = "The subscription stopped";

const predict = (actions: readonly Action[]) => {
	const listeners: ModelListener[] = [];
	const cancellable: Emission[] = [];
	const hooks: { bus: Side; hook: "enrich" | "observe"; active: boolean }[] = [];
	const reached = new Set<string>();
	let sessionEnded = false;
	/** Settlements that happen after the running code returns. */
	let later: (() => void)[] = [];
	let emissions = 0;
	let seen = nothingSeen();

	const listen = (
		bus: Side,
		to: Target,
		script: Script | "forward",
		once: boolean,
		session: boolean,
	) => {
		const id = listeners.length;
		const attached = !(session && sessionEnded);
		listeners.push({
			id,
			bus,
			to,
			script,
			once,
			session,
			attached,
			stopped: attached ? undefined : "never listened",
			runs: [],
		});
	};

	const finishIfSettled = (node: Node, emission: Emission) => {
		if (node.finished || node.delivering || node.runs.some((run) => run.pending)) return;
		node.finished = true;
		const replies = node.runs.flatMap((run) => run.reply ?? []);
		const outcome = describeOutcome(replies, node.errors);
		for (let i = 0; i < node.observers; i++) {
			seen.hooks.push(`after ${node.type} ${node.payload} ${outcome}`);
		}
		if (node.parent) {
			settle(node.parent);
			return;
		}
		emission.finished = true;
		if (emission.wait && !emission.signal.aborted) {
			seen.outcomes.push(`${emission.id} ${describeResult(replies, node.errors)}`);
		}
	};

	const settle = (run: Run) => {
		if (!run.pending) return;
		run.pending = false;
		finishIfSettled(run.node, run.emission);
	};

	const fail = (run: Run) => {
		const error = `failure of ${run.listener.id}`;
		let node: Node | undefined = run.node;
		if (node.parent) reached.add("failure in a layer");
		while (node) {
			node.errors.push(error);
			node = node.parent?.node;
		}
		if (!run.emission.wait) seen.failures.push(`${run.emission.bus} ${error}`);
	};

	const signal = (run: Run, cause: "stop" | "emit") => {
		if (run.watched) {
			seen.aborts.push(`${cause} ${run.listener.id}`);
			if (!run.signalled) seen.aborts.push(`signal ${run.listener.id}`);
		}
		run.signalled = true;
		const { script } = run.listener;
		if (script === "wait" || (script === "wait-for-stop" && cause === "stop"))
			later.push(() => settle(run));
	};

	const stop = (listener: ModelListener | undefined, reason: string) => {
		if (!listener || listener.stopped) return;
		listener.attached = false;
		listener.stopped = reason;
		for (const run of listener.runs) signal(run, "stop");
	};

	const cancel = (latest: Emission | undefined) => {
		if (!latest || latest.signal.aborted) return;
		latest.signal.aborted = true;
		for (const emission of latest.signal.emissions) {
			for (const run of emission.runs) signal(run, "emit");
			if (emission.wait && !emission.finished) {
				if (emission.runs.some((run) => run.listener.script === "wait-for-stop")) {
					reached.add("cancelled while a listener keeps running");
				}
				seen.outcomes.push(`${emission.id} cancelled`);
			}
		}
	};

	const perform = (run: Run) => {
		const { listener, node, emission } = run;
		const { script, bus, id } = listener;
		if (script === "forward") {
			run.pending = true;
			deliver(1, "b", node.payload, emission, run);
			return;
		}

		seen.calls.push(`${id} ${node.type} ${node.payload}`);
		const reply = listener.to === "any" ? undefined : id;
		if (script === "throw") {
			fail(run);
			return;
		}
		if (script === "reject") {
			run.pending = true;
			later.push(() => {
				fail(run);
				settle(run);
			});
			return;
		}
		const waits = script === "wait" || script === "wait-for-stop";
		if (script === "watch" || waits) run.watched = true;
		if (waits) {
			run.pending = true;
			return;
		}

		run.reply = reply;
		if (script === "resolve") {
			run.pending = true;
			later.push(() => settle(run));
		}
		if (script === "stop-self") {
			stop(listener, unsubscribed);
			seen.aborts.push(`late ${id} true true ${emission.signal.aborted} ${listener.stopped}`);
		}
		if (script === "stop-next") {
			if (listeners[id + 1]?.attached) reached.add("stopped during an emit");
			stop(listeners[id + 1], unsubscribed);
		}
		if (script === "add") {
			reached.add("added during an emit");
			listen(bus, listener.to, "reply", false, false);
		}
		if (script === "echo" && node.type === "a") emit(bus, "b", node.payload, false, "none");
		if (script === "cancel") {
			if (cancellable.at(-1) === emission) reached.add("cancelled during an emit");
			cancel(cancellable.at(-1));
		}
	};

	const deliver = (
		bus: Side,
		type: EventName,
		sent: number,
		emission: Emission,
		parent: Run | undefined,
	) => {
		const active = hooks.filter((hook) => hook.active && hook.bus === bus);
		let payload = sent;
		for (const { hook } of active) {
			if (hook === "enrich") payload += 1;
			else seen.hooks.push(`before ${type} ${payload}`);
		}
		const node: Node = {
			parent,
			type,
			payload,
			runs: [],
			errors: [],
			observers: active.filter(({ hook }) => hook === "observe").length,
			delivering: true,
			finished: false,
		};

		const audience = listeners.filter(
			({ attached, bus: own, to }) =>
				attached && own === bus && (to === type || to === "any"),
		);
		for (const listener of audience) {
			if (emission.signal.aborted) break;
			if (!listener.attached) continue;
			if (listener.once) listener.attached = false;
			const run: Run = {
				listener,
				emission,
				node,
				watched: false,
				pending: false,
				signalled: false,
				reply: undefined,
			};
			listener.runs.push(run);
			node.runs.push(run);
			emission.runs.push(run);
			perform(run);
		}
		node.delivering = false;
		finishIfSettled(node, emission);
	};

	const emit = (bus: Side, type: EventName, payload: number, wait: boolean, from: Signal) => {
		const source = from === "latest" ? cancellable.at(-1) : undefined;
		const emission: Emission = {
			id: emissions++,
			bus,
			wait,
			signal: source?.signal ?? { aborted: false, emissions: [] },
			finished: false,
			runs: [],
		};
		if (emission.signal.aborted) {
			reached.add("emitted with an aborted signal");
			if (wait) seen.outcomes.push(`${emission.id} cancelled`);
			return;
		}

		emission.signal.emissions.push(emission);
		if (from !== "none") cancellable.push(emission);
		deliver(bus, type, payload, emission, undefined);
	};

	listen(0, "a", "forward", false, false);
	const record = actions.map((action, step) => {
		seen = nothingSeen();
		if (action.do === "on") {
			listen(action.bus, action.to, action.script, action.once, action.session);
		}
		if (action.do === "stop") stop(listeners[action.listener], unsubscribed);
		if (action.do === "end-session") {
			sessionEnded = true;
			for (const listener of listeners) {
				// One that already ran once let go of the signal, unless it is still running.
				const holds = listener.attached || listener.runs.some((run) => run.pending);
				if (!listener.session || !holds) continue;
				reached.add("stopped by a signal");
				stop(listener, "session over");
			}
		}
		if (action.do === "emit") {
			emit(action.bus, action.type, step * 10, action.wait, action.signal);
		}
		if (action.do === "cancel") cancel(cancellable[action.emit]);
		if (action.do === "use") hooks.push({ bus: action.bus, hook: action.hook, active: true });
		if (action.do === "unuse") {
			const hook = hooks[action.hook];
			if (hook) hook.active = false;
		}
		if (action.do === "dispose") {
			for (const listener of listeners) {
				if (listener.bus === action.bus && listener.attached) {
					stop(listener, "The bus was disposed");
				}
			}
		}
		while (later.length > 0) {
			const due = later;
			later = [];
			for (const run of due) run();
		}

		return sorted(seen);
	});

	return { record, reached };
};

// --------------------------------------------------------------------------------- Driver

type Events = Record<EventName, (payload: number) => unknown>;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Lets every settled promise reach whoever waits for it. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

const drive = async (
	actions: readonly Action[],
	observe: (checkpoint: string, value: unknown) => void,
) => {
	let seen = nothingSeen();
	const onError = (bus: Side) => (error: unknown) =>
		seen.failures.push(`${bus} ${messageOf(error)}`);
	const buses = [
		createBus<Events>({ onError: onError(0) }),
		createBus<Events>({ onError: onError(1) }),
	] as const;
	const stops: Subscription[] = [forward(buses[0], buses[1], { a: "b" })];
	const controllers: AbortController[] = [];
	const session = new AbortController();
	const unhooks: Subscription[] = [];
	let emissions = 0;

	const watch = (id: number, { signal, stopSignal, emitSignal }: ListenerContext) => {
		signal.addEventListener("abort", () => seen.aborts.push(`signal ${id}`));
		stopSignal.addEventListener("abort", () => seen.aborts.push(`stop ${id}`));
		emitSignal.addEventListener("abort", () => seen.aborts.push(`emit ${id}`));
	};

	const listen = (
		bus: Side,
		to: Target,
		script: Script,
		options: { once?: boolean; signal?: AbortSignal | undefined },
	) => {
		const id = stops.length;
		const run = (type: EventName, payload: number, context: ListenerContext): unknown => {
			seen.calls.push(`${id} ${type} ${payload}`);
			switch (script) {
				case "throw":
					throw new Error(`failure of ${id}`);
				case "reject":
					return Promise.reject(new Error(`failure of ${id}`));
				case "resolve":
					return Promise.resolve(id);
				case "watch":
					watch(id, context);
					break;
				case "wait":
				case "wait-for-stop": {
					watch(id, context);
					const signal = script === "wait" ? context.signal : context.stopSignal;

					return new Promise((_, reject) => {
						signal.addEventListener("abort", () => reject(signal.reason));
					});
				}
				case "stop-self": {
					stops[id]?.();
					const { signal, stopSignal, emitSignal } = context;
					const flags = [signal, stopSignal, emitSignal].map(({ aborted }) => aborted);
					seen.aborts.push(`late ${id} ${flags.join(" ")} ${stopSignal.reason.message}`);
					break;
				}
				case "stop-next":
					stops[id + 1]?.();
					break;
				case "add":
					listen(bus, to, "reply", {});
					break;
				case "echo":
					if (type === "a") {
						emissions++;
						buses[bus].emit("b", payload);
					}
					break;
				case "cancel":
					controllers.at(-1)?.abort();
					break;
				case "reply":
					break;
			}

			return id;
		};
		stops.push(
			to === "any"
				? buses[bus].onAny(
						(event, context) => run(event.type, event.payload, context),
						options,
					)
				: buses[bus].on(to, (payload, context) => run(to, payload, context), options),
		);
	};

	const emit = (action: Extract<Action, { do: "emit" }>, payload: number) => {
		const id = emissions++;
		const latest = action.signal === "latest" ? controllers.at(-1) : undefined;
		const controller = latest ?? new AbortController();
		const { signal } = controller;
		// The model does not record an emit that was cancelled before it started.
		if (action.signal !== "none" && !signal.aborted) controllers.push(controller);
		const options = action.signal === "none" ? undefined : { signal };
		const target = buses[action.bus];
		if (!action.wait) {
			target.emit(action.type, payload, options);
			return;
		}

		const report = (outcome: string) => seen.outcomes.push(`${id} ${outcome}`);
		target.emitAsync(action.type, payload, options).then(
			(replies) => report(describeResult(replies, [])),
			(error: unknown) => {
				if (error === signal.reason) return report("cancelled");
				if (!(error instanceof AggregateError)) throw error;
				return report(describeResult([], error.errors.map(messageOf)));
			},
		);
	};

	const observer = {
		before: (event: { type: PropertyKey; payload: number }) => {
			seen.hooks.push(`before ${String(event.type)} ${event.payload}`);
		},
		after: (
			event: { type: PropertyKey; payload: number },
			outcome: { replies: readonly unknown[]; errors: readonly unknown[] },
		) => {
			const text = describeOutcome(outcome.replies, outcome.errors.map(messageOf));
			seen.hooks.push(`after ${String(event.type)} ${event.payload} ${text}`);
		},
	};

	for (const [step, action] of actions.entries()) {
		seen = nothingSeen();
		switch (action.do) {
			case "on":
				listen(action.bus, action.to, action.script, {
					once: action.once,
					signal: action.session ? session.signal : undefined,
				});
				break;
			case "end-session":
				session.abort(new Error("session over"));
				break;
			case "stop":
				stops[action.listener]?.();
				break;
			case "emit":
				emit(action, step * 10);
				break;
			case "cancel":
				controllers[action.emit]?.abort();
				break;
			case "use":
				unhooks.push(
					buses[action.bus].use(
						action.hook === "observe"
							? observer
							: { before: (event) => ({ ...event, payload: event.payload + 1 }) },
					),
				);
				break;
			case "unuse":
				unhooks[action.hook]?.();
				break;
			case "dispose":
				buses[action.bus][Symbol.dispose]();
				break;
		}
		await settled();
		observe("action", sorted(seen));
	}
};

// ------------------------------------------------------------------------------ Histories

const side = fc.constantFrom<Side>(0, 1);
const eventName = fc.constantFrom<EventName>("a", "b");
const script = fc.constantFrom<Script>(
	"reply",
	"resolve",
	"throw",
	"reject",
	"watch",
	"wait",
	"wait-for-stop",
	"stop-self",
	"stop-next",
	"add",
	"echo",
	"cancel",
);
const on = fc.record({
	do: fc.constant("on" as const),
	bus: side,
	to: fc.constantFrom<Target>("a", "b", "any"),
	script,
	once: fc.boolean(),
	session: fc.boolean(),
});
const emitAction = fc.record({
	do: fc.constant("emit" as const),
	bus: side,
	type: eventName,
	wait: fc.boolean(),
	signal: fc.constantFrom<Signal>("none", "own", "latest"),
});
const action: fc.Arbitrary<Action> = fc.oneof(
	{ arbitrary: on, weight: 6 },
	{ arbitrary: emitAction, weight: 6 },
	{ arbitrary: fc.record({ do: fc.constant("stop" as const), listener: fc.nat(8) }), weight: 3 },
	{ arbitrary: fc.record({ do: fc.constant("cancel" as const), emit: fc.nat(3) }), weight: 2 },
	{ arbitrary: fc.record({ do: fc.constant("end-session" as const) }), weight: 1 },
	{
		arbitrary: fc.record({
			do: fc.constant("use" as const),
			bus: side,
			hook: fc.constantFrom("enrich" as const, "observe" as const),
		}),
		weight: 1,
	},
	{ arbitrary: fc.record({ do: fc.constant("unuse" as const), hook: fc.nat(2) }), weight: 1 },
	{ arbitrary: fc.record({ do: fc.constant("dispose" as const), bus: side }), weight: 1 },
);

const listenerOn = (bus: Side, to: Target, runs: Script): Action => ({
	do: "on",
	bus,
	to,
	script: runs,
	once: false,
	session: true,
});
const emitA: Action = { do: "emit", bus: 0, type: "a", wait: true, signal: "own" };

/** Each kind of observation belongs to one promise, so a failure names the promise. */
const laws = {
	calls: "delivery",
	outcomes: "replies",
	failures: "failures",
	aborts: "cancellation",
	hooks: "hooks",
} as const;
const kinds = ["calls", "outcomes", "failures", "aborts", "hooks"] as const;

oracleProperty({
	id: "bus",
	law: {
		statement:
			"Listeners run in the order they were added, each failure is reported once, replies are flat and ordered, and stopping or cancelling signals exactly the work it concerns.",
		authority: "notes/requirements.md: Emitting, Listening, Composition, Hooks and extensions",
		limits: "Does not cover extensions, throwing hooks, released memory, or durations.",
	},
	histories: {
		arbitrary: fc.array(action, { minLength: 1, maxLength: 14 }),
		runs: 400,
		fixedSeeds: [1, 2],
		bases: 3,
		states: [
			"stopped during an emit",
			"added during an emit",
			"cancelled during an emit",
			"failure in a layer",
			"stopped by a signal",
			"emitted with an aborted signal",
			"cancelled while a listener keeps running",
		],
		constructed: [
			{
				name: "a listener stops the next one",
				enters: ["stopped during an emit"],
				build: (rest) => [
					listenerOn(0, "a", "stop-next"),
					listenerOn(0, "any", "reply"),
					emitA,
					...rest.slice(0, 10),
				],
			},
			{
				name: "a listener adds another",
				enters: ["added during an emit"],
				build: (rest) => [listenerOn(0, "a", "add"), emitA, emitA, ...rest.slice(0, 10)],
			},
			{
				name: "a listener cancels its emit",
				enters: ["cancelled during an emit"],
				build: (rest) => [
					listenerOn(1, "b", "watch"),
					listenerOn(1, "b", "cancel"),
					listenerOn(0, "a", "reply"),
					emitA,
					...rest.slice(0, 10),
				],
			},
			{
				name: "a forwarded event fails",
				enters: ["failure in a layer"],
				build: (rest) => [
					{ do: "use", bus: 0, hook: "observe" },
					listenerOn(1, "b", "reject"),
					{ do: "emit", bus: 0, type: "a", wait: false, signal: "none" },
					emitA,
					...rest.slice(0, 10),
				],
			},
			{
				name: "a signal stops listeners",
				enters: ["stopped by a signal"],
				build: (rest) => [
					listenerOn(0, "a", "stop-self"),
					listenerOn(0, "any", "watch"),
					emitA,
					{ do: "end-session" },
					...rest.slice(0, 10),
				],
			},
			{
				name: "a cancel does not wait for listeners",
				enters: [
					"cancelled while a listener keeps running",
					"emitted with an aborted signal",
				],
				build: (rest) => [
					listenerOn(0, "a", "wait-for-stop"),
					emitA,
					{ do: "cancel", emit: 0 },
					{ do: "emit", bus: 0, type: "a", wait: true, signal: "latest" },
					...rest.slice(0, 10),
				],
			},
			{
				name: "a listener cancels an emit that another keeps running",
				enters: ["cancelled during an emit", "cancelled while a listener keeps running"],
				build: (rest) => [
					listenerOn(0, "a", "wait-for-stop"),
					listenerOn(0, "a", "cancel"),
					emitA,
					...rest.slice(0, 10),
				],
			},
		],
	},
	model: predict,
	reached: (_plan, _trace, { reached }) => reached,
	driver: drive,
	check: (_plan, observations, { record }) => {
		for (const [step, expected] of record.entries()) {
			const actual = observations[step]?.value;
			if (typeof actual !== "object" || actual === null) {
				return { kind: "violation", checkpoint: "action", difference: "nothing recorded" };
			}
			for (const kind of kinds) {
				const found = differs(
					`action ${step}`,
					laws[kind],
					Reflect.get(actual, kind),
					expected[kind],
				);
				if (found) return found;
			}
		}

		return pass;
	},
	// Work is counted in evaluated expressions, so this fails when a fast path stops working.
	work: { ratio: 1.05 },
	owns: [
		"src/dispatcher.ts",
		"src/listener-index.ts",
		"src/registration.ts",
		"src/subscription.ts",
	],
});
