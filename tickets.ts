import { randomBytes } from "node:crypto";
import type { PiRoamPrincipal, SessionId } from "@earendil-works/pi-roam/v1";
import type { HttpRequest } from "@earendil-works/pi-roam/v1/server";
import { CRIT_TICKET_HEADER, type CritReview, critReviewPath } from "./contract.ts";
import { critPlugin } from "./plugin.ts";

const COOKIE = "americanjeff_crit_ticket";
const MAX_AGE_SECONDS = 60 * 60;

type Ticket = {
	principal: Extract<PiRoamPrincipal, { kind: "person" }>;
	session: SessionId;
	key: string;
	expires: number;
};

/** Issue and validate short-lived tickets scoped to one review. */
export class CritTickets {
	readonly #tickets = new Map<string, Ticket>();

	has(request: HttpRequest, review: CritReview): boolean {
		return this.#ticket(request, review) !== undefined;
	}

	principal(request: HttpRequest): Extract<PiRoamPrincipal, { kind: "person" }> | undefined {
		const match = request.path.match(new RegExp(`^${critPlugin.route("review")}/([^/]+)/([0-9a-f]{12})(?:/|$)`));
		if (match === null) return undefined;
		const session = decodeURIComponent(match[1]!) as SessionId;
		const key = match[2]!;
		const ticket = this.#ticket(request, { session, key });
		return ticket?.principal;
	}

	/** Issue a ticket for the parent relay; only people receive tickets. */
	issueToken(review: CritReview, principal: PiRoamPrincipal | undefined): string | undefined {
		if (principal?.kind !== "person") return undefined;
		const token = randomBytes(32).toString("base64url");
		this.#tickets.set(token, {
			principal,
			session: review.session,
			key: review.key,
			expires: Date.now() + MAX_AGE_SECONDS * 1_000,
		});
		this.#sweep();
		return token;
	}

	/** Issue a cookie valid only for this review. */
	issue(review: CritReview, principal: PiRoamPrincipal, secure: boolean): string | undefined {
		const token = this.issueToken(review, principal);
		if (token === undefined) return undefined;
		const path = `${critReviewPath(review.session, review.key)}`;
		return `${COOKIE}=${token}; Path=${path}; HttpOnly; SameSite=Strict; Max-Age=${MAX_AGE_SECONDS}${secure ? "; Secure" : ""}`;
	}

	#ticket(request: HttpRequest, review: Pick<CritReview, "session" | "key">): Ticket | undefined {
		const token = request.headers.get(CRIT_TICKET_HEADER) ?? cookie(request.headers.get("cookie"), COOKIE);
		if (token === undefined) return undefined;
		const ticket = this.#tickets.get(token);
		if (ticket === undefined) return undefined;
		if (ticket.expires <= Date.now() || ticket.session !== review.session || ticket.key !== review.key) {
			this.#tickets.delete(token);
			return undefined;
		}
		return ticket;
	}

	#sweep(): void {
		const now = Date.now();
		for (const [token, ticket] of this.#tickets) if (ticket.expires <= now) this.#tickets.delete(token);
	}
}

function cookie(header: string | null, name: string): string | undefined {
	if (header === null) return undefined;
	for (const part of header.split(";")) {
		const [key, ...rest] = part.trim().split("=");
		if (key === name) return rest.join("=");
	}
	return undefined;
}
