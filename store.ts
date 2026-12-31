import type { Factory } from "@earendil-works/chord";
import {
	arr,
	bool,
	eq,
	type FacetHost,
	int,
	json,
	opt,
	type PiRoamPrincipal,
	query,
	SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import { CritStore } from "./contract.server.ts";
import type { CritReview, CritReviewStatus } from "./contract.ts";
import { critPlugin } from "./plugin.ts";

export const CritReviewRows = critPlugin.table("review-rows", {
	version: 1,
	columns: {
		session: SessionId,
		key: str(),
		cwd: str(),
		args: json(arr(str()), { version: 1 }),
		host: str(),
		port: int(),
		pid: int(),
		reviewPath: str(),
		branch: str(),
		createdAt: int(),
		status: str<CritReviewStatus>(),
		approved: opt(bool()),
		unresolved: int(),
		finishId: opt(str()),
		error: opt(str()),
	},
	key: ["session", "key"],
	indexes: { by_session: ["session", "createdAt"] },
});

/** Query one session's rows oldest first. */
export function rowsOfSession(session: SessionId) {
	return query(CritReviewRows)
		.where((row) => eq(row.session, session))
		.orderBy((row) => row.createdAt, "asc");
}

/** Serve the registry as a server-only contract. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	const factory: Factory<typeof CritStore, PiRoamPrincipal> = (_params, self) => {
		const rows = self.table(CritReviewRows);
		return {
			rows: self.queries(
				rows,
				{ map: (row) => row as CritReview },
				{
					ofSession: ({ session }: { session: SessionId }) => rowsOfSession(session),
					all: (_args: Record<never, never>) => query(CritReviewRows).orderBy((row) => row.createdAt, "asc"),
				},
			),
			list: async ({ session }, ctx) =>
				self.tx(async (tx) => (await tx.page(rows, rowsOfSession(session), 100)).items, ctx),
			listAll: async (_args, ctx) =>
				self.tx(
					async (tx) =>
						(
							await tx.page(
								rows,
								query(CritReviewRows).orderBy((row) => row.createdAt, "asc"),
								1_000,
							)
						).items,
					ctx,
				),
			get: async ({ session, key }, ctx) =>
				self.tx(async (tx) => (await tx.get(rows, { session, key })) ?? null, ctx),
			save: async (review, ctx) => {
				await self.tx(async (tx) => {
					tx.put(rows, review);
				}, ctx);
				return review;
			},
			remove: async ({ session, key }, ctx) => {
				await self.tx(async (tx) => {
					tx.delete(rows, { session, key });
				}, ctx);
				return null;
			},
		};
	};
	host.serve(CritStore, factory);
}
