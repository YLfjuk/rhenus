import { EventClient } from "@tanstack/devtools-event-client";

import { record } from "./devtools.ts";
import type { EventRecord, RecordOptions } from "./devtools.ts";
import type { Hooks } from "./index.ts";

/** The events of the `rhenus` plugin, for an `EventClient` that reads them. */
export type RhenusDevtoolsEvents = { event: EventRecord };

/**
 * Creates hooks that send a record of every event to TanStack Devtools as `rhenus:event`. The
 * client sends nothing unless `NODE_ENV` is `development`.
 */
export const tanstackDevtools = ({ name }: Pick<RecordOptions, "name">): Hooks<any> => {
	const client = new EventClient<RhenusDevtoolsEvents>({ pluginId: "rhenus" });

	return record({ name, send: (event) => client.emit("event", event) });
};
