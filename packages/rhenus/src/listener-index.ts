import type { Registration } from "./registration.ts";

const byAge = (a: Registration, b: Registration) => a.id - b.id;

/** Finds the listeners of an event in the order they were added. */
export const createListenerIndex = () => {
	const byType = new Map<PropertyKey, Set<Registration>>();
	const forAll = new Set<Registration>();
	// A change drops a list instead of editing it, so an emit keeps the one it started with.
	const lists = new Map<PropertyKey, readonly Registration[]>();
	let forAllList: readonly Registration[] | undefined;

	const dropLists = (type: PropertyKey | undefined) => {
		if (type !== undefined) {
			lists.delete(type);
			return;
		}

		lists.clear();
		forAllList = undefined;
	};

	const add = (registration: Registration) => {
		const { type } = registration;
		dropLists(type);
		if (type === undefined) {
			forAll.add(registration);
			return;
		}

		const siblings = byType.get(type);
		if (siblings) siblings.add(registration);
		else byType.set(type, new Set([registration]));
	};

	const remove = (registration: Registration) => {
		const { type } = registration;
		dropLists(type);
		if (type === undefined) {
			forAll.delete(registration);
			return;
		}

		const siblings = byType.get(type);
		siblings?.delete(registration);
		if (siblings?.size === 0) byType.delete(type);
	};

	const find = (type: PropertyKey): readonly Registration[] => {
		const known = lists.get(type);
		if (known) return known;

		const own = byType.get(type);
		// Do not keep a list for a type nobody listens to; emitted names may be unbounded.
		if (!own) return (forAllList ??= [...forAll]);

		const list = forAll.size === 0 ? [...own] : [...own, ...forAll].toSorted(byAge);
		lists.set(type, list);

		return list;
	};

	const all = () => [...[...byType.values()].flatMap((own) => [...own]), ...forAll];

	return { add, remove, find, all };
};
