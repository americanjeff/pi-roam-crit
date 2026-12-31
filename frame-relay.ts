import type { SessionId } from "@earendil-works/pi-roam/v1";
import { type RefObject, useEffect } from "react";
import { CRIT_FRAME_CHANNEL, CRIT_TICKET_HEADER, critReviewPath } from "./contract.ts";

const MAX_BODY = 64 * 1024 * 1024;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"]);
const ALLOWED_REQUEST_HEADERS = new Set([
	"accept",
	"accept-language",
	"cache-control",
	"content-type",
	"if-modified-since",
	"if-none-match",
	"pragma",
	"range",
	"x-idempotency-key",
]);
const ALLOWED_RESPONSE_HEADERS = new Set([
	"accept-ranges",
	"cache-control",
	"content-disposition",
	"content-range",
	"content-type",
	"etag",
	"last-modified",
	"vary",
]);

/** Allow only this review's same-origin Crit API and GET/HEAD file URLs. */
export function relayUrl(
	value: string,
	session: SessionId,
	key: string,
	origin: string,
	method = "GET",
): URL | undefined {
	try {
		const base = new URL(critReviewPath(session, key), origin);
		const url = new URL(value, origin);
		const apiRoot = `${base.pathname}api`;
		const filesRoot = `${base.pathname}files`;
		if (url.origin !== base.origin || (url.protocol !== "http:" && url.protocol !== "https:")) return undefined;
		if (url.username !== "" || url.password !== "") return undefined;
		const api = url.pathname === apiRoot || url.pathname.startsWith(`${apiRoot}/`);
		const file = url.pathname === filesRoot || url.pathname.startsWith(`${filesRoot}/`);
		if (!api && !(file && (method === "GET" || method === "HEAD"))) return undefined;
		if (api && /\/api\/(?:auth|share|device)(?:\/|-|$)/.test(url.pathname)) return undefined;
		if (!safeRequestPath(url.pathname)) return undefined;
		return url;
	} catch {
		return undefined;
	}
}

/** Relay Crit API and GET/HEAD file requests with the parent's ticket, hidden from the frame. */
export function useReviewRelay(
	frame: RefObject<HTMLIFrameElement | null>,
	session: SessionId,
	key: string,
	ticket: string | undefined,
): void {
	useEffect(() => {
		if (ticket === undefined) return;
		const pageOrigin = location.origin;
		const controllers = new Map<string, AbortController>();
		const send = (message: Record<string, unknown>): void => {
			frame.current?.contentWindow?.postMessage({ channel: CRIT_FRAME_CHANNEL, ...message }, "*");
		};
		const heard = (event: MessageEvent): void => {
			// Accept relay messages only from the exact sandboxed frame (opaque origin).
			if (event.source !== frame.current?.contentWindow || event.origin !== "null") return;
			const data = event.data as Record<string, unknown> | null | undefined;
			if (data === null || data === undefined || typeof data !== "object") return;
			if (data.channel !== CRIT_FRAME_CHANNEL || typeof data.id !== "string") return;
			if (data.kind === "cancel") {
				controllers.get(data.id)?.abort();
				return;
			}
			if (data.kind !== "request") return;
			void relay(data, data.id);
		};
		const relay = async (data: Record<string, unknown>, id: string): Promise<void> => {
			if (controllers.has(id)) {
				send({ kind: "error", id, error: "Duplicate relay id" });
				return;
			}
			const controller = new AbortController();
			controllers.set(id, controller);
			try {
				if (typeof data.url !== "string" || typeof data.method !== "string")
					throw new Error("Invalid relay request");
				const method = data.method.toUpperCase();
				if (!METHODS.has(method)) throw new Error("Unsupported relay method");
				const url = relayUrl(data.url, session, key, pageOrigin, method);
				if (url === undefined) throw new Error("Relay URL is outside the Crit API");
				const headers = new Headers(data.headers as HeadersInit | undefined);
				for (const name of [...headers.keys()]) {
					if (!ALLOWED_REQUEST_HEADERS.has(name)) headers.delete(name);
				}
				headers.set(CRIT_TICKET_HEADER, ticket);
				let response = await fetch(url, {
					method,
					headers,
					body: relayBody(data.body),
					signal: controller.signal,
					redirect: "error",
					credentials: "same-origin",
				});
				if (url.pathname.endsWith("/api/config")) {
					if (!response.headers.get("content-type")?.includes("json"))
						throw new Error("Invalid Crit config response");
					const config: unknown = JSON.parse(await response.text());
					redactConfig(config);
					response = new Response(JSON.stringify(config), {
						status: response.status,
						statusText: response.statusText,
						headers: response.headers,
					});
				}
				const responseHeaders: Record<string, string> = {};
				response.headers.forEach((value, name) => {
					if (ALLOWED_RESPONSE_HEADERS.has(name)) responseHeaders[name] = value;
				});
				send({
					kind: "response",
					id,
					status: response.status,
					statusText: response.statusText,
					headers: responseHeaders,
					body: response.body !== null,
				});
				if (response.body === null) {
					send({ kind: "done", id });
					return;
				}
				const reader = response.body.getReader();
				for (;;) {
					const next = await reader.read();
					if (next.done) break;
					if (controller.signal.aborted) return;
					const chunk = next.value.slice();
					send({ kind: "chunk", id, chunk: chunk.buffer });
				}
				send({ kind: "done", id });
			} catch (error) {
				if (!controller.signal.aborted)
					send({ kind: "error", id, error: error instanceof Error ? error.message : String(error) });
			} finally {
				controllers.delete(id);
			}
		};
		window.addEventListener("message", heard);
		return () => {
			window.removeEventListener("message", heard);
			for (const controller of controllers.values()) controller.abort();
			controllers.clear();
		};
	}, [frame, session, key, ticket]);
}

/** Recursively remove credential-like fields before config crosses the frame boundary. */
export function redactConfig(value: unknown): void {
	if (Array.isArray(value)) {
		for (const item of value) redactConfig(item);
		return;
	}
	if (value === null || typeof value !== "object") return;
	for (const [key, nested] of Object.entries(value)) {
		if (/(?:token|secret|password|api_key|private_key|authorization|credentials?)$/i.test(key))
			delete (value as Record<string, unknown>)[key];
		else redactConfig(nested);
	}
}

function safeRequestPath(path: string): boolean {
	try {
		for (const segment of path.split("/")) {
			const decoded = decodeURIComponent(segment);
			if (decoded === "." || decoded === ".." || /[/\\\0]/.test(decoded)) return false;
		}
	} catch {
		return false;
	}
	return true;
}

function relayBody(value: unknown): BodyInit | undefined {
	if (value === undefined || value === null) return undefined;
	if (
		typeof value === "string" ||
		value instanceof Blob ||
		value instanceof FormData ||
		value instanceof URLSearchParams
	)
		return value;
	if (value instanceof ArrayBuffer) {
		if (value.byteLength > MAX_BODY) throw new Error("Relay body is too large");
		return value;
	}
	if (ArrayBuffer.isView(value)) {
		if (value.byteLength > MAX_BODY) throw new Error("Relay body is too large");
		return value as unknown as BodyInit;
	}
	throw new Error("Unsupported relay body");
}
