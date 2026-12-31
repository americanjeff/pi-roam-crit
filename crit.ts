import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, lstatSync, realpathSync, type WriteStream } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export type CritDaemonEntry = {
	pid: number;
	port: number;
	host?: string;
	public_url?: string;
	cwd: string;
	args?: string[];
	branch: string;
	review_path: string;
	started_at: string;
};

export type CritDaemonIdentity = {
	key?: string;
	cwd?: string;
	args?: readonly string[];
};

export type RunningCrit = {
	key: string;
	entry: CritDaemonEntry;
	child?: ChildProcess;
	log?: WriteStream;
};

export function critStateDirs(home: string, env: NodeJS.ProcessEnv = process.env): string[] {
	const dirs = [join(home, ".crit"), join(home, ".local", "state", "crit")];
	if (env.XDG_STATE_HOME && resolve(env.XDG_STATE_HOME) === env.XDG_STATE_HOME)
		dirs.unshift(join(env.XDG_STATE_HOME, "crit"));
	return [...new Set(dirs)];
}

export function primaryCritStateDir(home: string, env: NodeJS.ProcessEnv = process.env): string {
	const xdg =
		env.XDG_STATE_HOME && resolve(env.XDG_STATE_HOME) === env.XDG_STATE_HOME
			? join(env.XDG_STATE_HOME, "crit")
			: join(home, ".local", "state", "crit");
	const legacy = join(home, ".crit");
	const legacyConfig = join(home, ".crit.config.json");
	if (existsSync(xdg) && !existsSync(legacy) && !existsSync(legacyConfig)) return xdg;
	if (existsSync(legacy) || existsSync(legacyConfig)) return legacy;
	return xdg;
}

export function sessionFile(stateDir: string, key: string): string {
	return join(stateDir, "sessions", `${key}.json`);
}

export async function readSessionEntry(stateDir: string, key: string): Promise<CritDaemonEntry | undefined> {
	try {
		return JSON.parse(await readFile(sessionFile(stateDir, key), "utf8")) as CritDaemonEntry;
	} catch {
		return undefined;
	}
}

export async function findSessionEntry(
	key: string,
	home: string,
	env: NodeJS.ProcessEnv = process.env,
): Promise<CritDaemonEntry | undefined> {
	for (const stateDir of critStateDirs(home, env)) {
		const entry = await readSessionEntry(stateDir, key);
		if (entry !== undefined) return entry;
	}
	return undefined;
}

/** Find a live daemon by key using loopback-only health checks. */
export async function findLiveDaemon(
	key: string,
	home: string,
	env: NodeJS.ProcessEnv = process.env,
	identity?: { cwd: string; args: readonly string[] },
): Promise<CritDaemonEntry | undefined> {
	for (const stateDir of critStateDirs(home, env)) {
		const entry = await readSessionEntry(stateDir, key);
		if (entry === undefined) continue;
		const expected = identity === undefined ? { key, cwd: entry.cwd } : { key, ...identity };
		if (await daemonAlive(entry, expected)) return entry;
	}
	return undefined;
}

/** Check daemon health and identity; keyed identities without cwd skip the cwd comparison. */
export async function daemonAlive(entry: CritDaemonEntry, identity: CritDaemonIdentity = {}): Promise<boolean> {
	if (
		!isLoopback(entry.host) ||
		typeof entry.cwd !== "string" ||
		!processExists(entry.pid) ||
		!Number.isInteger(entry.port) ||
		entry.port <= 0
	)
		return false;
	const expected = { ...identity, cwd: identity.cwd ?? (identity.key === undefined ? entry.cwd : undefined) };
	if (!entryMatchesIdentity(entry, expected)) return false;
	try {
		const healthResponse = await fetch(`http://127.0.0.1:${entry.port}/api/health`, {
			signal: AbortSignal.timeout(750),
		});
		if (healthResponse.status !== 200) return false;
		const health: unknown = await healthResponse.json();
		if (!isRecord(health) || health.status !== "ok") return false;
		if (health.api_version !== undefined && health.api_version !== 0 && health.api_version !== 1) return false;
		const legacyApi = health.api_version !== 1;

		const sessionResponse = await fetch(`http://127.0.0.1:${entry.port}/api/session`, {
			signal: AbortSignal.timeout(750),
		});
		if (sessionResponse.status !== 200)
			return legacyApi && (sessionResponse.status === 404 || sessionResponse.status === 405);
		const session: unknown = await sessionResponse.json();
		if (!isRecord(session)) return false;
		if (session.session_key !== undefined && typeof session.session_key !== "string") return false;
		if (session.cwd !== undefined && typeof session.cwd !== "string") return false;
		if (!legacyApi && (typeof session.session_key !== "string" || typeof session.cwd !== "string")) return false;
		if (expected.key !== undefined && session.session_key !== undefined && session.session_key !== expected.key)
			return false;
		if (session.cwd !== undefined) {
			const planDir = planDirFromArgs(identity.args);
			const registryCwdMatches = expected.cwd !== undefined && samePath(session.cwd, expected.cwd);
			const planCwdMatches = planDir !== undefined && samePath(session.cwd, planDir);
			if (!registryCwdMatches && !planCwdMatches && (expected.cwd !== undefined || planDir !== undefined))
				return false;
		}
		return true;
	} catch {
		return false;
	}
}

/** Start Crit without a foreground client and wait for its readiness handshake. */
export async function startCrit(
	key: string,
	cwd: string,
	args: readonly string[],
	home: string,
	env: NodeJS.ProcessEnv = process.env,
	legacyKey?: string,
): Promise<RunningCrit> {
	const identity = { cwd, args };
	const existing = await findLiveDaemon(key, home, env, identity);
	if (existing !== undefined) return { key, entry: existing };
	if (legacyKey !== undefined && legacyKey !== key) {
		const legacy = await findLiveDaemon(legacyKey, home, env, identity);
		if (legacy !== undefined) return { key: legacyKey, entry: legacy };
	}

	for (const stateDir of critStateDirs(home, env)) {
		const registered = await readSessionEntry(stateDir, key);
		if (registered !== undefined && (await daemonAlive(registered, { key })))
			throw new Error(`Crit session ${key} is already registered to a different live daemon`);
	}

	const stateDir = primaryCritStateDir(home, env);
	const sessions = join(stateDir, "sessions");
	await mkdir(sessions, { recursive: true, mode: 0o700 });
	await rm(sessionFile(stateDir, key), { force: true });
	const log = createWriteStream(join(sessions, `${key}.log`), { flags: "w", mode: 0o600 });
	let child: ChildProcess;
	try {
		child = spawn(
			env.CRIT_BIN ?? "crit",
			["_serve", "--no-open", "--quiet", "--host", "127.0.0.1", "--session-key", key, ...args],
			{
				cwd,
				detached: process.platform !== "win32",
				stdio: ["ignore", "pipe", "pipe"],
				env: { ...process.env, ...env, _CRIT_READY_STDOUT: "1" },
			},
		);
	} catch (error) {
		log.end();
		throw error;
	}
	let childExited = false;
	const onStdout = (chunk: Buffer) => log.write(chunk);
	const onStderr = (chunk: Buffer) => log.write(chunk);
	const closeLog = () => {
		child.stdout?.off("data", onStdout);
		child.stderr?.off("data", onStderr);
		log.end();
	};
	child.stdout?.on("data", onStdout);
	child.stderr?.on("data", onStderr);
	child.unref();
	const onChildExit = () => {
		childExited = true;
		closeLog();
	};
	child.once("exit", onChildExit);

	try {
		const entry = await readiness(key, child, stateDir, cwd, args);
		return { key, entry, child, log };
	} catch (error) {
		cleanupFailedStart(child, childExited);
		child.off("exit", onChildExit);
		closeLog();
		throw error;
	}
}

const READINESS_OUTPUT_LIMIT = 64 * 1024;

/** Wait for a numeric stdout line and daemon health, or fail with captured output. */
async function readiness(
	key: string,
	child: ChildProcess,
	stateDir: string,
	cwd: string,
	args: readonly string[],
): Promise<CritDaemonEntry> {
	return new Promise<CritDaemonEntry>((resolveReady, rejectReady) => {
		let stdout = "";
		let stderr = "";
		let settled = false;
		let checking = false;
		const finish = (error?: Error, entry?: CritDaemonEntry) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			child.stdout?.off("data", onStdout);
			child.stderr?.off("data", onStderr);
			// Keep one-shot error/exit listeners after success to preserve ChildProcess error handling.
			if (error !== undefined) {
				child.off("error", onError);
				child.off("exit", onExit);
				const detail = stderr.trim() || stdout.trim();
				rejectReady(new Error(detail ? `${error.message}\n${detail}` : error.message));
			} else if (entry !== undefined) resolveReady(entry);
		};
		function onStdout(chunk: Buffer) {
			if (settled) return;
			stdout = (stdout + chunk.toString("utf8")).slice(-READINESS_OUTPUT_LIMIT);
			if (checking || !stdout.split(/\r?\n/).some((line) => /^\d+$/.test(line))) return;
			checking = true;
			void (async () => {
				const entry = await readSessionEntry(stateDir, key);
				if (settled) return;
				if (entry === undefined) return finish(new Error("Crit started without a session registry entry"));
				const identity = { key, cwd, args };
				if (!entryMatchesIdentity(entry, identity))
					return finish(new Error("Crit started with a mismatched session registry entry"));
				while (!settled && !(await daemonAlive(entry, identity)))
					await new Promise((resolveWait) => setTimeout(resolveWait, 100));
				if (!settled) finish(undefined, entry);
			})()
				.catch((error: unknown) => finish(error instanceof Error ? error : new Error(String(error))))
				.finally(() => {
					checking = false;
				});
		}
		function onStderr(chunk: Buffer) {
			if (settled) return;
			stderr = (stderr + chunk.toString("utf8")).slice(-READINESS_OUTPUT_LIMIT);
		}
		function onError(error: Error) {
			finish(error);
		}
		function onExit(code: number | null) {
			child.off("error", onError);
			finish(new Error(`Crit exited before readiness (code ${code ?? "unknown"})`));
		}
		const timer = setTimeout(() => finish(new Error("Crit did not become ready within 20 seconds")), 20_000);
		child.stdout?.on("data", onStdout);
		child.stderr?.on("data", onStderr);
		child.once("error", onError);
		child.once("exit", onExit);
	});
}

export async function signalRoundComplete(entry: CritDaemonEntry): Promise<void> {
	if (!isLoopback(entry.host)) throw new Error("Crit daemon is not on loopback");
	const response = await fetch(`http://127.0.0.1:${entry.port}/api/round-complete`, {
		method: "POST",
		signal: AbortSignal.timeout(3_000),
	});
	if (!response.ok) throw new Error(`Crit round-complete returned HTTP ${response.status}`);
}

/** Stop a daemon through Crit's CLI-only shutdown endpoint. */
export async function stopCrit(entry: CritDaemonEntry): Promise<void> {
	if (!isLoopback(entry.host)) throw new Error("Crit daemon is not on loopback");
	try {
		const response = await fetch(`http://127.0.0.1:${entry.port}/api/shutdown?pid=${entry.pid}`, {
			method: "POST",
			signal: AbortSignal.timeout(3_000),
		});
		if (response.ok) return;
	} catch {}
	throw new Error(`Crit daemon ${entry.pid} did not answer shutdown`);
}

export async function reviewRound(reviewPath: string): Promise<number> {
	const path = reviewPath.endsWith(".json") ? reviewPath : join(reviewPath, "review.json");
	try {
		const value = JSON.parse(await readFile(path, "utf8")) as { review_round?: unknown };
		return typeof value.review_round === "number" ? value.review_round : 0;
	} catch {
		return 0;
	}
}

export function critKey(session: string, cwd: string, args: readonly string[]): string {
	return hashCritKey(session, identityPath(cwd), args);
}

/** Legacy key without cwd; use only after cwd and args match the live daemon. */
export function legacyCritKey(session: string, args: readonly string[]): string {
	return hashCritKey(session, undefined, args);
}

function hashCritKey(session: string, cwd: string | undefined, args: readonly string[]): string {
	const hash = createHash("sha256").update(session).update("\0");
	if (cwd !== undefined) hash.update(cwd).update("\0");
	hash.update(JSON.stringify(args));
	return hash.digest("hex").slice(0, 12);
}

function identityPath(path: string): string {
	try {
		return canonicalPath(resolve(path));
	} catch {
		return resolve(path);
	}
}

function samePath(left: string, right: string): boolean {
	return identityPath(left) === identityPath(right);
}

function sameArgs(left: readonly string[], right: readonly string[]): boolean {
	return left.length === right.length && left.every((arg, index) => arg === right[index]);
}

function planDirFromArgs(args: readonly string[] | undefined): string | undefined {
	if (args === undefined) return undefined;
	const index = args.indexOf("--plan-dir");
	return index === -1 ? undefined : args[index + 1];
}

const CRIT_VALUE_OPTIONS = new Set([
	"--base-branch",
	"--live-origin",
	"--preview-file",
	"--plan-dir",
	"--name",
	"--pr",
	"--mr",
	"--range",
	"--scope",
]);

/** Convert daemon args to Crit's registry identity format: file targets or a live/preview mode. */
function critSessionArgs(args: readonly string[]): string[] {
	if (args[0] === "--live-origin" && args.length === 2) return ["live", args[1]];
	if (args[0] === "--preview-file" && args.length === 2) return ["preview", args[1]];
	const positional: string[] = [];
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === "--") {
			positional.push(...args.slice(index + 1));
			break;
		}
		if (CRIT_VALUE_OPTIONS.has(arg)) {
			index++;
			continue;
		}
		positional.push(arg);
	}
	return positional;
}

function entryMatchesIdentity(entry: CritDaemonEntry, identity: CritDaemonIdentity): boolean {
	if (typeof entry.cwd !== "string") return false;
	if (identity.cwd !== undefined && !samePath(entry.cwd, identity.cwd)) return false;
	if (identity.args === undefined || entry.args === undefined) return true;
	if (!Array.isArray(entry.args) || !entry.args.every((arg) => typeof arg === "string")) return false;
	return sameArgs(entry.args, identity.args) || sameArgs(entry.args, critSessionArgs(identity.args));
}

function processExists(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

function cleanupFailedStart(child: ChildProcess, exitObserved: boolean): void {
	const exited =
		exitObserved ||
		(child.exitCode !== null && child.exitCode !== undefined) ||
		(child.signalCode !== null && child.signalCode !== undefined);
	const pid = child.pid;
	if (pid === undefined || !Number.isInteger(pid) || pid <= 0 || exited) return;
	if (process.platform !== "win32") {
		try {
			process.kill(-pid, "SIGTERM");
		} catch {
			// Do not retry with child.pid: it may have been reused after the child exited.
		}
		return;
	}
	try {
		child.kill("SIGTERM");
	} catch {
		return;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a registry host is missing, empty, or a loopback address allowed for upstream access. */
export function isLoopback(host: string | undefined): boolean {
	return host === undefined || host === "" || host === "127.0.0.1" || host === "localhost" || host === "::1";
}

/** Whether path lexically escapes root, before symlink resolution. */
export function pathEscapes(root: string, path: string): boolean {
	const rel = relative(root, path);
	return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

function isMissing(error: unknown): boolean {
	return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** Resolve existing symlinks, rejecting unresolvable entries and appending missing components. */
function canonicalPath(path: string): string {
	const suffix: string[] = [];
	let current = path;
	while (true) {
		try {
			return join(realpathSync(current), ...suffix);
		} catch (error) {
			if (!isMissing(error)) throw error;
			let exists = true;
			try {
				lstatSync(current);
			} catch (lstatError) {
				if (!isMissing(lstatError)) throw lstatError;
				exists = false;
			}
			if (exists) throw error;
			const parent = dirname(current);
			if (parent === current) throw error;
			suffix.unshift(basename(current));
			current = parent;
		}
	}
}

function containmentError(path: string, cause?: unknown): Error {
	return new Error(`Crit path escapes the session folder: ${path}`, cause === undefined ? undefined : { cause });
}

/** Resolve path relative to cwd and reject lexical or symlink escapes from that root. */
export function containedPath(cwd: string, path: string): string {
	const resolved = resolve(cwd, path);
	if (pathEscapes(cwd, resolved)) throw containmentError(path);
	let root: string;
	let canonical: string;
	try {
		root = canonicalPath(resolve(cwd));
		canonical = canonicalPath(resolved);
	} catch (error) {
		throw containmentError(path, error);
	}
	if (pathEscapes(root, canonical)) throw containmentError(path);
	return canonical;
}
