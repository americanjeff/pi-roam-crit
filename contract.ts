import {
	arr,
	bool,
	int,
	listOf,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { critPlugin } from "./plugin.ts";

/** Channel for messages between the Pi page and sandboxed Crit frames. */
export const CRIT_FRAME_CHANNEL = "americanjeff.crit.frame.v1";
/** Ticket header accepted by the review proxy and parent relay. */
export const CRIT_TICKET_HEADER = "x-crit-ticket";

/** User-facing explanation for disabled live and preview reviews. */
export const LIVE_PREVIEW_DISABLED = "Live and HTML preview reviews are temporarily disabled in Pi Roam";

export const CritReviewStatus = oneOf("starting", "open", "finished", "stopped", "failed");
export type CritReviewStatus = Static<typeof CritReviewStatus>;

export const CritReview = obj({
	session: SessionId,
	key: str({ min: 12, max: 12 }),
	cwd: str(),
	args: arr(str()),
	host: str(),
	port: int({ min: 1, max: 65_535 }),
	pid: int({ min: 1 }),
	reviewPath: str(),
	branch: str(),
	createdAt: int({ min: 0 }),
	status: CritReviewStatus,
	approved: opt(bool()),
	unresolved: int({ min: 0 }),
	finishId: opt(str()),
	error: opt(str()),
});
export type CritReview = Static<typeof CritReview>;

/** Whether review args select a disabled live or preview mode. */
export function isLiveOrPreviewReview(review: Pick<CritReview, "args">): boolean {
	return review.args.includes("--live-origin") || review.args.includes("--preview-file");
}

export const DiffTarget = obj({ kind: lit("diff"), baseBranch: opt(str()) });
export const FilesTarget = obj({ kind: lit("files"), paths: arr(str()) });
export const LiveTarget = obj({ kind: lit("live"), url: str() });
export const PreviewTarget = obj({ kind: lit("preview"), path: str() });
export const PlanTarget = obj({ kind: lit("plan"), path: str() });
export const PrTarget = obj({ kind: lit("pr"), value: str() });
export const MrTarget = obj({ kind: lit("mr"), value: str() });
export const RangeTarget = obj({
	kind: lit("range"),
	range: str(),
	scope: opt(oneOf("layer", "full-stack")),
});

export const CritTarget = union([
	DiffTarget,
	FilesTarget,
	LiveTarget,
	PreviewTarget,
	PlanTarget,
	PrTarget,
	MrTarget,
	RangeTarget,
]);
export type CritTarget = Static<typeof CritTarget>;

export const CritReviews = critPlugin.remote("reviews", {
	version: 2,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { reviews: listOf(CritReview) },
	events: { started: CritReview },
	methods: {
		get: method(obj({ key: str() }), union([CritReview, nul()])),
		ticket: method(obj({ key: str() }), str()),
		start: method(obj({ target: CritTarget }), CritReview),
		stop: method(obj({ key: str() }), CritReview),
	},
	ticks: {
		read: { gives: ["reviews", "get", "started", "ticket"] },
		write: { gives: ["read", "start", "stop"] },
	},
});

/** Review UI path; the proxy enforces authentication for non-public routes. */
export function critReviewPath(session: SessionId, key: string, mode?: "live" | "preview"): string {
	const base = `${critPlugin.route("review")}/${encodeURIComponent(session)}/${encodeURIComponent(key)}/`;
	return mode === undefined ? base : `${base}${mode}`;
}
