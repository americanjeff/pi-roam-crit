import { arr, bool, event, method, nul, obj, queries, SessionId, str, union } from "@earendil-works/pi-roam/v1";
import { CritReview } from "./contract.ts";
import { critPlugin } from "./plugin.ts";

/** Server-only started event shared by all review clients. */
export const CritStarted = critPlugin.local("started", {
	version: 1,
	params: { session: SessionId },
	members: {
		started: event(CritReview),
		emit: method(CritReview, nul()),
	},
});

/** Host-lifetime control for the shared event follower. */
export const CritFollower = critPlugin.local("follower", {
	version: 1,
	params: {},
	members: {
		ready: bool(),
		start: method(CritReview, nul()),
		stop: method(obj({ session: SessionId, key: str() }), nul()),
	},
});

/** Server-only review registry; local contracts are not page APIs. */
export const CritStore = critPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		rows: queries(CritReview, { ofSession: obj({ session: SessionId }), all: obj({}) }),
		list: method(obj({ session: SessionId }), arr(CritReview)),
		listAll: method(obj({}), arr(CritReview)),
		get: method(obj({ session: SessionId, key: str() }), union([CritReview, nul()])),
		save: method(CritReview, CritReview),
		remove: method(obj({ session: SessionId, key: str() })),
	},
});
