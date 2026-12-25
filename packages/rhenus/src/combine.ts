const isGroup = (value: unknown): value is object => typeof value === "object" && value !== null;

/**
 * Puts two halves together, usually the emitter of one bus and the listener of another. When
 * an extension added members to both halves under one name, the result has all of them.
 */
export function combine<A extends object, B extends object>(first: A, second: B): A & B;
export function combine(first: object, second: object): object {
	const both: Record<PropertyKey, unknown> = { ...first, ...second };
	for (const key of Reflect.ownKeys(second)) {
		const [ours, theirs]: unknown[] = [Reflect.get(first, key), Reflect.get(second, key)];
		if (isGroup(ours) && isGroup(theirs)) both[key] = { ...ours, ...theirs };
	}

	return both;
}
