// pnpm dev: the daemon from source and Vite together. Ctrl-C, or either
// one exiting, stops both. Each runs in its own process group so `go run`
// and the daemon it starts stop together.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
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
