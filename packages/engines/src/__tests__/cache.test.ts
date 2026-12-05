import { describe, expect, it } from "vitest";
import { makeCached } from "../cache";
import { createInlineEngines, createWorkerEngines } from "../live";
import type { WorkerRequest } from "../types";

describe("cached engines", () => {
	it("keeps inputs apart whose 32-bit FNV hashes are equal", async () => {
		const live = createInlineEngines();
		expect(await live.markdown({ text: "costarring" })).toBe(
			"<p>costarring</p>\n",
		);
		expect(await live.markdown({ text: "liquid" })).toBe("<p>liquid</p>\n");
	});

	it("asks once per input", async () => {
		let calls = 0;
		const engines = makeCached(async () => {
			calls++;
			return "<p>x</p>" as never;
		});
		await engines.markdown({ text: "x" });
		await engines.markdown({ text: "x" });
		expect(calls).toBe(1);
	});

	it("asks again after a call failed", async () => {
		let calls = 0;
		const engines = makeCached(async () => {
			calls++;
			if (calls === 1) throw new Error("chunk failed to load");
			return "<p>x</p>" as never;
		});
		await expect(engines.markdown({ text: "x" })).rejects.toThrow("chunk");
		expect(await engines.markdown({ text: "x" })).toBe("<p>x</p>");
		expect(calls).toBe(2);
	});
});

// A worker that never answers, so calls stay pending until it fails.
class SilentWorker extends EventTarget {
	posted: WorkerRequest[] = [];
	terminated = false;
	postMessage(data: WorkerRequest) {
		this.posted.push(data);
	}
	terminate() {
		this.terminated = true;
	}
}

describe("worker engines", () => {
	for (const type of ["error", "messageerror"])
		it(`fails every waiting and later call on ${type}`, async () => {
			const worker = new SilentWorker();
			const engines = createWorkerEngines({
				worker: worker as unknown as Worker,
			});
			const a = engines.markdown({ text: "a" });
			const b = engines.highlight({ path: "x.ts", text: "b" });
			expect(worker.posted).toHaveLength(2);
			worker.dispatchEvent(new Event(type));
			await expect(a).rejects.toThrow(type);
			await expect(b).rejects.toThrow(type);
			await expect(engines.markdown({ text: "c" })).rejects.toThrow(type);
			expect(worker.posted).toHaveLength(2);
			expect(worker.terminated).toBe(true);
		});

	it("answers from the worker's messages", async () => {
		const worker = new SilentWorker();
		const engines = createWorkerEngines({
			worker: worker as unknown as Worker,
		});
		const a = engines.markdown({ text: "a" });
		worker.dispatchEvent(
			new MessageEvent("message", { data: { id: 0, result: "<p>a</p>" } }),
		);
		expect(await a).toBe("<p>a</p>");
	});
});
