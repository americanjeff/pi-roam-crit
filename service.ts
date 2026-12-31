import { join, resolve } from "node:path";
import {
	type Admit,
	allow,
	type Ctx,
	constant,
	deny,
	forbidden,
	invalid,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, OneThing, type ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import type { CritFollower, CritStore } from "./contract.server.ts";
import { type CritReview, type CritReviews, type CritTarget, LIVE_PREVIEW_DISABLED } from "./contract.ts";
import {
	containedPath,
	critKey,
	daemonAlive,
	legacyCritKey,
	pathEscapes,
	primaryCritStateDir,
	signalRoundComplete,
	startCrit,
	stopCrit,
} from "./crit.ts";

const READ = allow({ granted: ["read"] });
const WRITE = allow({ granted: ["read", "write"] });
const DENIED = deny("crit: no access to this session");

export const admitReviews: Admit<typeof CritReviews, PiRoamPrincipal> = ({ session }, principal, self) => {
	if (principal === undefined) return constant(DENIED);
	switch (principal.kind) {
		case "server":
			return constant(WRITE);
		case "worker":
			return constant(principal.session === session ? WRITE : DENIED);
		case "person": {
			const access = self.get(SessionAccess, { session, callerKey: callerKey(principal) });
			return self.derive([access.answer], ([answer]) => {
				if (answer === null || answer === undefined) return DENIED;
				return answer.ticks.includes("send") ? WRITE : answer.ticks.includes("read") ? READ : DENIED;
			});
		}
	}
};

export async function requireWrite(session: SessionId, ctx: Ctx): Promise<void> {
	const principal = ctx.principal as PiRoamPrincipal | undefined;
	if (principal === undefined) throw forbidden("crit: a signed-in caller is required");
	if (principal.kind === "server") return;
	if (principal.kind === "worker") {
		if (principal.session === session) return;
		throw forbidden("crit: a worker can act only on its own session");
	}
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	try {
		const answer = await until(access.answer, (value) => value !== undefined, ctx);
		if (answer?.ticks.includes("send") !== true) throw forbidden("crit: Send access is required to change a review");
	} finally {
		access.release();
	}
}

export async function requireRead(session: SessionId, ctx: Ctx): Promise<void> {
	const principal = ctx.principal as PiRoamPrincipal | undefined;
	if (principal === undefined) throw forbidden("crit: a signed-in caller is required");
	if (principal.kind === "server") return;
	if (principal.kind === "worker") {
		if (principal.session === session) return;
		throw forbidden("crit: a worker can read only its own session");
	}
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	try {
		const answer = await until(access.answer, (value) => value !== undefined, ctx);
		if (answer?.ticks.includes("read") !== true) throw forbidden("crit: Read access is required to view a review");
	} finally {
		access.release();
	}
}

/** Read the session's current location without starting its worker. */
export async function sessionLocation(session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<Location | null> {
	const principal = ctx.principal;
	if (principal === undefined) throw forbidden("crit: a signed-in caller is required");
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	try {
		const answer = await until(access.answer, (value) => value !== undefined, ctx);
		if (answer === null) throw forbidden("crit: the caller is not let in on this session");
		const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
		try {
			return await until(agent.location, (value) => value !== undefined, ctx);
		} finally {
			agent.release();
		}
	} finally {
		access.release();
	}
}

/** Reject live and preview targets while Pi Roam disables those modes. */
export function assertTargetSupported(target: CritTarget): void {
	if (target.kind === "live" || target.kind === "preview") throw invalid("args", LIVE_PREVIEW_DISABLED);
}

export async function startReview(
	runtime: { readonly value: ServerRuntime },
	store: Reference<typeof CritStore>,
	follower: Reference<typeof CritFollower>,
	session: SessionId,
	target: CritTarget,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<CritReview> {
	await requireWrite(session, ctx);
	assertTargetSupported(target);
	const location = await sessionLocation(session, ctx);
	const device = (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value;
	if (location === null || location.machine !== device)
		throw invalid(
			"args",
			"Crit reviews currently start on This device; move the session's folder to This device first",
		);
	const cwd = location.folder;
	const args = daemonArgs(target, cwd, runtime.value.home);
	const key = critKey(session, cwd, args);
	const running = await startCrit(key, cwd, args, runtime.value.home, process.env, legacyCritKey(session, args));
	const reviewKey = running.key;
	const existing = await store.get({ session, key: reviewKey }, ctx);
	if (existing !== null && running.entry.pid === existing.pid) await signalRoundComplete(running.entry);
	const review: CritReview = {
		session,
		key: reviewKey,
		cwd,
		args: [...args],
		host: "127.0.0.1",
		port: running.entry.port,
		pid: running.entry.pid,
		reviewPath: running.entry.review_path,
		branch: running.entry.branch,
		createdAt: existing?.createdAt ?? Date.now(),
		status: "open",
		approved: undefined,
		unresolved: 0,
		finishId: existing?.finishId,
		error: undefined,
	};
	await store.save(review, ctx);
	await follower.start(review, ctx);
	return review;
}

export async function stopReview(
	store: Reference<typeof CritStore>,
	follower: Reference<typeof CritFollower>,
	session: SessionId,
	key: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<CritReview> {
	await requireWrite(session, ctx);
	const review = await store.get({ session, key }, ctx);
	if (review === null) throw invalid("args", `No Crit review ${key} belongs to this session`);
	if (review.status === "stopped") return review;
	const entry = {
		pid: review.pid,
		port: review.port,
		host: review.host,
		cwd: review.cwd,
		branch: review.branch,
		review_path: review.reviewPath,
		started_at: new Date(review.createdAt).toISOString(),
	};
	if (await daemonAlive(entry, { key })) await stopCrit(entry);
	await follower.stop({ session, key }, ctx);
	const stopped: CritReview = { ...review, status: "stopped", error: undefined };
	await store.save(stopped, ctx);
	return stopped;
}

export function daemonArgs(target: CritTarget, cwd: string, home: string): string[] {
	switch (target.kind) {
		case "diff":
			return target.baseBranch === undefined ? [] : ["--base-branch", target.baseBranch];
		case "files": {
			if (target.paths.length === 0) throw invalid("args", "Give Crit at least one file or directory");
			return target.paths.map((path) => containedPath(cwd, path));
		}
		case "live": {
			const url = new URL(target.url);
			if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password)
				throw invalid("args", "Crit live reviews need an HTTP(S) URL without credentials");
			return ["--live-origin", url.toString()];
		}
		case "preview":
			return ["--preview-file", containedPath(cwd, target.path)];
		case "plan": {
			const path = planPath(cwd, home, target.path);
			const planDir = path.slice(0, path.lastIndexOf("/"));
			const name = planDir.split("/").at(-1);
			if (!name) throw invalid("args", "A Crit plan file must be inside a named plan directory");
			return ["--plan-dir", planDir, "--name", name, path];
		}
		case "pr":
			return ["--pr", target.value];
		case "mr":
			return ["--mr", target.value];
		case "range":
			return ["--range", target.range, ...(target.scope === undefined ? [] : ["--scope", target.scope])];
	}
}

export function critPlansRoot(home: string): string {
	return join(primaryCritStateDir(home), "plans");
}

function planPath(cwd: string, home: string, path: string): string {
	try {
		return containedPath(cwd, path);
	} catch (cwdError) {
		if (!pathEscapes(cwd, resolve(cwd, path))) throw cwdError;
		try {
			return containedPath(critPlansRoot(home), path);
		} catch {
			throw cwdError;
		}
	}
}
