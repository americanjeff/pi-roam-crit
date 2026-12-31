import { createHash } from "node:crypto";
import type { Ctx, PiRoamPrincipal, Reference } from "@earendil-works/pi-roam/v1";
import type { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import type { CritStore } from "./contract.server.ts";
import type { CritReview } from "./contract.ts";
import { reviewRound } from "./crit.ts";
import { critPlugin } from "./plugin.ts";

type FinishPayload = {
	approved?: unknown;
	comments?: unknown;
	prompt?: unknown;
};

type SseEvent = { readonly type: string; readonly content?: string };

const MAX_SSE_BUFFER_LENGTH = 1024 * 1024;
const SSE_EVENT_DELIMITER = /\r?\n\r?\n/;

/** Manage review event followers for the server facet's live lifetime. */
export class CritEventFollower {
	readonly #runtime: ServerRuntime;
	readonly #store: Reference<typeof CritStore>;
	readonly #controllers = new Map<string, { controller: AbortController; abort: () => void }>();
	#liveCtx: Ctx<PiRoamPrincipal> | undefined;

	constructor(runtime: ServerRuntime, store: Reference<typeof CritStore>) {
		this.#runtime = runtime;
		this.#store = store;
	}

	async resumeAll(ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		if (this.#liveCtx !== ctx) {
			for (const { controller } of this.#controllers.values()) controller.abort();
			this.#controllers.clear();
			this.#liveCtx = ctx;
		}
		const reviews = await this.#store.listAll({}, ctx);
		for (const review of reviews) if (review.status !== "stopped") this.start(review, ctx);
	}

	start(review: CritReview, ctx: Ctx<PiRoamPrincipal>): void {
		const id = reviewKey(review);
		if (this.#controllers.has(id)) return;
		const followerCtx = this.#liveCtx ?? ctx;
		const controller = new AbortController();
		const abort = () => controller.abort(followerCtx.abortSignal?.reason);
		followerCtx.abortSignal?.addEventListener("abort", abort, { once: true });
		if (followerCtx.abortSignal?.aborted === true) abort();
		const entry = { controller, abort };
		this.#controllers.set(id, entry);
		void this.#follow(review, controller, followerCtx).finally(() => {
			followerCtx.abortSignal?.removeEventListener("abort", abort);
			if (this.#controllers.get(id) === entry) this.#controllers.delete(id);
		});
	}

	stop(session: string, key: string): void {
		const id = `${session}:${key}`;
		this.#controllers.get(id)?.controller.abort();
		this.#controllers.delete(id);
	}

	async #follow(review: CritReview, controller: AbortController, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		let failures = 0;
		while (!controller.signal.aborted) {
			let receivedEvent = false;
			let failed = false;
			let failure: unknown;
			try {
				const response = await fetch(`http://127.0.0.1:${review.port}/api/events`, {
					headers: { accept: "text/event-stream" },
					signal: controller.signal,
				});
				if (!response.ok) throw new Error(`Crit events returned HTTP ${response.status}`);
				if (response.body === null) throw new Error("Crit events returned no body");
				const stop = await consumeEvents(
					response.body,
					async (event) => {
						receivedEvent = true;
						if (event.type === "finish" && event.content !== undefined) {
							try {
								await this.#finished(review, event.content, ctx);
							} catch (error) {
								// Best-effort recording of finish-processing errors; save failures are ignored.
								const latest = await this.#store.get({ session: review.session, key: review.key }, ctx);
								if (latest !== null)
									await this.#store
										.save({ ...latest, error: error instanceof Error ? error.message : String(error) }, ctx)
										.catch(() => undefined);
							}
						}
						if (event.type === "server-shutdown") {
							await this.#stopped(review, ctx);
							return true;
						}
						return false;
					},
					controller.signal,
				);
				if (stop || controller.signal.aborted) return;
				// Headers alone are not enough: only a clean stream with an event resets failures.
				if (receivedEvent) failures = 0;
				else {
					failed = true;
					failure = new Error("Crit events closed without an event");
				}
			} catch (error) {
				if (controller.signal.aborted) return;
				failed = true;
				failure = error;
			}
			if (controller.signal.aborted) return;
			if (failed) {
				failures += 1;
				if (failures >= 5) {
					await this.#stopped(review, ctx, failure instanceof Error ? failure.message : String(failure));
					return;
				}
			}
			await delay(1_000, controller.signal).catch(() => undefined);
		}
	}

	async #finished(review: CritReview, raw: string, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const latest = await this.#store.get({ session: review.session, key: review.key }, ctx);
		if (latest === null || latest.status === "stopped") return;
		const payload = JSON.parse(raw) as FinishPayload;
		const round = await reviewRound(latest.reviewPath);
		const finishId = `${round}:${createHash("sha256").update(raw).digest("hex").slice(0, 16)}`;
		if (latest.finishId === finishId) return;
		const approved = payload.approved === true;
		const comments = Array.isArray(payload.comments) ? payload.comments.length : 0;
		const prompt = typeof payload.prompt === "string" ? payload.prompt : "";
		const text = finishText(latest, approved, comments, prompt);
		await this.#runtime.host.root(
			async (root) =>
				(await root.get(SessionControl, { session: latest.session })).send(
					{
						text,
						author: { kind: "plugin", plugin: critPlugin.name, name: "Crit" },
						requestId: `crit-finish:${latest.key}:${finishId}`,
						whenBusy: "followUp",
					},
					root,
				),
			ctx,
		);
		await this.#store.save(
			{ ...latest, status: "finished", approved, unresolved: comments, finishId, error: undefined },
			ctx,
		);
	}

	async #stopped(review: CritReview, ctx: Ctx<PiRoamPrincipal>, error?: string): Promise<void> {
		const latest = await this.#store.get({ session: review.session, key: review.key }, ctx);
		if (latest === null || latest.status === "stopped") return;
		await this.#store.save({ ...latest, status: "stopped", error }, ctx);
	}
}

/** Parse Crit's event envelope, falling back to raw data when JSON parsing fails. */
export function parseEventBlock(block: string): SseEvent | undefined {
	let type = "message";
	const data: string[] = [];
	for (const line of block.split(/\r?\n/)) {
		if (line.startsWith("event:")) type = line.slice(6).trim();
		if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
	}
	if (data.length === 0) return undefined;
	try {
		const value = JSON.parse(data.join("\n")) as { type?: unknown; content?: unknown };
		return {
			type: typeof value.type === "string" ? value.type : type,
			...(typeof value.content === "string" ? { content: value.content } : {}),
		};
	} catch {
		return { type, content: data.join("\n") };
	}
}

/** Incrementally parse SSE events, retaining only the incomplete event.
 * Buffer length is measured in UTF-16 code units, not bytes.
 */
export async function consumeEvents(
	body: AsyncIterable<Uint8Array>,
	onEvent: (event: SseEvent) => Promise<boolean> | boolean,
	signal?: AbortSignal,
): Promise<boolean> {
	const decoder = new TextDecoder();
	let buffer = "";
	const drain = async (): Promise<boolean> => {
		for (;;) {
			const delimiter = SSE_EVENT_DELIMITER.exec(buffer);
			if (delimiter === null) return false;
			const block = buffer.slice(0, delimiter.index);
			buffer = buffer.slice(delimiter.index + delimiter[0].length);
			const event = parseEventBlock(block);
			if (event !== undefined && (await onEvent(event))) return true;
		}
	};
	const checkBuffer = (): void => {
		if (buffer.length > MAX_SSE_BUFFER_LENGTH)
			throw new Error(`Crit events exceeded the ${MAX_SSE_BUFFER_LENGTH}-character buffer limit`);
	};
	for await (const chunk of body) {
		if (signal?.aborted === true) return true;
		buffer += decoder.decode(chunk, { stream: true });
		if (await drain()) return true;
		checkBuffer();
	}
	if (signal?.aborted === true) return true;
	// Flush the decoder; discard an unterminated trailing event.
	buffer += decoder.decode();
	if (await drain()) return true;
	checkBuffer();
	return false;
}

export function finishText(review: CritReview, approved: boolean, comments: number, prompt: string): string {
	const heading = approved
		? `Crit review approved (${review.key}).`
		: `Crit review finished with ${comments} unresolved comment${comments === 1 ? "" : "s"} (${review.key}).`;
	const body = prompt.trim();
	const bounded = body.length > 24_000 ? `${body.slice(0, 24_000)}\n\n[Prompt truncated]` : body;
	return `${heading}\nReview data: ${review.reviewPath}\n\n${bounded}\n\nRead all comments with:\ncrit comments --json '${review.reviewPath.replaceAll("'", "'\\''")}'`;
}

function reviewKey(review: CritReview): string {
	return `${review.session}:${review.key}`;
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(resolve, ms);
		signal.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				reject(signal.reason);
			},
			{ once: true },
		);
	});
}
