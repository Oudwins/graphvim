// pnpm dev: the daemon from source and Vite together. Ctrl-C, or either
// one exiting, stops both. Each runs in its own process group so `go run`
// and the daemon it starts stop together.
import { execFileSync, spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const daemonAddr = process.env.GRAPHVIM_ADDR || "127.0.0.1:4222";

// lsof exits 1 when nothing matches.
const lsof = (args) => {
	try {
		return execFileSync("lsof", args, { encoding: "utf8" });
	} catch {
		return "";
	}
};
const listeners = (port) =>
	lsof(["-t", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN"]).split("\n").filter(Boolean).map(Number);
const cwdOf = (pid) =>
	lsof(["-a", "-p", String(pid), "-d", "cwd", "-Fn"])
		.split("\n")
		.find((line) => line.startsWith("n"))
		?.slice(1);

const isGraphvimDaemon = async () => {
	try {
		const res = await fetch(`http://${daemonAddr}/api/health`, { signal: AbortSignal.timeout(1000) });
		return (await res.json()).name === "graphvim";
	} catch {
		return false;
	}
};

// A dev run that died without its cleanup (closed terminal, kill -9) leaves
// its daemon or Vite holding the port. Stop whatever on port is ours; refuse
// to start over anything else.
const freePort = async (port, ours) => {
	const pids = listeners(port);
	for (const pid of pids) {
		const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).trim();
		if (!(await ours(pid))) throw new Error(`port ${port} is in use by pid ${pid}: ${command}`);
		console.log(`dev: stopping stale pid ${pid} on :${port} (${command})`);
		process.kill(pid, "SIGTERM");
	}
	for (let waited = 0; listeners(port).length > 0; waited += 100) {
		if (waited === 6000) for (const pid of listeners(port)) process.kill(pid, "SIGKILL");
		if (waited > 8000) throw new Error(`port ${port} is still in use`);
		await sleep(100);
	}
};

try {
	await freePort(daemonAddr.split(":").pop(), isGraphvimDaemon);
	await freePort(4333, (pid) => cwdOf(pid) === `${root}apps/web`);
} catch (error) {
	console.error(`dev: ${error.message}`);
	process.exit(1);
}

const children = [
	spawn("go", ["run", ".", "serve"], {
		cwd: `${root}apps/server`,
		stdio: "inherit",
		detached: true,
	}),
	spawn("pnpm", ["--filter", "@graphvim/web", "dev"], {
		cwd: root,
		stdio: "inherit",
		detached: true,
	}),
];

let stopping = false;
const stop = (code) => {
	if (stopping) return;
	stopping = true;
	process.exitCode = code;
	for (const child of children) {
		try {
			process.kill(-child.pid, "SIGTERM");
		} catch {
			// already gone
		}
	}
};

for (const child of children) {
	child.on("exit", (code) => stop(code ?? 1));
	child.on("error", (error) => {
		console.error(error.message);
		stop(1);
	});
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
// Closing the terminal: the detached children never see its hangup.
process.on("SIGHUP", () => stop(0));
