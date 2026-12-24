// @vitest-environment happy-dom
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

import { StrictMode } from "react";
import type { PropsWithChildren } from "react";

import { createBus } from "rhenus";
import type { Emitter, Listener } from "rhenus";
import { createBusContext, useEvent } from "rhenus/react";
import type { ToSystem, ToUser } from "./events.ts";

type Consumer = Emitter<ToSystem> & Listener<ToUser>;

type ToastProps = { readonly bus: Listener<ToUser>; readonly onToast: (text: string) => void };

function Toast(props: ToastProps) {
	const { bus, onToast } = props;
	useEvent(bus, "toast", onToast);

	return null;
}

describe("useEvent", () => {
	it("calls the latest listener once per event, until unmounted", () => {
		const bus = createBus<ToUser>();
		const first = vi.fn();
		const latest = vi.fn();
		const view = render(<Toast bus={bus} onToast={first} />, { wrapper: StrictMode });
		bus.emit("toast", "one");

		view.rerender(<Toast bus={bus} onToast={latest} />);
		bus.emit("toast", "two");
		view.unmount();
		bus.emit("toast", "three");

		expect(first.mock.calls).toEqual([["one", expect.anything()]]);
		expect(latest.mock.calls).toEqual([["two", expect.anything()]]);
	});

	it("follows the bus it is given", () => {
		const before = createBus<ToUser>();
		const after = createBus<ToUser>();
		const listener = vi.fn();
		const view = render(<Toast bus={before} onToast={listener} />);

		view.rerender(<Toast bus={after} onToast={listener} />);
		before.emit("toast", "before");
		after.emit("toast", "after");

		expect(listener.mock.calls).toEqual([["after", expect.anything()]]);
	});

	it("passes on replies, and aborts running work when unmounted", async () => {
		const bus = createBus<{ load: () => number }>();
		const aborted = vi.fn();
		function Loader() {
			useEvent(bus, "load", async (_, { signal }) => {
				signal.addEventListener("abort", aborted);
				return 1;
			});

			return null;
		}
		const view = render(<Loader />);

		expect(await bus.emitAsync("load")).toEqual([1]);
		expect(aborted).not.toHaveBeenCalled();
		view.unmount();
		expect(aborted).toHaveBeenCalledOnce();
	});
});

describe("createBusContext", () => {
	it("provides one side of a bus to components below", () => {
		const { BusProvider, useBus } = createBusContext<Consumer>();
		const toSystem = createBus<ToSystem>();
		const toUser = createBus<ToUser>();
		const closed = vi.fn(() => true);
		toSystem.on("close", closed);
		function Closer() {
			const bus = useBus();
			useEvent(bus, "toast", () => bus.emit("close"));
			// @ts-expect-error The consumer emits close, but cannot hear it.
			useEvent(bus, "close", () => true);

			return null;
		}
		const consumer = { ...toSystem.emitter, ...toUser.listener };
		render(<Closer />, {
			wrapper: (props: PropsWithChildren) => <BusProvider bus={consumer} {...props} />,
		});

		toUser.emit("toast", "hi");

		expect(closed).toHaveBeenCalledOnce();
		vi.spyOn(console, "error").mockImplementation(() => {});
		expect(() => render(<Closer />)).toThrow("BusProvider");
	});
});
