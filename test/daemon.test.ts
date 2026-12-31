import assert from "node:assert/strict";
import childProcess, { type ChildProcess } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, mock } from "node:test";
import {
	type CritDaemonEntry,
	critKey,
	daemonAlive,
	findLiveDaemon,
	legacyCritKey,
	sessionFile,
	startCrit,
} from "../crit.ts";

type Route = { status?: number; body: unknown };
type FakeServer = { port: number; close: () => Promise<void> };
type KillCall = { pid: number; signal?: NodeJS.Signals | number };

class FakeChild extends EventEmitter {
	readonly stdout = new EventEmitter();
	readonly stderr = new EventEmitter();
	readonly killCalls: (NodeJS.Signals | number | undefined)[] = [];
	pid: number = 43_210;
	exitCode: number | null = null;
	signalCode: NodeJS.Signals | null = null;

	unref(): void {}

	kill(signal?: NodeJS.Signals | number): boolean {
		this.killCalls.push(signal);
		return true;
	}
}

async function withFakeChild(
	run: (child: FakeChild, killCalls: KillCall[], home: string) => Promise<void>,
): Promise<void> {
	const home = await mkdtemp(join(tmpdir(), "crit-daemon-startup-"));
	const child = new FakeChild();
	const killCalls: KillCall[] = [];
	mock.method(childProcess, "spawn", () => child as unknown as ChildProcess);
	mock.method(process, "kill", ((pid: number, signal?: NodeJS.Signals | number) => {
		killCalls.push({ pid, signal });
		return true;
	}) as typeof process.kill);
	syncBuiltinESMExports();
	try {
		await run(child, killCalls, home);
	} finally {
		mock.restoreAll();
		syncBuiltinESMExports();
		await rm(home, { recursive: true, force: true });
	}
}

async function waitForReadiness(child: FakeChild): Promise<void> {
	for (let attempt = 0; attempt < 500; attempt++) {
		if (child.stdout.listenerCount("data") >= 2 && child.stderr.listenerCount("data") >= 2) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("fake Crit did not reach readiness");
}

async function fakeServer(routes: Record<string, Route>): Promise<FakeServer> {
	const server = createServer((request, response) => {
		const route = routes[request.url ?? ""];
		if (route === undefined) {
			response.writeHead(404);
			response.end();
			return;
		}
		response.writeHead(route.status ?? 200, { "content-type": "application/json" });
		response.end(typeof route.body === "string" ? route.body : JSON.stringify(route.body));
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("fake server has no TCP port");
	return {
		port: address.port,
		close: async () => {
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			});
		},
	};
}

function daemonEntry(port: number, cwd: string, args: string[]): CritDaemonEntry {
	return {
		pid: process.pid,
		port,
		host: "127.0.0.1",
		cwd,
		args,
		branch: "main",
		review_path: "/tmp/review",
		started_at: "2026-01-01T00:00:00Z",
	};
}

async function writeEntry(home: string, key: string, entry: CritDaemonEntry): Promise<void> {
	const stateDir = join(home, ".local", "state", "crit");
	await mkdir(join(stateDir, "sessions"), { recursive: true });
	await writeFile(sessionFile(stateDir, key), JSON.stringify(entry));
}

async function unusedPort(): Promise<number> {
	const server = await fakeServer({});
	const port = server.port;
	await server.close();
	return port;
}

it("does not reuse a registry entry for a different cwd with identical args", async () => {
	const home = await mkdtemp(join(tmpdir(), "crit-daemon-cwd-"));
	const args = ["--range", "main..head"];
	const key = critKey("session", "/work/one", args);
	const routes = {
		"/api/health": { body: { api_version: 1, browser_clients: true, status: "ok" } },
		"/api/session": { body: { session_key: key, cwd: "/work/one" } },
	};
	const server = await fakeServer(routes);
	try {
		const entry = daemonEntry(server.port, "/work/one", args);
		await writeEntry(home, key, entry);
		assert.equal(await findLiveDaemon(key, home, {}, { cwd: "/work/two", args }), undefined);
		assert.equal((await findLiveDaemon(key, home, {}, { cwd: "/work/one", args }))?.pid, entry.pid);
	} finally {
		await server.close();
		await rm(home, { recursive: true, force: true });
	}
});

it("does not overwrite a live registry entry with a mismatched cwd", async () => {
	const home = await mkdtemp(join(tmpdir(), "crit-daemon-mismatch-"));
	const args = ["file"];
	const key = critKey("session", "/work/one", args);
	const server = await fakeServer({
		"/api/health": { body: { api_version: 1, status: "ok" } },
		"/api/session": { body: { session_key: key, cwd: "/work/one" } },
	});
	try {
		const entry = daemonEntry(server.port, "/work/one", args);
		await writeEntry(home, key, entry);
		await assert.rejects(
			startCrit(key, "/work/two", args, home, { CRIT_BIN: "/does/not/exist" }),
			/different live daemon/,
		);
		assert.equal(await daemonAlive(entry, { key, cwd: "/work/one", args }), true);
	} finally {
		await server.close();
		await rm(home, { recursive: true, force: true });
	}
});

it("ignores stale and argument-mismatched registry entries", async () => {
	const home = await mkdtemp(join(tmpdir(), "crit-daemon-registry-"));
	const cwd = "/work";
	const args = ["file"];
	const key = critKey("session", cwd, args);
	try {
		const stale = daemonEntry(await unusedPort(), cwd, args);
		await writeEntry(home, key, stale);
		assert.equal(await findLiveDaemon(key, home, {}, { cwd, args }), undefined);

		const routes = {
			"/api/health": { body: { api_version: 1, status: "ok" } },
			"/api/session": { body: { session_key: key, cwd } },
		};
		const server = await fakeServer(routes);
		try {
			const mismatched = daemonEntry(server.port, cwd, ["other"]);
			await writeEntry(home, key, mismatched);
			assert.equal(await findLiveDaemon(key, home, {}, { cwd, args }), undefined);
		} finally {
			await server.close();
		}
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

it("rejects health responses and ports belonging to another Crit session", async () => {
	const cwd = "/work";
	const args = ["file"];
	const key = critKey("session", cwd, args);
	const routes: Record<string, Route> = {
		"/api/health": { body: { api_version: 1, browser_clients: true, status: "ok" } },
		"/api/session": { body: { session_key: "another-session", cwd } },
	};
	const server = await fakeServer(routes);
	try {
		const entry = daemonEntry(server.port, cwd, args);
		assert.equal(await daemonAlive(entry, { key, cwd, args }), false);
		routes["/api/session"] = { body: { session_key: key, cwd: "/other" } };
		assert.equal(await daemonAlive(entry, { key, cwd, args }), false);
		routes["/api/session"] = { status: 404, body: {} };
		assert.equal(await daemonAlive(entry, { key, cwd, args }), false);
		routes["/api/health"] = { body: { api_version: 1, status: "error" } };
		assert.equal(await daemonAlive(entry, { key, cwd, args }), false);
		routes["/api/health"] = { body: "not json" };
		assert.equal(await daemonAlive(entry, { key, cwd, args }), false);
		entry.pid = -1;
		routes["/api/health"] = { body: { status: "ok" } };
		assert.equal(await daemonAlive(entry, { key, cwd, args }), false);
	} finally {
		await server.close();
	}
});

it("accepts Crit's plan-directory cwd for an external plan", async () => {
	const cwd = "/work";
	const planDir = join(tmpdir(), "crit-external-plan", "demo");
	const plan = join(planDir, "current.md");
	const args = ["--plan-dir", planDir, "--name", "demo", plan];
	const key = critKey("session", cwd, args);
	const routes: Record<string, Route> = {
		"/api/health": { body: { api_version: 1, status: "ok" } },
		"/api/session": { body: { session_key: key, cwd: planDir } },
	};
	const server = await fakeServer(routes);
	try {
		const entry = daemonEntry(server.port, cwd, [plan]);
		assert.equal(await daemonAlive(entry, { key, cwd, args }), true);
		routes["/api/session"] = { body: { session_key: key, cwd: "/other" } };
		assert.equal(await daemonAlive(entry, { key, cwd, args }), false);
	} finally {
		await server.close();
	}
});

it("allows key-only identity checks when a review row has a stale cwd", async () => {
	const key = critKey("session", "/actual", ["file"]);
	const server = await fakeServer({
		"/api/health": { body: { api_version: 1, status: "ok" } },
		"/api/session": { body: { session_key: key, cwd: "/actual" } },
	});
	try {
		const entry = daemonEntry(server.port, "/stale", ["file"]);
		assert.equal(await daemonAlive(entry, { key }), true);
		assert.equal(await daemonAlive(entry, { key, cwd: "/stale", args: ["file"] }), false);
	} finally {
		await server.close();
	}
});

it("accepts a legacy health response without api_version or session identity fields", async () => {
	const routes: Record<string, Route> = {
		"/api/health": { body: { status: "ok" } },
	};
	const server = await fakeServer(routes);
	try {
		const entry = daemonEntry(server.port, "/work", []);
		assert.equal(await daemonAlive(entry, { key: "legacy", cwd: "/work", args: [] }), true);
		routes["/api/health"] = { body: { api_version: 0, status: "ok" } };
		assert.equal(await daemonAlive(entry, { key: "legacy", cwd: "/work", args: [] }), true);
		routes["/api/session"] = { status: 500, body: {} };
		assert.equal(await daemonAlive(entry, { key: "legacy", cwd: "/work", args: [] }), false);
	} finally {
		await server.close();
	}
});

it("reuses a matching daemon registered with the legacy key", async () => {
	const home = await mkdtemp(join(tmpdir(), "crit-daemon-legacy-"));
	const cwd = "/work";
	const args = ["--plan-dir", "/plans/demo", "--name", "demo", "/plans/demo/current.md"];
	const key = critKey("session", cwd, args);
	const oldKey = legacyCritKey("session", args);
	const server = await fakeServer({
		"/api/health": { body: { api_version: 1, status: "ok" } },
		"/api/session": { body: { session_key: oldKey, cwd } },
	});
	try {
		const entry = daemonEntry(server.port, cwd, ["/plans/demo/current.md"]);
		await writeEntry(home, oldKey, entry);
		assert.equal(await findLiveDaemon(oldKey, home, {}, { cwd: "/other", args }), undefined);
		const running = await startCrit(key, cwd, args, home, { CRIT_BIN: "/does/not/exist" }, oldKey);
		assert.equal(running.key, oldKey);
		assert.equal(running.entry.pid, entry.pid);
	} finally {
		await server.close();
		await rm(home, { recursive: true, force: true });
	}
});

it("terminates a child and detaches output when readiness fails", async () => {
	await withFakeChild(async (child, killCalls, home) => {
		const cwd = "/work";
		const args = ["file"];
		const key = critKey("session", cwd, args);
		const starting = startCrit(key, cwd, args, home, { CRIT_BIN: "/fake/crit" });
		const rejection = assert.rejects(starting, /without a session registry entry/);
		await waitForReadiness(child);
		child.stdout.emit("data", Buffer.from("12345\n"));
		await rejection;
		assert.deepEqual(
			killCalls.filter((call) => call.signal === "SIGTERM"),
			[{ pid: -child.pid, signal: "SIGTERM" }],
		);
		assert.equal(child.stdout.listenerCount("data"), 0);
		assert.equal(child.stderr.listenerCount("data"), 0);
		assert.equal(child.listenerCount("error"), 0);
		assert.equal(child.listenerCount("exit"), 0);
	});
});

it("does not signal an exited child or a reused pid", async () => {
	await withFakeChild(async (child, killCalls, home) => {
		const cwd = "/work";
		const args = ["file"];
		const key = critKey("session", cwd, args);
		const starting = startCrit(key, cwd, args, home, { CRIT_BIN: "/fake/crit" });
		const rejection = assert.rejects(starting, /exited before readiness/);
		await waitForReadiness(child);
		child.pid = process.pid;
		child.emit("exit", 1);
		await rejection;
		assert.equal(killCalls.filter((call) => call.signal === "SIGTERM").length, 0);
		assert.equal(child.killCalls.length, 0);
	});
});

it("bounds readiness output included in a startup error", async () => {
	await withFakeChild(async (child, _killCalls, home) => {
		const cwd = "/work";
		const args = ["file"];
		const key = critKey("session", cwd, args);
		const starting = startCrit(key, cwd, args, home, { CRIT_BIN: "/fake/crit" });
		const failure = starting.then(
			() => {
				throw new Error("expected startup to fail");
			},
			(error: unknown) => error as Error,
		);
		await waitForReadiness(child);
		child.stderr.emit("data", Buffer.from("x".repeat(200_000)));
		child.exitCode = 1;
		child.emit("exit", 1);
		const error = await failure;
		assert.match(error.message, /exited before readiness/);
		assert.ok(error.message.length < 70_000, `error message was ${error.message.length} characters`);
	});
});

it("keeps normal detached startup and logging after readiness", async () => {
	await withFakeChild(async (child, killCalls, home) => {
		const cwd = "/work";
		const args = ["file"];
		const key = critKey("session", cwd, args);
		const server = await fakeServer({
			"/api/health": { body: { api_version: 1, status: "ok" } },
			"/api/session": { body: { session_key: key, cwd } },
		});
		let running: Awaited<ReturnType<typeof startCrit>> | undefined;
		try {
			const starting = startCrit(key, cwd, args, home, { CRIT_BIN: "/fake/crit" });
			await waitForReadiness(child);
			await writeEntry(home, key, daemonEntry(server.port, cwd, args));
			child.stdout.emit("data", Buffer.from(`${server.port}\n`));
			running = await starting;
			const logStream = running.log;
			assert.ok(logStream !== undefined);
			assert.equal(running.child, child as unknown as ChildProcess);
			assert.equal(child.stdout.listenerCount("data"), 1);
			assert.equal(child.stderr.listenerCount("data"), 1);
			child.stdout.emit("data", Buffer.from("daemon output\n"));
			child.stderr.emit("data", Buffer.from("daemon error\n"));
			assert.equal(child.stdout.listenerCount("data"), 1);
			assert.equal(child.stderr.listenerCount("data"), 1);
			const logFinished = once(logStream, "finish");
			child.exitCode = 0;
			child.emit("exit", 0);
			await logFinished;
			const log = await readFile(join(home, ".local", "state", "crit", "sessions", `${key}.log`), "utf8");
			assert.match(log, /daemon output/);
			assert.match(log, /daemon error/);
			assert.equal(killCalls.filter((call) => call.signal === "SIGTERM").length, 0);
		} finally {
			const logStream = running?.log;
			if (logStream !== undefined && !logStream.writableEnded) {
				const logFinished = once(logStream, "finish");
				child.exitCode = 0;
				child.emit("exit", 0);
				await logFinished;
			}
			await server.close();
		}
	});
});
