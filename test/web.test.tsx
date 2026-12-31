// roam-test: server test/component-server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { type CritReview, CritReviews, critReviewPath, LIVE_PREVIEW_DISABLED } from "../contract.ts";
import { ReviewFrame } from "../web.tsx";
import { saveReview } from "./web.node.ts";

const BY = { kind: "plugin", plugin: ids.plugin("americanjeff.crit") } as const;

async function makeSession(page: ComponentPage): Promise<SessionId> {
	const session = ids.session(
		await page.things.makeWorkspace({
			kind: SessionWorkspace.name,
			workspace: page.team,
			name: "Crit review session",
			input: { location: null, shared: true },
			by: BY,
		}),
	);
	const agent = (await page.things.placesIn(session)).find(({ kind }) => kind === AgentKind.name)?.thing;
	assert.ok(agent !== undefined, "the session has its agent thing");
	await page.things.setRole({
		workspace: session,
		thing: agent,
		party: { kind: "person", person: page.person },
		role: "viewer",
		source: BY,
		by: BY,
	});
	return session;
}

function review(session: SessionId, key: string, args: readonly string[] = []): CritReview {
	return {
		session,
		key,
		cwd: "/work",
		args: [...args],
		host: "127.0.0.1",
		port: 12345,
		pid: 123,
		reviewPath: `/work/.crit/reviews/${key}`,
		branch: "main",
		createdAt: 1,
		status: "open",
		approved: undefined,
		unresolved: 0,
		finishId: undefined,
		error: undefined,
	};
}

function frame(session: SessionId, current: CritReview, key?: string) {
	return <ReviewFrame key={key} session={session} review={current} onDismiss={undefined} onStop={undefined} />;
}

it("loads a review ticket before drawing the sandboxed Crit iframe", async () => {
	const page = await componentPage({ as: "viewer" });
	const session = await makeSession(page);
	const current = review(session, "abcdef123456");
	await saveReview(current);
	const ticket = page.calls.hold(CritReviews, "ticket");
	page.render(frame(session, current));
	const made = await ticket.made;
	assert.deepEqual(made.args, [{ key: current.key }]);
	assert.ok(document.querySelector("iframe") === null, "the iframe waits for its ticket");
	ticket.release();
	const iframe = await page.screen.findByTitle(`Crit reviews ${current.key}`);
	await page.loaded();
	assert.equal(iframe.getAttribute("src"), critReviewPath(session, current.key));
	assert.equal(iframe.getAttribute("sandbox"), "allow-scripts allow-forms allow-modals allow-popups");
	assert.equal(iframe.getAttribute("referrerpolicy"), "no-referrer");
	assert.deepEqual(
		page.calls.log.filter(({ method }) => method === "ticket").map(({ args }) => args),
		[[{ key: current.key }]],
	);
});

it("disables live and preview reviews without requesting a ticket or drawing a frame", async () => {
	const page = await componentPage({ as: "viewer" });
	const session = await makeSession(page);
	for (const [key, args] of [
		["123456789abc", ["--live-origin", "http://localhost:3000"]],
		["ffffffffffff", ["--preview-file", "preview.html"]],
	] as const) {
		const current = review(session, key, args);
		await saveReview(current);
		page.render(frame(session, current, key));
		await page.screen.findByText(current.reviewPath);
		await page.screen.findByText(LIVE_PREVIEW_DISABLED);
		await page.loaded();
		assert.ok(document.querySelector("iframe") === null, `${key} has no iframe`);
		assert.ok(page.screen.queryByRole("button", { name: "Try again" }) === null, `${key} has no retry`);
	}
	assert.deepEqual(
		page.calls.log.filter(({ method }) => method === "ticket").map(({ args }) => args),
		[],
	);
});
