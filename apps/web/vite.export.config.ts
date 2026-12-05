import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

// The script and styles of an exported review: one JS file and one CSS file
// with only the review surface and static engines in them. The app fetches
// both at download time and inlines them into the saved page.
export default defineConfig({
	plugins: [solid()],
	publicDir: false,
	define: { "process.env.NODE_ENV": JSON.stringify("production") },
	build: {
		outDir: "../server/internal/assets/dist/export",
		emptyOutDir: true,
		lib: {
			entry: "src/export/page.tsx",
			formats: ["iife"],
			name: "graphvimExport",
			fileName: () => "review.js",
			cssFileName: "review",
		},
	},
});
