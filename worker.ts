import { contribute, defineFacet, obj, type SessionId, str } from "@earendil-works/pi-roam/v1";
import { chord, defineExtension, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { CritReview, CritReviews, CritTarget } from "./contract.ts";
import { critPlugin } from "./plugin.ts";

export default defineFacet((host) => {
	contribute(host, critPlugin.id("harness"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const session = runtime.value.session;
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: critPlugin.id("extension"),
				namespace: {
					name: "americanjeff__crit",
					description: "Crit reviews in a Pi Roam tab, with event-driven session wake-up.",
				},
				tools: [startTool(session), stopTool(session)],
			}),
		]);
	});
});

function startTool(session: SessionId) {
	return defineTool({
		name: "americanjeff__crit__start",
		description:
			"Use when the user says ‘review this with crit’, ‘Crit review’, or asks for a Crit review. Starts the review in this session's Crit reviews tab in the background and returns its registry row immediately; it does not launch an external browser or wait for the review. The tab opens and selects the review automatically. When the reviewer finishes, Crit's event stream wakes this session with the feedback. Targets: diff, files, existing plan file, GitHub PR, GitLab MR, or commit range. Live URL and HTML preview are temporarily disabled. Starting an existing review also signals round-complete.",
		parameters: obj({ target: CritTarget }),
		structuredOutputSchema: obj({ review: CritReview }),
		execute: async ({ target }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const reviews = await ctx.get(CritReviews, { session });
					try {
						return { review: await reviews.start!({ target }, ctx) };
					} finally {
						reviews.release();
					}
				}, context),
			),
	});
}

function stopTool(session: SessionId) {
	return defineTool({
		name: "americanjeff__crit__stop",
		description: "Stop one of this session's Crit review daemons by its review key.",
		parameters: obj({ key: str({ min: 12, max: 12 }) }),
		structuredOutputSchema: obj({ review: CritReview }),
		execute: async ({ key }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const reviews = await ctx.get(CritReviews, { session });
					try {
						return { review: await reviews.stop!({ key }, ctx) };
					} finally {
						reviews.release();
					}
				}, context),
			),
	});
}
