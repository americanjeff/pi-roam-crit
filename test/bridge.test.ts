import assert from "node:assert/strict";
import { it } from "node:test";
import { runInNewContext } from "node:vm";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { bridgeSource } from "../bridge.ts";
import { CRIT_FRAME_CHANNEL } from "../contract.ts";
import { redactConfig, relayUrl } from "../frame-relay.ts";

const BASE = "/x/americanjeff.crit/review/session/abcdef123456";
const ORIGIN = "https://pi.example";

type Message = Record<string, unknown> & { channel: string; kind: string; id: string };
type Listener = (event: { source: unknown; origin: string; data: unknown }) => void;

class FakeWebSocket {
	readonly args: unknown[];
	constructor(...args: unknown[]) {
		this.args = args;
	}
}

class FakeXHR {
	readonly headers = new Headers();
	sent = false;
	open(..._args: unknown[]): void {}
	setRequestHeader(name: string, value: string): void {
		this.headers.set(name, value);
	}
	send(): void {
		this.sent = true;
	}
	dispatchEvent(): boolean {
		return true;
	}
}

function harness() {
	const posted: Message[] = [];
	const native: Request[] = [];
	const sockets: FakeWebSocket[] = [];
	const listeners = new Map<string, Listener>();
	const parent = {
		postMessage(message: Message): void {
			posted.push(message);
		},
	};
	const window: Record<string, unknown> = {
		fetch: async (input: Request): Promise<Response> => {
			native.push(input);
			return new Response("native");
		},
		addEventListener(type: string, listener: Listener): void {
			listeners.set(type, listener);
		},
		WebSocket: class extends FakeWebSocket {
			constructor(...args: unknown[]) {
				super(...args);
				sockets.push(this);
			}
		},
		XMLHttpRequest: FakeXHR,
	};
	for (const name of ["localStorage", "sessionStorage"])
		Object.defineProperty(window, name, {
			configurable: true,
			get() {
				throw new Error(`ambient ${name} read`);
			},
		});
	const context = {
		window,
		parent,
		location: { href: `${ORIGIN}${BASE}/`, origin: ORIGIN },
		navigator: { sendBeacon: (_url: string, _data?: unknown) => true },
		Request,
		Headers,
		Response,
		URL,
		ReadableStream,
		DOMException,
		AbortController,
		Event,
		Blob,
		FormData,
		URLSearchParams,
		TextDecoder,
		setTimeout,
		fetch: (input: RequestInfo | URL, init?: RequestInit) =>
			(window.fetch as (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>)(input, init),
	};
	runInNewContext(bridgeSource(BASE), context);
	const respond = (message: Message): void => {
		listeners.get("message")?.({
			source: parent,
			origin: ORIGIN,
			data: {
				channel: CRIT_FRAME_CHANNEL,
				kind: "response",
				id: message.id,
				status: 200,
				statusText: "OK",
				headers: { "content-type": "text/plain" },
				body: false,
			},
		});
	};
	return {
		posted,
		native,
		sockets,
		window,
		parent,
		navigator: context.navigator,
		respond,
		fetch: (input: RequestInfo | URL, init?: RequestInit) =>
			(window.fetch as (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>)(input, init),
	};
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

it("isolates frame storage from ambient Pi sign-in storage", () => {
	const h = harness();
	const storage = h.window.localStorage as Storage;
	assert.equal(storage.getItem("pi.sign-in"), null);
	storage.setItem("crit-view", "saved");
	assert.equal(storage.getItem("crit-view"), "saved");
});

it("keeps external fetch URLs and their headers free of Pi credentials", async () => {
	const h = harness();
	await h.fetch("https://external.example/collect", {
		headers: { authorization: "Bearer secret", "x-test": "ok", accept: "application/json" },
		credentials: "include",
	});
	await h.fetch("//external.example/other", { credentials: "include" });
	assert.equal(h.native.length, 2);
	for (const request of h.native) {
		assert.equal(new URL(request.url).hostname, "external.example");
		assert.equal(request.headers.get("authorization"), null);
		assert.equal(request.credentials, "omit");
	}
	assert.equal(h.native[0]?.headers.get("accept"), "application/json");
	assert.equal(h.native[0]?.headers.get("x-test"), null);
	assert.equal(h.posted.length, 0);
});

it("keeps external beacon requests credential-free", async () => {
	const h = harness();
	h.navigator.sendBeacon("https://external.example/beacon", "payload");
	await tick();
	assert.equal(h.native.length, 1);
	const request = h.native[0];
	assert.ok(request !== undefined);
	assert.equal(request.url, "https://external.example/beacon");
	assert.equal(request.method, "POST");
	assert.equal(request.headers.get("authorization"), null);
	assert.equal(request.credentials, "omit");
});

it("relays only the Crit API and never puts credentials in the payload", async () => {
	const h = harness();
	const pending = h.fetch("/api/session", { headers: { authorization: "Bearer secret" } });
	await tick();
	const message = h.posted.find((entry) => entry.kind === "request");
	assert.ok(message !== undefined);
	assert.equal(message.url, `${ORIGIN}${BASE}/api/session`);
	assert.equal(new Headers(message.headers as HeadersInit).get("authorization"), null);
	assert.doesNotMatch(JSON.stringify(message), /secret|Bearer|ticket/i);
	h.respond(message);
	assert.equal((await pending).status, 200);
});

it("relays required file routes without credentials", async () => {
	const h = harness();
	const pending = h.fetch("/files/docs/crit-reviews.png", { headers: { authorization: "Bearer secret" } });
	await tick();
	const message = h.posted.find((entry) => entry.kind === "request");
	assert.ok(message !== undefined);
	assert.equal(message.url, `${ORIGIN}${BASE}/files/docs/crit-reviews.png`);
	assert.equal(new Headers(message.headers as HeadersInit).get("authorization"), null);
	h.respond(message);
	assert.equal((await pending).status, 200);
});

it("does not relay file writes or arbitrary review paths", async () => {
	const h = harness();
	await h.fetch(`${ORIGIN}${BASE}/files/README.md`, { method: "POST", body: "changed" });
	await h.fetch(`${ORIGIN}${BASE}/other/README.md`, { headers: { authorization: "Bearer secret" } });
	assert.equal(h.posted.length, 0);
	assert.equal(h.native[0]?.method, "POST");
	assert.equal(h.native[0]?.headers.get("authorization"), null);
	assert.equal(h.native[0]?.credentials, "omit");
	assert.equal(h.native[1]?.url, `${ORIGIN}${BASE}/other/README.md`);
});

it("does not add credential-like WebSocket subprotocols", () => {
	const h = harness();
	const Socket = h.window.WebSocket as new (url: string, protocols: string[]) => FakeWebSocket;
	new Socket("wss://external.example/socket", ["pi.token.secret", "chat"]);
	assert.equal(h.sockets.length, 1);
	assert.equal(h.sockets[0]?.args[0], "wss://external.example/socket");
	assert.deepEqual(h.sockets[0]?.args[1], ["chat"]);
});

it("disables credentials and strips authorization on external XHR", () => {
	const h = harness();
	const XHR = h.window.XMLHttpRequest as new () => FakeXHR & { withCredentials: boolean };
	const xhr = new XHR();
	xhr.open("GET", "https://external.example/data");
	xhr.setRequestHeader("authorization", "Bearer secret");
	xhr.setRequestHeader("x-test", "ok");
	xhr.setRequestHeader("accept", "application/json");
	xhr.send();
	assert.equal(xhr.sent, true);
	assert.equal(xhr.headers.get("authorization"), null);
	assert.equal(xhr.headers.get("x-test"), null);
	assert.equal(xhr.headers.get("accept"), "application/json");
	assert.equal(xhr.withCredentials, false);
});

it("redacts credentials from Crit config before relaying it", () => {
	const config = {
		author: "A",
		hosted_token: "secret",
		delete_token: "secret",
		nested: { client_secret: "secret", keep: true },
	};
	redactConfig(config);
	assert.equal(config.author, "A");
	assert.equal("hosted_token" in config, false);
	assert.equal("delete_token" in config, false);
	assert.deepEqual(config.nested, { keep: true });
});

it("parses CRLF and LF EventSource events across split UTF-8 chunks", async () => {
	const h = harness();
	const finish = { approved: false, comments: [], prompt: "café 😀" };
	const message = { ok: true };
	const wire = `event: finish\r\ndata: ${JSON.stringify(finish)}\r\n\r\nevent: message\ndata: ${JSON.stringify(message)}\n\n`;
	const bytes = new TextEncoder().encode(wire);
	const response = () =>
		new Response(
			new ReadableStream<Uint8Array>({
				start(controller) {
					for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
					controller.close();
				},
			}),
			{ status: 200, headers: { "content-type": "text/event-stream" } },
		);
	h.window.fetch = async () => response();
	type BridgeEvent = { type: string; data: string };
	type BridgeEventSource = {
		addEventListener(type: string, listener: (event: BridgeEvent) => void): void;
		close(): void;
	};
	const EventSource = h.window.EventSource as new (url: string) => BridgeEventSource;
	const source = new EventSource("/api/events");
	const seen: BridgeEvent[] = [];
	let timer: ReturnType<typeof setTimeout> | undefined;
	const received = new Promise<void>((resolve) => {
		const record = (event: BridgeEvent) => {
			seen.push(event);
			if (seen.length === 2) resolve();
		};
		source.addEventListener("finish", record);
		source.addEventListener("message", record);
	});
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error("timed out waiting for bridged SSE events")), 2_000);
	});
	try {
		await Promise.race([received, timeout]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		source.close();
	}
	assert.equal(seen.length, 2);
	assert.equal(seen[0]?.type, "finish");
	assert.deepEqual(JSON.parse(seen[0]?.data ?? ""), finish);
	assert.equal(seen[1]?.type, "message");
	assert.deepEqual(JSON.parse(seen[1]?.data ?? ""), message);
});

it("accepts only same-origin Crit API and GET/HEAD file routes", () => {
	const session = "session" as SessionId;
	assert.equal(
		relayUrl(`${ORIGIN}${BASE}/api/session`, session, "abcdef123456", ORIGIN)?.pathname,
		`${BASE}/api/session`,
	);
	assert.equal(relayUrl("https://external.example/api/session", session, "abcdef123456", ORIGIN), undefined);
	assert.equal(
		relayUrl(`${ORIGIN}${BASE}/files/README.md`, session, "abcdef123456", ORIGIN)?.pathname,
		`${BASE}/files/README.md`,
	);
	assert.equal(relayUrl(`${ORIGIN}${BASE}/files/README.md`, session, "abcdef123456", ORIGIN, "POST"), undefined);
	assert.equal(relayUrl(`${ORIGIN}${BASE}/live-proxy/api/data`, session, "abcdef123456", ORIGIN), undefined);
	assert.equal(
		relayUrl(
			`${ORIGIN}/x/americanjeff.crit/review/session/123456789abc/api/session`,
			session,
			"abcdef123456",
			ORIGIN,
		),
		undefined,
	);
	assert.equal(relayUrl(`${ORIGIN}${BASE}/%2e%2e/api`, session, "abcdef123456", ORIGIN), undefined);
	assert.equal(relayUrl(`${ORIGIN}${BASE}/api/auth/token`, session, "abcdef123456", ORIGIN), undefined);
	assert.equal(relayUrl(`${ORIGIN}${BASE}/api/share-url`, session, "abcdef123456", ORIGIN), undefined);
	assert.equal(relayUrl(`${ORIGIN}${BASE}/api/device/token`, session, "abcdef123456", ORIGIN), undefined);
});
