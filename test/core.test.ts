import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { type CritReview, isLiveOrPreviewReview } from "../contract.ts";
import { containedPath, critKey, legacyCritKey } from "../crit.ts";
import { CritEventFollower, consumeEvents, finishText, parseEventBlock } from "../events.ts";
import {
	bridgeSource,
	disabledReviewPath,
	publicReviewPath,
	rewriteCsp,
	rewriteHtml,
	rewriteLiveModeJs,
	rewriteLiveText,
	rewriteUrls,
} from "../proxy.ts";
import { assertTargetSupported, daemonArgs } from "../service.ts";

const BASE = "/x/americanjeff.crit/review/session/abcdef123456";

it("rewrites Crit root URLs without touching external URLs", () => {
	const rewritten = rewriteUrls(
		"fetch('/api/session'); location.pathname === '/live'; url(/themes); fetch('https://example.com/api')",
		BASE,
	);
	assert.match(rewritten, new RegExp(`fetch\\('${BASE}/api/session'\\)`));
	assert.match(rewritten, new RegExp(`'${BASE}/live'`));
	assert.match(rewritten, new RegExp(`url\\(${BASE}/themes\\)`));
	assert.match(rewritten, /https:\/\/example\.com\/api/);
});

it("adds the base and browser bridge to HTML", () => {
	const html = rewriteHtml(
		"<html><head></head><body><script>location.pathname === '/preview'</script></body></html>",
		BASE,
	);
	assert.match(html, new RegExp(`<base href="${BASE}/">`));
	assert.match(html, /americanjeff\.crit\.frame\.v1/);
	assert.match(html, new RegExp(`${BASE}/preview`));
});

it("recomputes inline script hashes after rewriting", () => {
	const html = rewriteHtml(
		"<html><head></head><body><script>location.pathname === '/live'</script></body></html>",
		BASE,
	);
	const script =
		[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
			.map((match) => match[1])
			.find((source) => source.includes("location.pathname")) ?? "";
	const hash = createHash("sha256").update(script).digest("base64");
	const csp = rewriteCsp(
		"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; frame-ancestors 'self'",
		html,
		"https://pi.example",
	);
	assert.ok(csp.includes(`'sha256-${hash}'`));
	assert.ok(csp.includes("script-src https://pi.example"));
	assert.doesNotMatch(csp, /script-src default-src/);
});

it("parses Crit's nested SSE event and split chunks", async () => {
	const block = `event: finish\ndata: ${JSON.stringify({ type: "finish", content: JSON.stringify({ approved: false, comments: [] }) })}\n\n`;
	const event = parseEventBlock(block.slice(0, -2));
	assert.equal(event?.type, "finish");
	assert.match(event?.content ?? "", /approved/);
	const chunks = [new TextEncoder().encode(block.slice(0, 17)), new TextEncoder().encode(block.slice(17))];
	const seen: string[] = [];
	async function* body() {
		yield* chunks;
	}
	await consumeEvents(body(), async (next) => {
		seen.push(next.type);
		return false;
	});
	assert.deepEqual(seen, ["finish"]);
});

it("parses CRLF and LF events across split UTF-8 chunks", async () => {
	const finish = {
		type: "finish",
		content: JSON.stringify({ approved: false, comments: [], prompt: "café 😀" }),
	};
	const message = { type: "message", content: "ok" };
	const wire = `event: finish\r\ndata: ${JSON.stringify(finish)}\r\n\r\nevent: message\ndata: ${JSON.stringify(message)}\n\n`;
	const bytes = new TextEncoder().encode(wire);
	const seen: { type: string; content?: string }[] = [];
	async function* body() {
		for (const byte of bytes) yield new Uint8Array([byte]);
	}
	await consumeEvents(body(), (event) => {
		seen.push(event);
		return false;
	});
	assert.deepEqual(seen, [finish, message]);
});

it("bounds an unterminated SSE buffer", async () => {
	const chunk = new TextEncoder().encode(`data: ${"x".repeat(1024 * 1024)}`);
	async function* body() {
		yield chunk;
	}
	await assert.rejects(
		consumeEvents(body(), () => false),
		/buffer limit/,
	);
});

it("stops after five consecutive empty event streams", async () => {
	const review: CritReview = {
		session: "session" as SessionId,
		key: "abcdef123456",
		cwd: "/work",
		args: [],
		host: "127.0.0.1",
		port: 12345,
		pid: 1,
		reviewPath: "/work/.crit/reviews/abcdef123456",
		branch: "main",
		createdAt: 1,
		status: "open",
		approved: undefined,
		unresolved: 0,
		finishId: undefined,
		error: undefined,
	};
	let current = review;
	const store = {
		get: async () => current,
		save: async (next: CritReview) => {
			current = next;
			return next;
		},
	};
	const follower = new CritEventFollower({} as never, store as never);
	const originalFetch = globalThis.fetch;
	let requests = 0;
	globalThis.fetch = async () => {
		requests += 1;
		return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } });
	};
	try {
		follower.start(review, {} as never);
		const deadline = Date.now() + 10_000;
		while (current.status !== "stopped" && Date.now() < deadline)
			await new Promise<void>((resolve) => setTimeout(resolve, 25));
		assert.equal(current.status, "stopped");
		assert.equal(requests, 5);
		assert.match(current.error ?? "", /closed without an event/);
	} finally {
		follower.stop(review.session, review.key);
		globalThis.fetch = originalFetch;
	}
});

it("builds a useful finish message and bounds long prompts", () => {
	const review = {
		session: "session" as SessionId,
		key: "abcdef123456",
		cwd: "/work",
		args: [],
		host: "127.0.0.1",
		port: 47800,
		pid: 123,
		reviewPath: "/work/.crit/reviews/abcdef123456",
		branch: "main",
		createdAt: 1,
		status: "finished",
		unresolved: 2,
	} as CritReview;
	const text = finishText(review, false, 2, "Please fix this.\n".repeat(2_000));
	assert.match(text, /2 unresolved comments/);
	assert.match(text, /crit comments --json/);
	assert.match(text, /Prompt truncated/);
	assert.ok(text.length < 25_000);
});

it("makes stable keys and contains review paths", () => {
	assert.equal(critKey("session", "/work", []), critKey("session", "/work", []));
	assert.notEqual(critKey("session", "/work", []), critKey("session", "/other", []));
	assert.notEqual(critKey("session", "/work", []), critKey("session", "/work", ["file"]));
	assert.equal(legacyCritKey("session", []), legacyCritKey("session", []));
	assert.equal(containedPath("/work", "src/app.ts"), "/work/src/app.ts");
	assert.throws(() => containedPath("/work", "../secret"), /escapes/);
	assert.throws(() => containedPath("/work", "/outside"), /escapes/);
});

it("rejects symlink escapes and allows valid in-root paths", async (t) => {
	const base = await mkdtemp(join(tmpdir(), "crit-containment-"));
	try {
		const root = await realpath(base);
		const session = join(root, "session");
		const outside = join(root, "outside");
		const inside = join(session, "inside");
		await mkdir(session);
		await mkdir(outside);
		await mkdir(inside);
		await writeFile(join(session, "inside.txt"), "inside");
		await writeFile(join(outside, "secret.txt"), "secret");
		assert.equal(containedPath(session, "inside.txt"), join(session, "inside.txt"));
		assert.equal(containedPath(session, "new/nested.txt"), join(session, "new/nested.txt"));

		const type = process.platform === "win32" ? "junction" : "dir";
		try {
			await symlink(outside, join(session, "escape"), type);
			await symlink(inside, join(session, "alias"), type);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "EPERM" || code === "EACCES") {
				t.skip("symlinks are not supported");
				return;
			}
			throw error;
		}

		assert.throws(() => containedPath(session, "escape/secret.txt"), /escapes/);
		assert.throws(() => containedPath(session, "escape/not-created.txt"), /escapes/);
		assert.throws(() => daemonArgs({ kind: "files", paths: ["escape/secret.txt"] }, session, root), /escapes/);
		assert.throws(() => daemonArgs({ kind: "preview", path: "escape/secret.txt" }, session, root), /escapes/);
		assert.equal(containedPath(session, "alias/file.txt"), join(inside, "file.txt"));
		assert.equal(containedPath(session, "alias/new.txt"), join(inside, "new.txt"));
	} finally {
		await rm(base, { recursive: true, force: true });
	}
});

it("translates review targets to Crit daemon arguments", () => {
	assert.deepEqual(daemonArgs({ kind: "diff" }, "/work", "/home"), []);
	assert.deepEqual(daemonArgs({ kind: "files", paths: ["src/app.ts"] }, "/work", "/home"), ["/work/src/app.ts"]);
	assert.deepEqual(daemonArgs({ kind: "live", url: "http://localhost:3000" }, "/work", "/home"), [
		"--live-origin",
		"http://localhost:3000/",
	]);
	assert.deepEqual(daemonArgs({ kind: "range", range: "main..feature", scope: "full-stack" }, "/work", "/home"), [
		"--range",
		"main..feature",
		"--scope",
		"full-stack",
	]);
});

it("disables live and preview targets and their proxy routes", () => {
	assert.throws(() => assertTargetSupported({ kind: "live", url: "http://localhost:3000" }), /temporarily disabled/);
	assert.throws(() => assertTargetSupported({ kind: "preview", path: "preview.html" }), /temporarily disabled/);
	assert.doesNotThrow(() => assertTargetSupported({ kind: "diff" }));
	for (const path of [
		"/live",
		"/live/",
		"/preview",
		"/preview/",
		"/live-proxy",
		"/live-proxy/",
		"/preview-content",
		"/preview-content/",
	])
		assert.equal(disabledReviewPath(path), true, path);
	for (const path of ["/", "/api/session", "/files/README.md"]) assert.equal(disabledReviewPath(path), false, path);
	assert.equal(isLiveOrPreviewReview({ args: ["--live-origin", "http://localhost:3000"] }), true);
	assert.equal(isLiveOrPreviewReview({ args: ["--preview-file", "preview.html"] }), true);
	assert.equal(isLiveOrPreviewReview({ args: [] }), false);
});

it("allows only the public Crit shell and static assets", () => {
	for (const path of [
		"/",
		"/index.html",
		"/app.js",
		"/style.css",
		"/pierre/palettes.js",
		"/pierre/chunk-ABC123.js",
		"/fonts/excalidraw/Virgil/Virgil-Regular.woff2",
		"/images/integrations/pi-dark.svg",
	])
		assert.equal(publicReviewPath(path), true, path);
	for (const path of [
		"/api",
		"/api/session",
		"/files",
		"/files/README.md",
		"/unknown",
		"/remote-image",
		"/pierre/unknown",
		"/fonts/unknown",
		"/images/unknown",
	])
		assert.equal(publicReviewPath(path), false, path);
});

it("rewrites live app and Crit loopback URLs", () => {
	const live = rewriteLiveText(
		'<script src="/app.js"></script><script src="http://127.0.0.1:39953/agent.js"></script>',
		"/review/live-proxy",
		39953,
		"/review",
	);
	assert.ok(live.includes('src="/review/live-proxy/app.js"'));
	assert.ok(live.includes('src="/review/agent.js"'));
	const mode = rewriteLiveModeJs(
		"return 'http://' + host + ':' + port + (pathname || '/');state.proxyOrigin = 'http://' + proxyHost + ':' + (s.proxy_port || 0);state.agentTargetOrigin = state.proxyOrigin;if (ev.origin !== expectedApiOrigin) return;window.parent.postMessage(msg, expectedApiOrigin);",
		"/review",
	);
	assert.ok(mode.includes("return '/review/live-proxy' + (pathname || '/');"));
	assert.ok(mode.includes("state.proxyOrigin = location.origin"));
	assert.ok(mode.includes("state.agentTargetOrigin = location.origin"));
	assert.ok(mode.includes("if (ev.origin !== expectedApiOrigin) return;"));
	assert.ok(mode.includes("window.parent.postMessage(msg, expectedApiOrigin)"));
	assert.doesNotMatch(mode, /\*|'null'/);
});

it("accepts an existing plan in Crit's state directory", async () => {
	const home = await mkdtemp(join(tmpdir(), "crit-plugin-test-"));
	try {
		const plan = join(home, ".crit", "plans", "demo", "current.md");
		await mkdir(join(home, ".crit", "plans", "demo"), { recursive: true });
		await writeFile(plan, "# Plan");
		assert.deepEqual(daemonArgs({ kind: "plan", path: plan }, "/work", home), [
			"--plan-dir",
			join(home, ".crit", "plans", "demo"),
			"--name",
			"demo",
			plan,
		]);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

it("does not let the plan fallback hide a session symlink escape", async (t) => {
	const base = await mkdtemp(join(tmpdir(), "crit-plan-containment-"));
	try {
		const root = await realpath(base);
		const session = join(root, "session");
		const home = join(root, "home");
		const outside = join(root, "outside");
		const planDir = join(home, ".crit", "plans", "escape");
		await mkdir(session);
		await mkdir(outside);
		await mkdir(planDir, { recursive: true });
		await writeFile(join(planDir, "current.md"), "# Plan");
		try {
			await symlink(outside, join(session, "escape"), process.platform === "win32" ? "junction" : "dir");
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "EPERM" || code === "EACCES") {
				t.skip("symlinks are not supported");
				return;
			}
			throw error;
		}
		assert.throws(() => daemonArgs({ kind: "plan", path: "escape/current.md" }, session, home), /escapes/);
	} finally {
		await rm(base, { recursive: true, force: true });
	}
});

it("emits a browser bridge with the review prefix and no Pi credential access", () => {
	const source = bridgeSource(BASE);
	assert.ok(source.includes(BASE));
	assert.match(source, /window\.fetch/);
	assert.match(source, /EventSource/);
	assert.doesNotMatch(source, /pi\.sign-in|page-sign-in|Bearer |pi\.token\./);
});
