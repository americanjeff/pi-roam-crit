import assert from "node:assert/strict";
import { it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { critExtension } from "../worker.ts";

it("adds Crit usage guidance to the agent prompt", async () => {
	const extension = critExtension("session" as SessionId);
	const crit = extension.sections?.find((section) => section.key === "crit");
	assert.ok(crit);
	const text = await crit.render({} as never, {} as never);
	assert.match(text ?? "", /explicitly asks to use Crit/);
	assert.match(text ?? "", /generic request to review code/);
	assert.match(text ?? "", /review this with crit/);
	assert.match(text ?? "", /americanjeff__crit__start/);
	assert.match(text ?? "", /Do not ask the user which mode to use/);
	assert.match(text ?? "", /Live URL and HTML preview targets are temporarily disabled/);
	assert.match(text ?? "", /remote machine support is not yet implemented/);
	assert.match(text ?? "", /Add a view → Crit reviews/);
	assert.match(text ?? "", /crit comments --plan <slug>/);
	assert.match(text ?? "", /--author 'Pi'/);
	assert.match(text ?? "", /Do not pass --resolve unless the user explicitly asks/);
	assert.match(text ?? "", /round-complete/);
	assert.match(text ?? "", /do not start another review round/);
	assert.deepEqual(
		extension.tools?.map((tool) => tool.name),
		["americanjeff__crit__start", "americanjeff__crit__stop"],
	);
});
