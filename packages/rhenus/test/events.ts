export type Doc = { readonly id: string; readonly title: string };

export type ToSystem = {
	save: (doc: Doc) => number;
	close: () => boolean;
};

export type ToUser = {
	save: (result: { readonly ok: boolean }) => void;
	toast: (text: string) => void;
};

export const doc: Doc = { id: "1", title: " Draft " };

/** Rejects with the signal's reason, like `fetch` does. */
export const untilAborted = (signal: AbortSignal) =>
	new Promise<never>((_, reject) => {
		signal.addEventListener("abort", () => reject(signal.reason), { once: true });
	});

export const deferred = () => {
	let settle: (() => void) | undefined;
	const promise = new Promise<void>((resolve) => {
		settle = resolve;
	});

	return { promise, resolve: () => settle?.() };
};

/** Lets promise callbacks that are already queued run. */
export const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
