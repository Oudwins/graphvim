import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { defineConfig, type ProxyOptions } from "vite";

const daemon = `http://${process.env.GRAPHVIM_ADDR || "127.0.0.1:4222"}`;

// The daemon only accepts writes whose Origin is its own, so proxied
// requests present themselves as coming from it.
const proxy: ProxyOptions = {
	target: daemon,
	changeOrigin: true,
	configure: (server) =>
		server.on("proxyReq", (req) => {
			if (req.getHeader("origin")) req.setHeader("origin", daemon);
		}),
};

export default defineConfig({
	plugins: [
		tanstackRouter({ target: "solid", autoCodeSplitting: true }),
		tailwindcss(),
		// Solid's Chrome performance tracks record every computation of every
		// row, which holds up a page of thousands of diff rows for seconds.
		solid({ performanceTracks: false }),
	],
	// The engines worker loads highlighter languages on demand.
	worker: { format: "es" },
	// /export serves the export bundle from the daemon's build.
	server: { proxy: { "/api": proxy, "/export": proxy } },
	build: {
		// Go embeds only files inside its own module. The export bundle is
		// built after this into dist/export (vite.export.config.ts).
		outDir: "../server/internal/assets/dist",
		emptyOutDir: true,
	},
});
