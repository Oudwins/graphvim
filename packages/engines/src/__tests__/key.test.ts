import { describe, expect, it } from "vitest";
import { input, key } from "../key";

describe("engine keys", () => {
	it("keeps apart inputs whose parts hold the separator between them", () => {
		const a = { path: "a\u0000b", signature: "c", previous: "" };
		const b = { path: "a", signature: "b\u0000c", previous: "" };
		expect(input("signature", a)).not.toBe(input("signature", b));
		expect(key("signature", a)).not.toBe(key("signature", b));
		const c = { path: "a\u0000b", text: "c" };
		const d = { path: "a", text: "b\u0000c" };
		expect(input("highlight", c)).not.toBe(input("highlight", d));
		expect(key("highlight", c)).not.toBe(key("highlight", d));
	});
});
