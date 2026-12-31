import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";
import { CritStore } from "../contract.server.ts";
import type { CritReview } from "../contract.ts";

export async function saveReview(review: CritReview): Promise<void> {
	const server = caseServer();
	await server.host.root(async (root) => {
		const store = await root.get(CritStore, {});
		await store.save(review, root);
	}, BACKGROUND_CONTEXT);
}
