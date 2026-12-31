import assert from "node:assert/strict";
import { it } from "node:test";
import { type Ctx, constant, type SessionId } from "@earendil-works/pi-roam/v1";
import type { HttpRequest, HttpResponse, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import type { CritReview } from "../contract.ts";
import { AnswerHeaders } from "../node_modules/@earendil-works/chord/dist/node/http/headers.js";
import { answerOf, webResponse } from "../node_modules/@earendil-works/chord/dist/node/http/response.js";
import { proxy, reviewRouteTable } from "../proxy.ts";
import { CritTickets } from "../tickets.ts";

const SESSION = "session" as SessionId;
const KEY = "abcdef123456";
const BASE = `/x/americanjeff.crit/review/${SESSION}/${KEY}`;
const REVIEW_BASE = "/x/americanjeff.crit/review/:session/:key";
const review = { session: SESSION, key: KEY, port: 47800 } as CritReview;
const anonymous = { principal: undefined } as Ctx;

function person(ticks: string[]): Ctx {
	return {
		principal: { kind: "person", person: "person" },
		get: async () => ({
			answer: constant({ agentThing: "agent", ticks }),
			release: () => {},
		}),
	} as unknown as Ctx;
}

function request(path: string, method = "GET"): HttpRequest {
	return {
		method,
		path: `${BASE}${path}`,
		params: { session: SESSION, key: KEY },
		headers: new Headers(),
		query: new URLSearchParams(),
		origin: "http://127.0.0.1:8788",
		body: async function* () {},
	} as unknown as HttpRequest;
}

function runtime(): { readonly value: ServerRuntime } {
	const root = { get: async () => ({ get: async () => review }) };
	return {
		value: {
			host: {
				root: async (work: (root: unknown) => unknown) => work(root),
			},
		},
	} as unknown as { readonly value: ServerRuntime };
}

function responseStatus(response: HttpResponse): number | undefined {
	return "status" in response ? response.status : undefined;
}

function wireResponse(response: HttpResponse, method = "HEAD"): Response {
	const answer = answerOf(response, { method, header: () => null }, new AnswerHeaders(), anonymous, (error) => {
		throw error;
	});
	return webResponse(answer);
}

async function withUpstream(
	response: Response,
	run: (urls: string[], methods: string[]) => Promise<void>,
): Promise<void> {
	const original = globalThis.fetch;
	const urls: string[] = [];
	const methods: string[] = [];
	globalThis.fetch = async (input, init) => {
		urls.push(String(input));
		methods.push(init?.method ?? "GET");
		return response;
	};
	try {
		await run(urls, methods);
	} finally {
		globalThis.fetch = original;
	}
}

it("marks only the public shell, static assets, and disabled responses as public routes", () => {
	const routes = reviewRouteTable(async () => ({ kind: "error", status: 200 }));
	for (const method of ["GET", "HEAD"]) {
		for (const suffix of ["", "/", "/index.html", "/app.js", "/pierre/*"])
			assert.equal(routes[`${method} ${REVIEW_BASE}${suffix}`]?.public, true, suffix);
		for (const suffix of [
			"/live",
			"/live/",
			"/live-proxy",
			"/live-proxy/",
			"/live-proxy/*",
			"/preview",
			"/preview/",
			"/preview-content",
			"/preview-content/",
			"/preview-content/*",
		])
			assert.equal(routes[`${method} ${REVIEW_BASE}${suffix}`]?.public, true, suffix);
		for (const suffix of ["/unknown", "/api/session", "/files"])
			assert.equal(routes[`${method} ${REVIEW_BASE}${suffix}`], undefined, suffix);
		assert.equal(routes[`${method} ${REVIEW_BASE}/*`]?.public, undefined);
	}
	assert.equal(routes[`GET ${REVIEW_BASE}/app.js`]?.crossSite, true);
	assert.equal(routes[`GET ${REVIEW_BASE}/pierre/*`]?.crossSite, true);
	assert.equal(routes[`GET ${REVIEW_BASE}/*`]?.crossSite, undefined);
	assert.equal(routes[`POST ${REVIEW_BASE}`]?.public, undefined);
	assert.equal(routes[`POST ${REVIEW_BASE}/*`]?.public, undefined);
	assert.equal(routes[`POST ${REVIEW_BASE}/*`]?.crossSite, undefined);
});

it("rejects anonymous unknown, API, and exact files routes", async () => {
	for (const method of ["GET", "HEAD"])
		for (const path of [
			"/unknown",
			"/api",
			"/api/session",
			"/files",
			"/files/",
			"/pierre/unknown",
			"/fonts/unknown",
			"/images/unknown",
		]) {
			const response = await proxy({} as never, request(path, method), anonymous, new CritTickets());
			assert.equal(response.kind, "error", `${method} ${path}`);
			assert.equal(responseStatus(response), 401, `${method} ${path}`);
		}
});

it("does not let public static assets authorize mutations", async () => {
	const response = await proxy({} as never, request("/app.js", "POST"), anonymous, new CritTickets());
	assert.equal(response.kind, "error");
	assert.equal(responseStatus(response), 401);
});

it("serves the Crit shell and static assets without a principal", async () => {
	for (const path of ["/", "/index.html", "/app.js", "/pierre/palettes.js"]) {
		const html = path === "/" || path === "/index.html";
		await withUpstream(
			new Response(html ? "<html><head></head><body></body></html>" : "window.crit = {};", {
				headers: { "content-type": html ? "text/html" : "text/javascript" },
			}),
			async (urls) => {
				const response = await proxy(runtime(), request(path), anonymous, new CritTickets());
				assert.equal(response.kind, "html", path);
				assert.equal(responseStatus(response), 200, path);
				if (response.kind === "html") assert.equal(response.headers?.["access-control-allow-origin"], "*", path);
				assert.equal(urls.length, 1, path);
				assert.ok(urls[0]!.endsWith(path), path);
			},
		);
	}
});

it("allows authenticated unknown and review-data routes to reach Crit", async () => {
	for (const path of ["/unknown", "/api/session", "/files"]) {
		await withUpstream(new Response("ok", { headers: { "content-type": "text/plain" } }), async (urls) => {
			const response = await proxy(runtime(), request(path), person(["read"]), new CritTickets());
			assert.equal(responseStatus(response), 200, path);
			assert.equal(urls.length, 1, path);
			assert.ok(urls[0]!.endsWith(path), path);
		});
	}
});

it("uses a GET upstream for HEAD file requests and returns only file metadata", async () => {
	let cancelled = false;
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new TextEncoder().encode("# README\n"));
			controller.close();
		},
		cancel() {
			cancelled = true;
		},
	});
	await withUpstream(
		new Response(body, {
			status: 200,
			headers: {
				"content-type": "text/markdown; charset=utf-8",
				"content-length": "9",
				etag: '"readme-v1"',
				"last-modified": "Thu, 31 Dec 2026 20:00:00 GMT",
			},
		}),
		async (urls, methods) => {
			const response = await proxy(
				runtime(),
				request("/files/README.md", "HEAD"),
				person(["read"]),
				new CritTickets(),
			);
			assert.equal(methods[0], "GET");
			assert.equal(urls[0]?.endsWith("/files/README.md"), true);
			assert.equal(response.kind, "bytes");
			if (response.kind !== "bytes") return;
			assert.equal(response.size, 9);
			assert.equal(response.mime, "text/markdown; charset=utf-8");
			assert.equal(response.headers?.etag, '"readme-v1"');
			assert.equal(response.headers?.["last-modified"], "Thu, 31 Dec 2026 20:00:00 GMT");
			const wire = wireResponse(response);
			assert.equal(wire.status, 200);
			assert.equal(wire.headers.get("content-length"), "9");
			assert.equal(wire.headers.get("content-type"), "text/markdown; charset=utf-8");
			assert.equal(await wire.text(), "");
			assert.equal((await response.read(0, 9, anonymous)).byteLength, 0);
		},
	);
	assert.equal(cancelled, true);
});

it("preserves HEAD file error status and headers without a body", async () => {
	await withUpstream(
		new Response("missing", {
			status: 404,
			headers: { "content-type": "text/plain", "content-length": "7", "x-crit-error": "missing" },
		}),
		async (_urls, methods) => {
			const response = await proxy(
				runtime(),
				request("/files/missing.md", "HEAD"),
				person(["read"]),
				new CritTickets(),
			);
			assert.equal(methods[0], "GET");
			const wire = wireResponse(response);
			assert.equal(wire.status, 404);
			assert.equal(wire.headers.get("content-type"), "text/plain");
			assert.equal(wire.headers.get("x-crit-error"), "missing");
			assert.equal(await wire.text(), "");
		},
	);
});

it("keeps HEAD API requests and GET file streaming unchanged", async () => {
	await withUpstream(new Response("api", { headers: { "content-type": "text/plain" } }), async (_urls, methods) => {
		const response = await proxy(runtime(), request("/api/session", "HEAD"), person(["read"]), new CritTickets());
		assert.equal(methods[0], "HEAD");
		assert.equal(responseStatus(response), 200);
	});
	await withUpstream(new Response("file", { headers: { "content-type": "image/png" } }), async (_urls, methods) => {
		const response = await proxy(runtime(), request("/files/image.png"), person(["read"]), new CritTickets());
		assert.equal(methods[0], "GET");
		assert.equal(response.kind, "bytes");
		if (response.kind !== "bytes") return;
		assert.equal(new TextDecoder().decode(await response.read(0, 4, anonymous)), "file");
	});
});

it("requires session Read for authenticated unknown and review-data routes", async () => {
	for (const path of ["/unknown", "/api/session", "/files"])
		await assert.rejects(() => proxy({} as never, request(path), person([]), new CritTickets()), /Read access/);
});

it("requires Send for mutations even when the caller has Read", async () => {
	await assert.rejects(
		() => proxy({} as never, request("/api/session", "POST"), person(["read"]), new CritTickets()),
		/Send access/,
	);
	await withUpstream(new Response(null, { status: 204 }), async (urls) => {
		const response = await proxy(
			runtime(),
			request("/api/session", "POST"),
			person(["read", "send"]),
			new CritTickets(),
		);
		assert.equal(responseStatus(response), 204);
		assert.equal(urls.length, 1);
	});
});

it("preserves the intentional live and preview 410 responses", async () => {
	for (const path of [
		"/live",
		"/preview",
		"/live-proxy",
		"/live-proxy/api/data",
		"/preview-content",
		"/preview-content/page.html",
	]) {
		const response = await proxy({} as never, request(path), anonymous, new CritTickets());
		assert.equal(response.kind, "error", path);
		assert.equal(responseStatus(response), 410, path);
	}
});
