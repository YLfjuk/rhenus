export type ListenerContext = {
	/** Aborts when the emitter cancels or this subscription stops, whichever is first. */
	readonly signal: AbortSignal;
	/** Aborts only when the emitter cancels. */
	readonly emitSignal: AbortSignal;
	/** Aborts only when this subscription stops. */
	readonly stopSignal: AbortSignal;
};

/** What one emit carries through every bus it is forwarded to. */
export type Delivery = {
	readonly emitSignal: AbortSignal | undefined;
	readonly fail: (error: unknown) => void;
	/** Whether the emitter waits for listeners. */
	readonly awaited: boolean;
};

export type Run = (input: any, context: DeliveryContext) => unknown;

type RegistrationOptions = {
	readonly id: number;
	readonly type: PropertyKey | undefined;
	readonly run: Run;
	readonly replies: boolean;
	readonly once: boolean;
};

export class Registration {
	readonly id: number;
	/** `undefined` listens to every event. */
	readonly type: PropertyKey | undefined;
	readonly run: Run;
	readonly replies: boolean;
	readonly once: boolean;
	listening = true;
	/** Removes this registration from the signal passed when it was added. */
	unlink: (() => void) | undefined;
	#stopReason: (() => unknown) | undefined;
	#controller: AbortController | undefined;

	constructor({ id, type, run, replies, once }: RegistrationOptions) {
		this.id = id;
		this.type = type;
		this.run = run;
		this.replies = replies;
		this.once = once;
	}

	get stopSignal(): AbortSignal {
		if (!this.#controller) {
			this.#controller = new AbortController();
			if (this.#stopReason) this.#controller.abort(this.#stopReason());
		}

		return this.#controller.signal;
	}

	/** Takes a function because most listeners never look at why they stopped. */
	stop(reason: () => unknown): void {
		if (this.#stopReason) return;

		this.#stopReason = reason;
		this.unlink?.();
		this.#controller?.abort(reason());
	}

	wasStoppedWith(error: unknown): boolean {
		return this.#stopReason !== undefined && this.stopSignal.reason === error;
	}
}

/** Creates each signal on first read, because creating one costs more than a whole emit. */
export class DeliveryContext implements ListenerContext {
	readonly delivery: Delivery;
	readonly #registration: Registration;
	#emitSignal: AbortSignal | undefined;
	#signal: AbortSignal | undefined;

	constructor(registration: Registration, delivery: Delivery) {
		this.#registration = registration;
		this.delivery = delivery;
	}

	get stopSignal(): AbortSignal {
		return this.#registration.stopSignal;
	}

	get emitSignal(): AbortSignal {
		this.#emitSignal ??= this.delivery.emitSignal ?? new AbortController().signal;

		return this.#emitSignal;
	}

	get signal(): AbortSignal {
		const { emitSignal } = this.delivery;
		this.#signal ??= emitSignal
			? AbortSignal.any([this.stopSignal, emitSignal])
			: this.stopSignal;

		return this.#signal;
	}
}
