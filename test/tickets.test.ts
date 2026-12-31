import assert from "node:assert/strict";
import { it } from "node:test";
import type { PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import type { HttpRequest } from "@earendil-works/pi-roam/v1/server";
import type { CritReview } from "../contract.ts";
import { CRIT_TICKET_HEADER } from "../contract.ts";
import { CritTickets } from "../tickets.ts";

const review = {
	session: "session",
	key: "abcdef123456",
} as CritReview;
const principal = { kind: "person", person: "person" } as PiRoamPrincipal;

function request(path: string, headers: HeadersInit): HttpRequest {
	return { path, headers: new Headers(headers) } as HttpRequest;
}

it("authenticates the parent relay with a review-scoped ticket header", () => {
	const tickets = new CritTickets();
	const token = tickets.issueToken(review, principal);
	assert.ok(token !== undefined);
	const req = request("/x/americanjeff.crit/review/session/abcdef123456/api/session", {
		[CRIT_TICKET_HEADER]: token,
	});
	assert.equal(tickets.principal(req), principal);
	assert.equal(tickets.has(req, review), true);
	assert.equal(tickets.has(req, { ...review, key: "123456789abc" }), false);
});

it("keeps the existing HttpOnly review cookie scoped and restricted", () => {
	const tickets = new CritTickets();
	const cookie = tickets.issue(review, principal, false);
	assert.ok(cookie !== undefined);
	assert.match(cookie, /HttpOnly/);
	assert.match(cookie, /SameSite=Strict/);
	const req = request("/x/americanjeff.crit/review/session/abcdef123456/api/session", {
		cookie: cookie.split(";")[0]!,
	});
	assert.equal(tickets.principal(req), principal);
});
