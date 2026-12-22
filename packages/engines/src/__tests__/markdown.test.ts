import { describe, expect, it } from "vitest";
import { markdown } from "../core/markdown";

describe("markdown", () => {
	it("escapes raw HTML blocks", async () => {
		const html = await markdown({
			text: 'intro\n\n<div onclick="x">evil</div>\n\noutro',
		});
		expect(html).not.toContain("<div");
		expect(html).toContain("&lt;div");
	});

	it("escapes inline script tags", async () => {
		const html = await markdown({
			text: "hello <script>alert('xss')</script> world",
		});
		expect(html).not.toContain("<script>");
		expect(html).toContain("&lt;script&gt;");
	});

	it("puts a raw HTML block in a paragraph and keeps inline HTML inline", async () => {
		expect(
			await markdown({ text: 'a\n\n<img src=x onerror="alert(1)">\n\nb' }),
		).toBe(
			"<p>a</p>\n<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p>\n<p>b</p>\n",
		);
		expect(await markdown({ text: "hi <b>x</b> there" })).toBe(
			"<p>hi &lt;b&gt;x&lt;/b&gt; there</p>\n",
		);
	});

	it("shows an image as an image, and one with a video's URL as a video", async () => {
		expect(await markdown({ text: "![a](https://x/a.png?of=b.mp4)" })).toBe(
			'<p><img src="https://x/a.png?of=b.mp4" alt="a"></p>\n',
		);
		expect(await markdown({ text: '![a "b"](</m/a".MP4?x=1&amp;y=2>)' })).toBe(
			'<p><video controls preload="metadata" src="/m/a%22.MP4?x=1&amp;y=2" aria-label="a &quot;b&quot;"></video></p>\n',
		);
	});

	it("highlights a fenced block in a known language, also inside a list", async () => {
		const html = await markdown({
			text: '- x\n\n  ```ts\n  const a = "<b>";\n  ```',
		});
		expect(html).toMatch(/<pre><code><span style="--shiki-light:#[0-9A-F]+/i);
		expect(html).toContain("&lt;b&gt;");
		expect(html).not.toContain("<b>");
	});

	it("leaves a fenced block in an unknown or no language as escaped text", async () => {
		expect(await markdown({ text: "```xyzlang\na<b\n```" })).toBe(
			'<pre><code class="language-xyzlang">a&lt;b\n</code></pre>\n',
		);
		expect(await markdown({ text: "```\na<b\n```" })).toBe(
			"<pre><code>a&lt;b\n</code></pre>\n",
		);
	});

	it("renders ordinary markdown", async () => {
		const html = await markdown({ text: "**bold** and _italic_" });
		expect(html).toContain("<strong>bold</strong>");
		expect(html).toContain("<em>italic</em>");
	});
});
