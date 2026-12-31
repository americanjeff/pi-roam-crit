// Use a temporary built-in root because this repository's node_modules is outside the plugin root.
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export async function server() {
	const folder = await mkdtemp(join(tmpdir(), "crit-component-builtins-"));
	const builtIns = fileURLToPath(new URL("../node_modules/@earendil-works/pi-roam/plugins", import.meta.url));
	await cp(builtIns, folder, { recursive: true });
	await writeFile(join(folder, "package.json"), "{}\n");
	return {
		options: { builtIn: folder },
		close: () => rm(folder, { recursive: true, force: true }),
	};
}
