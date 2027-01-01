import { contribute, defineFacet, obj, type SessionId, str } from "@earendil-works/pi-roam/v1";
import { chord, defineExtension, section, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { CritReview, CritReviews, CritTarget } from "./contract.ts";
import { critPlugin } from "./plugin.ts";

const CRIT_USAGE_GUIDANCE = [
	"Use Crit only when the user explicitly asks to use Crit (for example ‘review this with crit’, ‘Crit review’, or ‘review with Crit’). A generic request to review code, a plan, a diff, a PR, or a page does not count.",
	"Use americanjeff__crit__start with an appropriate target. Do not ask the user which mode to use: use the target named by the user, a plan file written earlier in the conversation, or the current branch diff otherwise.",
	`{ "kind": "diff" } for the current branch diff; { "kind": "files", "paths": ["path/to/file"] } for files or directories; { "kind": "plan", "path": "path/to/current.md" } for an existing plan; or { "kind": "pr", "value": "123" }, { "kind": "mr", "value": "123" }, or { "kind": "range", "range": "main..feature" } for those review types.`,
	"Live URL and HTML preview targets are temporarily disabled; do not request them. Use diff, files, plan, PR, MR, or range targets instead. Note that remote machine support is not yet implemented, so reviews cannot currently start for sessions running on a different machine from the one running Pi Roam.",
	"Tell the user that the review is open in Add a view → Crit reviews. The plugin opens and selects the tab automatically.",
	"When the reviewer finishes, the plugin sends feedback as a followUp input. Read unresolved comments with crit comments --json <review-path>; for plan-mode reviews, use crit comments --plan <slug>.",
	"Address each comment and apply any suggestion block. Reply with what you did using crit comment --reply-to <id> --author 'Pi' '<what you did>' (add --plan <slug> for plan-mode reviews); put explanations in those replies, not in chat. Do not pass --resolve unless the user explicitly asks.",
	"To start the next round, use americanjeff__crit__start again with the same target; it signals Crit's round-complete endpoint. Use americanjeff__crit__stop with the review key to stop a review. After replying, tell the user to review the changes in the Crit reviews tab and click Finish Review when ready. When the reviewer approves, make any last requested changes and then stop; do not start another review round.",
	"Do not launch a separate foreground crit process or open an external browser while this plugin is available.",
].join("\n");

export function critExtension(session: SessionId) {
	return defineExtension({
		name: critPlugin.id("extension"),
		namespace: {
			name: "americanjeff__crit",
			description: "Crit reviews in a Pi Roam tab, with event-driven session wake-up.",
		},
		tools: [startTool(session), stopTool(session)],
		sections: [section("crit", () => CRIT_USAGE_GUIDANCE)],
	});
}

export default defineFacet((host) => {
	contribute(host, critPlugin.id("harness"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const session = runtime.value.session;
		self.contribute(HarnessPlugins, [critExtension(session)]);
	});
});

function startTool(session: SessionId) {
	return defineTool({
		name: "americanjeff__crit__start",
		description:
			"Use only when the user explicitly asks to use Crit (for example ‘review this with crit’, ‘Crit review’, or ‘review with Crit’); a generic review request does not count. Starts the review in this session's Crit reviews tab in the background and returns its registry row immediately; it does not launch an external browser or wait for the review. The tab opens and selects the review automatically. When the reviewer finishes, Crit's event stream wakes this session with the feedback. Targets: diff, files, existing plan file, GitHub PR, GitLab MR, or commit range. Live URL and HTML preview are temporarily disabled. Starting an existing review also signals round-complete.",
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
