// The sandbox an html block's markup runs in: a srcdoc frame with no
// network and an opaque origin, the page's theme, and a small script ahead
// of the author's that reports the content's height and hands back the
// keys that leave the frame.

// Nothing but inline scripts and styles, and data: or blob: images and
// fonts. It comes first in the frame, so markup after it can only add
// restrictions.
export const FRAME_CSP =
	"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:";

// The only sandbox flag: scripts run, but the frame gets no origin of its
// own (no allow-same-origin), no popups, forms, modals or navigation.
export const FRAME_SANDBOX = "allow-scripts";

// The height a frame that follows its content may take: at least 80 px and
// at most 70% of the window.
export const MIN_HEIGHT = 80;
export const clampHeight = (value: number, viewport: number) =>
	Math.round(Math.min(Math.max(value, MIN_HEIGHT), viewport * 0.7));

// The theme's custom properties (every --gv-* the page's style sheets set
// on the root) with their values, and the colour scheme in use, as one CSS
// rule for the frame's root. Values stay as written (light-dark(...)
// resolves inside the frame against the scheme given here).
export function themeCss(doc: Document = document) {
	const root = doc.documentElement;
	const style = getComputedStyle(root);
	const names = new Set<string>();
	const declared = (decl: CSSStyleDeclaration) => {
		for (let i = 0; i < decl.length; i++) {
			const name = decl.item(i);
			if (name.startsWith("--gv-")) names.add(name);
		}
	};
	const collect = (rules: CSSRuleList) => {
		for (const rule of rules) {
			if ("style" in rule && rule.style instanceof CSSStyleDeclaration)
				declared(rule.style);
			if ("cssRules" in rule && rule.cssRules instanceof CSSRuleList)
				collect(rule.cssRules);
		}
	};
	for (const sheet of doc.styleSheets) {
		try {
			collect(sheet.cssRules);
		} catch {
			// A sheet from another origin cannot be read.
		}
	}
	declared(root.style);
	const set = style.getPropertyValue("color-scheme").trim();
	const scheme =
		set === "light" || set === "dark"
			? set
			: matchMedia("(prefers-color-scheme: dark)").matches
				? "dark"
				: "light";
	const props = [...names]
		.sort()
		.map((name) => [name, style.getPropertyValue(name).trim()] as const)
		.filter(([, value]) => value)
		.map(([name, value]) => `${name}: ${value};`);
	return `:root { ${[...props, `color-scheme: ${scheme};`].join(" ")} }`;
}

// Kept out of a style or script element's text: a closing tag would end it
// early.
const inline = (text: string, tag: string) =>
	text.replace(new RegExp(`</(${tag})`, "gi"), "<\\/$1");

// Runs in the frame before the author's markup. `keys` are the key names
// (as the vim package writes them, "Ctrl-h") the frame hands back to the
// page instead of acting on them.
const bootstrap = (keys: readonly string[]) => `(() => {
	const keys = new Set(${JSON.stringify(keys)});
	const post = (message) => parent.postMessage(message, "*");
	const theme = document.getElementById("gv-theme");
	const root = document.documentElement;
	new ResizeObserver(() =>
		post({ gv: "height", value: Math.ceil(root.getBoundingClientRect().height) }),
	).observe(root);
	addEventListener("message", (event) => {
		const data = event.data;
		if (event.source === parent && data && data.gv === "theme" && typeof data.css === "string")
			theme.textContent = data.css;
	});
	const name = (event) => {
		const key = event.key === " " ? "Space" : event.key;
		const mods = [];
		if (event.ctrlKey) mods.push("Ctrl");
		if (event.altKey) mods.push("Alt");
		if (event.shiftKey && key.length > 1) mods.push("Shift");
		if (event.metaKey) mods.push("Meta");
		return mods.length ? mods.join("-") + "-" + key : key;
	};
	addEventListener("keydown", (event) => {
		const key = name(event);
		if (!keys.has(key)) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		post({ gv: "key", key });
	}, true);
})();`;

// The whole document of the frame.
export const frameDocument = (
	html: string,
	theme: string,
	keys: readonly string[],
) =>
	`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}"><meta charset="utf-8"><style id="gv-theme">${inline(theme, "style")}</style><style>body { margin: 0; font: 14px/1.5 var(--gv-sans); color: var(--gv-fg); background: transparent; }</style><script>${inline(bootstrap(keys), "script")}</script></head><body>${html}</body></html>`;

// What a frame may tell the page, read from a message; anything else is
// undefined.
export function frameMessage(data: unknown) {
	if (typeof data !== "object" || data === null || !("gv" in data))
		return undefined;
	if (
		data.gv === "height" &&
		"value" in data &&
		typeof data.value === "number" &&
		Number.isFinite(data.value)
	)
		return { kind: "height", value: data.value } as const;
	if (data.gv === "key" && "key" in data && typeof data.key === "string")
		return { kind: "key", key: data.key } as const;
	return undefined;
}
