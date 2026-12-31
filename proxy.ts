import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { type Ctx, contribute, type FacetHost, type PiRoamPrincipal, type SessionId } from "@earendil-works/pi-roam/v1";
import {
	Authenticators,
	Http,
	type HttpRequest,
	type HttpResponse,
	ServerRuntime,
} from "@earendil-works/pi-roam/v1/server";
import { bridgeSource } from "./bridge.ts";
import { CritStore } from "./contract.server.ts";
import { type CritReview, critReviewPath, LIVE_PREVIEW_DISABLED } from "./contract.ts";
import { critPlugin } from "./plugin.ts";
import { requireRead, requireWrite } from "./service.ts";
import { CritTickets } from "./tickets.ts";

export { bridgeSource } from "./bridge.ts";

const REVIEW_ROUTE = critPlugin.route("review");
const REVIEW_BASE = `${REVIEW_ROUTE}/:session/:key`;
const METHODS = ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH"] as const;
const MAX_BODY = 64 * 1024 * 1024;
const MAX_TEXT = 32 * 1024 * 1024;

type ReviewRouteHandler = (request: HttpRequest, ctx: Ctx) => Promise<HttpResponse>;
type ReviewRoutes = Record<string, { handler: ReviewRouteHandler; public?: true; crossSite?: true }>;

const PUBLIC_REVIEW_PATHS = new Set([
	"/",
	"/index.html",
	"/agent-marker.css",
	"/app.js",
	"/apple-touch-icon.png",
	"/comment-html.js",
	"/crit-code-highlight.js",
	"/crit-comment-card-helpers.js",
	"/crit-comment-card.js",
	"/crit-comment-form.js",
	"/crit-comment-templates.js",
	"/crit-diagram-overlay.js",
	"/crit-diff-renderer.js",
	"/crit-draft.js",
	"/crit-glob-match.js",
	"/crit-icons.js",
	"/crit-line-blocks.js",
	"/crit-palette.css",
	"/crit-pierre-adapter.js",
	"/crit-pierre-dom.js",
	"/crit-pierre-runtime.js",
	"/crit-pierre-view.js",
	"/crit-remote-images.js",
	"/crit-renderer-excalidraw.js",
	"/crit-renderer.js",
	"/crit-renderer-mermaid.js",
	"/crit-renderers.js",
	"/crit-selection-toolbar.js",
	"/crit-settings-overlay.js",
	"/crit-settings-panes.js",
	"/crit-shared.js",
	"/crit-share.js",
	"/crit-shortcuts.js",
	"/crit-sse.js",
	"/crit-tab-ready.js",
	"/crit-theme-boost.js",
	"/crit-theme-palette.js",
	"/custom.css",
	"/diff-match-patch.min.js",
	"/document-html.js",
	"/dompurify.min.js",
	"/favicon-96x96.png",
	"/favicon.ico",
	"/favicon.svg",
	"/freehand.min.js",
	"/markdown-it.min.js",
	"/mermaid.min.js",
	"/rough.min.js",
	"/site.webmanifest",
	"/style.css",
	"/theme.css",
	"/web-app-manifest-192x192.png",
	"/web-app-manifest-512x512.png",
]);
const PUBLIC_REVIEW_PREFIXES = ["/pierre/", "/fonts/excalidraw/", "/images/integrations/"] as const;
const PUBLIC_REVIEW_ASSET_PATTERNS = [
	/^\/pierre\/(?:palettes|pierre-diffs|pierre-worker)\.js$/,
	/^\/pierre\/languages\.json$/,
	/^\/pierre\/chunk-[A-Za-z0-9]+\.js$/,
	/^\/fonts\/excalidraw\/.+\.woff2$/,
	/^\/images\/integrations\/.+\.svg$/,
];
const DISABLED_PUBLIC_PATHS = [
	"/live",
	"/live/",
	"/live-proxy",
	"/live-proxy/",
	"/preview",
	"/preview/",
	"/preview-content",
	"/preview-content/",
] as const;
const DISABLED_PUBLIC_PREFIXES = ["/live-proxy/", "/preview-content/"] as const;

/**
 * Anonymous GET/HEAD routes are limited to the shell, static assets, and disabled-mode responses.
 * Only static assets allow cross-site/opaque-origin requests; data routes require authentication.
 */
export function reviewRouteTable(handler: ReviewRouteHandler): ReviewRoutes {
	const routes: ReviewRoutes = {};
	for (const method of METHODS) {
		const options = { handler };
		if (method !== "GET" && method !== "HEAD") routes[`${method} ${REVIEW_BASE}`] = options;
		routes[`${method} ${REVIEW_BASE}/*`] = options;
		if (method !== "GET" && method !== "HEAD") continue;
		for (const path of ["", ...PUBLIC_REVIEW_PATHS]) {
			const key = `${method} ${REVIEW_BASE}${path}`;
			if (path === "" || path === "/" || path === "/index.html") routes[key] = { handler, public: true };
			else routes[key] = { handler, public: true, crossSite: true };
		}
		for (const prefix of PUBLIC_REVIEW_PREFIXES)
			routes[`${method} ${REVIEW_BASE}${prefix}*`] = { handler, public: true, crossSite: true };
		for (const prefix of DISABLED_PUBLIC_PREFIXES)
			routes[`${method} ${REVIEW_BASE}${prefix}*`] = { handler, public: true };
		for (const path of DISABLED_PUBLIC_PATHS) routes[`${method} ${REVIEW_BASE}${path}`] = { handler, public: true };
	}
	return routes;
}

export function serveProxy(host: FacetHost<PiRoamPrincipal>, tickets = new CritTickets()): void {
	contribute(host, critPlugin.id("proxy"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.contribute(Authenticators, (request) => tickets.principal(request));
		const routes = reviewRouteTable((request, ctx) => proxy(runtime, request, ctx, tickets));
		self.contribute(Http, { routes });
	});
}

export async function proxy(
	runtime: { readonly value: ServerRuntime },
	request: HttpRequest,
	ctx: Ctx,
	tickets: CritTickets,
): Promise<HttpResponse> {
	const session = request.params.session as SessionId | undefined;
	const key = request.params.key;
	if (session === undefined || key === undefined || !/^[0-9a-f]{12}$/.test(key)) return { kind: "error", status: 404 };
	const base = critReviewPath(session, key).replace(/\/$/, "");
	const upstreamPath = request.path.startsWith(base) ? request.path.slice(base.length) || "/" : "/";
	if (disabledReviewPath(upstreamPath)) return { kind: "error", status: 410, message: LIVE_PREVIEW_DISABLED };
	const read = request.method === "GET" || request.method === "HEAD";
	if (!read || !publicReviewPath(upstreamPath)) {
		if (ctx.principal === undefined) return { kind: "error", status: 401 };
		if (read) await requireRead(session, ctx);
		else await requireWrite(session, ctx);
	}
	const review = await runtime.value.host.root(
		async (root) => (await root.get(CritStore, {})).get({ session, key }, root),
		ctx,
	);
	if (review === null) return { kind: "error", status: 404 };
	return forward(review, request, ctx, tickets);
}

async function forward(
	review: CritReview,
	request: HttpRequest,
	ctx: Ctx,
	tickets: CritTickets,
): Promise<HttpResponse> {
	const base = critReviewPath(review.session, review.key).replace(/\/$/, "");
	const upstreamPath = request.path.startsWith(base) ? request.path.slice(base.length) || "/" : "/";
	const headFile = request.method === "HEAD" && isFilePath(upstreamPath);
	const liveProxy = upstreamPath.startsWith("/live-proxy/");
	const targetPath = liveProxy ? upstreamPath.slice("/live-proxy".length) || "/" : upstreamPath;
	const query = request.query.toString();
	const url = `http://127.0.0.1:${liveProxy ? review.port + 1 : review.port}${targetPath}${query ? `?${query}` : ""}`;
	const headers = new Headers();
	for (const name of ["accept", "content-type", "range", "if-modified-since", "if-none-match"]) {
		const value = request.headers.get(name);
		if (value !== null) headers.set(name, value);
	}
	const cookie = critCookies(request.headers.get("cookie"));
	if (cookie !== null) headers.set("cookie", cookie);
	const init = {
		method: headFile ? "GET" : request.method,
		headers,
		redirect: "manual",
		...(ctx.abortSignal === undefined ? {} : { signal: ctx.abortSignal }),
	} as RequestInit & { duplex: "half" };
	if (!["GET", "HEAD"].includes(request.method)) {
		init.body = Readable.from(request.body(MAX_BODY)) as unknown as BodyInit;
		init.duplex = "half";
	}
	let response: Response;
	try {
		response = await fetch(url, init);
	} catch (error) {
		if (ctx.abortSignal?.aborted === true) return { kind: "error", status: 503 };
		return { kind: "error", status: 502, message: error instanceof Error ? error.message : String(error) };
	}
	const shell = upstreamPath === "/" || upstreamPath === "/index.html";
	const answered = await proxyResponse(
		response,
		url,
		base,
		ctx,
		liveProxy,
		review.port,
		request.origin,
		shell,
		publicReviewPath(upstreamPath),
		headFile,
	);
	const headAnswer = headFile ? emptyBody(answered) : answered;
	const principal = ctx.principal;
	if (principal?.kind === "person" && !tickets.has(request, review)) {
		const cookie = tickets.issue(review, principal as PiRoamPrincipal, request.origin.startsWith("https:"));
		if (cookie !== undefined) {
			const existing = headAnswer.headers?.["set-cookie"];
			const cookies = Array.isArray(existing) ? existing : existing === undefined ? [] : [existing];
			return { ...headAnswer, headers: { ...headAnswer.headers, "set-cookie": [...cookies, cookie] } };
		}
	}
	return headAnswer;
}

async function proxyResponse(
	response: Response,
	upstream: string,
	base: string,
	ctx: Ctx,
	liveProxy: boolean,
	apiPort: number,
	origin: string,
	shell: boolean,
	publicAsset: boolean,
	headFile = false,
): Promise<HttpResponse> {
	const headers = responseHeaders(response, liveProxy ? `${base}/live-proxy` : base, publicAsset);
	if (headFile) {
		await response.body?.cancel().catch(() => {});
		if (response.status === 200) {
			const type = response.headers.get("content-type") ?? "application/octet-stream";
			return emptyBytes(type, headers, fileSize(response));
		}
		response = new Response(null, {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		});
	}
	const location = response.headers.get("location");
	if (location !== null && [301, 302, 303, 307, 308].includes(response.status)) {
		const to = rewriteLocation(location, upstream, base);
		if ([302, 303, 307].includes(response.status))
			return { kind: "redirect", to, status: response.status as 302 | 303 | 307, headers };
		return { kind: "html", body: "", status: response.status, headers: { ...headers, location: to } };
	}
	const type = response.headers.get("content-type") ?? "application/octet-stream";
	if (response.status === 200 && (type.includes("text/event-stream") || !isText(type))) {
		if (response.body === null) return { kind: "html", body: "", status: 200, headers };
		return streamResponse(response, type, headers);
	}
	if (!isText(type)) return { kind: "error", status: response.status, message: `Crit returned ${response.status}` };
	const body = response.body === null ? "" : await readText(response.body, ctx);
	if (type.includes("text/html")) {
		// Only the shell contains the inline bridge and needs a CSP rewrite.
		const rewritten = liveProxy
			? rewriteLiveText(body, `${base}/live-proxy`, apiPort, base)
			: shell
				? rewriteHtml(body, base)
				: body;
		return {
			kind: "html",
			body: rewritten,
			status: response.status,
			headers:
				!liveProxy && shell
					? {
							...headers,
							"content-security-policy": rewriteCsp(headers["content-security-policy"], rewritten, origin),
						}
					: headers,
		};
	}
	return {
		kind: "html",
		body:
			type.includes("javascript") || type.includes("css")
				? liveProxy
					? rewriteLiveText(body, `${base}/live-proxy`, apiPort, base)
					: publicAsset
						? rewriteLiveModeJs(rewriteUrls(body, base), base)
						: body
				: body,
		status: response.status,
		headers,
	};
}

function isFilePath(path: string): boolean {
	return path === "/files" || path.startsWith("/files/");
}

function fileSize(response: Response): number | undefined {
	if (response.headers.has("content-encoding")) return undefined;
	const value = response.headers.get("content-length");
	if (value === null || !/^\d+$/.test(value)) return undefined;
	const size = Number(value);
	return Number.isSafeInteger(size) ? size : undefined;
}

function emptyBytes(
	type: string,
	headers: Record<string, string | readonly string[]>,
	size: number | undefined,
): HttpResponse {
	return {
		kind: "bytes",
		mime: type,
		...(size === undefined ? {} : { size }),
		inline: true,
		headers,
		read: async () => new Uint8Array(0),
	};
}

function emptyBody(response: HttpResponse): HttpResponse {
	if (response.kind === "html") return { ...response, body: "" };
	if (response.kind === "bytes") return { ...response, read: async () => new Uint8Array(0) };
	if (response.kind === "error") return { ...response, message: "" };
	return response;
}

function streamResponse(
	response: Response,
	type: string,
	headers: Record<string, string | readonly string[]>,
): HttpResponse {
	const body = response.body as unknown as AsyncIterable<Uint8Array>;
	const iterator = body[Symbol.asyncIterator]();
	let buffered = new Uint8Array(0);
	let done = false;
	return {
		kind: "bytes",
		mime: type,
		inline: true,
		headers,
		read: async (_offset, length) => {
			if (buffered.byteLength > 0) {
				const chunk = buffered.slice(0, length);
				buffered = buffered.slice(chunk.byteLength);
				return chunk;
			}
			while (!done) {
				const next = await iterator.next();
				if (next.done === true) {
					done = true;
					return new Uint8Array(0);
				}
				if (next.value.byteLength === 0) continue;
				if (next.value.byteLength <= length) return next.value;
				buffered = next.value.slice(length);
				return next.value.slice(0, length);
			}
			return new Uint8Array(0);
		},
	};
}

async function readText(body: ReadableStream<Uint8Array>, ctx: Ctx): Promise<string> {
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
		size += chunk.byteLength;
		if (size > MAX_TEXT) throw new Error("Crit text response is too large");
		chunks.push(chunk);
	}
	ctx.abortSignal?.throwIfAborted();
	const joined = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		joined.set(chunk, at);
		at += chunk.byteLength;
	}
	return new TextDecoder().decode(joined);
}

function responseHeaders(
	response: Response,
	base: string,
	publicAsset: boolean,
): Record<string, string | readonly string[]> {
	const headers: Record<string, string | readonly string[]> = {};
	const skip = new Set(["content-length", "content-encoding", "transfer-encoding", "connection", "keep-alive"]);
	response.headers.forEach((value, name) => {
		if (!skip.has(name) && name !== "set-cookie") headers[name] = value;
	});
	headers["x-frame-options"] = "SAMEORIGIN";
	if (publicAsset) headers["access-control-allow-origin"] = "*";
	const cookies =
		typeof response.headers.getSetCookie === "function"
			? response.headers.getSetCookie()
			: [response.headers.get("set-cookie")].filter((value): value is string => value !== null);
	if (cookies.length > 0) headers["set-cookie"] = cookies.map((cookie) => rewriteCookie(cookie, base));
	return headers;
}

function rewriteCookie(cookie: string, base: string): string {
	return cookie.replace(/;\s*path=\/[^;]*/i, (match) => {
		const path = /path=([^;]*)/i.exec(match)?.[1] ?? "/";
		return `; Path=${base}${path === "/" ? "/" : path}`;
	});
}

function rewriteLocation(location: string, upstream: string, base: string): string {
	if (location.startsWith("/")) return `${base}${location}`;
	try {
		const url = new URL(location, upstream);
		if (url.origin === new URL(upstream).origin) return `${base}${url.pathname}${url.search}${url.hash}`;
	} catch {}
	return location;
}

function critCookies(header: string | null): string | null {
	if (header === null) return null;
	const kept = header
		.split(";")
		.map((part) => part.trim())
		.filter((part) => part.startsWith("crit-settings=") || part.startsWith("crit-templates="));
	return kept.length === 0 ? null : kept.join("; ");
}

export function disabledReviewPath(path: string): boolean {
	return (
		path === "/live" ||
		path === "/live/" ||
		path === "/preview" ||
		path === "/preview/" ||
		path === "/live-proxy" ||
		path.startsWith("/live-proxy/") ||
		path === "/preview-content" ||
		path.startsWith("/preview-content/")
	);
}

export function publicReviewPath(path: string): boolean {
	return PUBLIC_REVIEW_PATHS.has(path) || PUBLIC_REVIEW_ASSET_PATTERNS.some((pattern) => pattern.test(path));
}

function isText(type: string): boolean {
	return /text\/|json|javascript|xml|svg|html|css/i.test(type);
}

const ROOT =
	"(?:api|files|preview-content|preview|live|themes|custom\\.css|remote-image|agent-marker\\.css|favicon|apple-touch-icon\\.png|site\\.webmanifest|pierre|crit-|style|theme|diff-match-patch|dompurify|freehand|excalidraw|markdown-it|comment-html|document-html|live-|agent-)";

export function rewriteUrls(text: string, base: string): string {
	const quoted = new RegExp(`(["'\`])(\\/${ROOT})(?=[\\/"'\`?\\s;#)\\]]|$)`, "g");
	const css = new RegExp(`(url\\(\\s*["']?)(\\/${ROOT})(?=[\\/"'\`?\\s;#)\\]]|$)`, "g");
	return text
		.replace(quoted, (_match, quote: string, path: string) => `${quote}${base}${path}`)
		.replace(css, (_match, start: string, path: string) => `${start}${base}${path}`);
}

export function rewriteHtml(html: string, base: string): string {
	let rewritten = rewriteUrls(html, base);
	const source = bridgeSource(base).replace(/<\/script/gi, "<\\/script");
	const injection = `<base href="${base}/"><script>${source}</script>`;
	if (/<head(?:\s[^>]*)?>/i.test(rewritten))
		rewritten = rewritten.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}${injection}`);
	else rewritten = `${injection}${rewritten}`;
	return rewritten;
}

/** Recompute Crit shell inline-script hashes after HTML rewriting. */
export function rewriteCsp(csp: string | readonly string[] | undefined, html: string, origin?: string): string {
	let current = typeof csp === "string" ? csp : (csp?.join("; ") ?? "");
	if (origin !== undefined) current = current.replaceAll("'self'", origin);
	const hashes: string[] = [];
	for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
		if (/\bsrc\s*=/i.test(match[1] ?? "")) continue;
		const digest = createHash("sha256")
			.update(match[2] ?? "")
			.digest("base64");
		hashes.push(`'sha256-${digest}'`);
	}
	const existing = /script-src\s+([^;]+)/i.exec(current);
	const sources = (
		existing?.[1] ?? (origin === undefined ? "'self' 'wasm-unsafe-eval'" : `${origin} 'wasm-unsafe-eval'`)
	)
		.replace(/'sha256-[^']+'/g, "")
		.split(/\s+/)
		.filter(Boolean);
	const directive = `script-src ${[...sources, ...hashes].join(" ")}`;
	if (existing !== null) return current.replace(existing[0], directive);
	return `${current ? `${current}; ` : ""}${directive}`;
}

export function rewriteLiveText(text: string, base: string, apiPort?: number, apiBase?: string): string {
	let rewritten = text.replace(
		/(["'`])(\/(?!\/))/g,
		(_match, quote: string, path: string) => `${quote}${base}${path}`,
	);
	if (apiPort !== undefined && apiBase !== undefined) {
		rewritten = rewritten.replaceAll(new RegExp(`http://(?:127\\.0\\.0\\.1|localhost):${apiPort}`, "g"), apiBase);
	}
	return rewritten;
}

export function rewriteLiveModeJs(text: string, base: string): string {
	return text
		.replace(
			"return 'http://' + host + ':' + port + (pathname || '/');",
			`return '${base}/live-proxy' + (pathname || '/');`,
		)
		.replace(
			"state.proxyOrigin = 'http://' + proxyHost + ':' + (s.proxy_port || 0);",
			"state.proxyOrigin = location.origin;",
		)
		.replace("state.agentTargetOrigin = state.proxyOrigin;", "state.agentTargetOrigin = location.origin;");
}
