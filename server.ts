import type { Factory } from "@earendil-works/chord";
import { defineFacet, forbidden, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { CritFollower, CritStarted, CritStore } from "./contract.server.ts";
import { type CritReview, CritReviews } from "./contract.ts";
import { CritEventFollower } from "./events.ts";
import { serveProxy } from "./proxy.ts";
import { admitReviews, requireRead, startReview, stopReview } from "./service.ts";
import { serveStore } from "./store.ts";
import { CritTickets } from "./tickets.ts";

export default defineFacet((host) => {
	const tickets = new CritTickets();
	serveStore(host);
	serveProxy(host, tickets);
	const startedFactory: Factory<typeof CritStarted, PiRoamPrincipal> = (_params, self) => {
		const started = self.events<CritReview>();
		return {
			started,
			emit: async (review) => {
				started.emit(review);
				return null;
			},
		};
	};
	host.serve(CritStarted, startedFactory);
	const followerFactory: Factory<typeof CritFollower, PiRoamPrincipal> = (_params, self) => {
		const runtime = self.registry(ServerRuntime);
		const store = self.get(CritStore, {});
		const follower = new CritEventFollower(runtime.value, store);
		self.onLive((ctx) => follower.resumeAll(ctx));
		return {
			ready: self.derive([], () => true),
			start: async (review, ctx) => {
				follower.start(review, ctx);
				return null;
			},
			stop: async ({ session, key }, _ctx) => {
				follower.stop(session, key);
				return null;
			},
		};
	};
	host.serve(CritFollower, followerFactory);
	host.serve(
		CritReviews,
		({ session }, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const store = self.get(CritStore, {});
			const follower = self.get(CritFollower, {});
			const events = self.get(CritStarted, { session });
			return {
				reviews: () => self.list("reviews", [[store.rows.ofSession, { session }]]).value,
				get: ({ key }, ctx) => store.get({ session, key }, ctx),
				ticket: async ({ key }, ctx) => {
					await requireRead(session, ctx);
					const review = await store.get({ session, key }, ctx);
					if (review === null) throw forbidden("crit: review not found");
					const token = tickets.issueToken(review, ctx.principal);
					if (token === undefined) throw forbidden("crit: a person's review ticket is required");
					return token;
				},
				started: () => events.started,
				start: async ({ target }, ctx) => {
					const review = await startReview(runtime, store, follower, session, target, ctx);
					await events.emit(review, ctx);
					return review;
				},
				stop: ({ key }, ctx) => stopReview(store, follower, session, key, ctx),
			};
		},
		{ admit: admitReviews },
	);
});
