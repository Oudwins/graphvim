import "@graphvim/ui/theme.css";
import "@graphvim/graph/graph.css";
import "@graphvim/inbox/inbox.css";
import "@graphvim/review/review.css";
import "@graphvim/chat/chat.css";
import type { Preview } from "storybook-solidjs-vite";

// The toolbar's theme: "auto" follows the OS, the others set [data-theme] on
// the root, which theme.css reads. `&globals=theme:light` in a URL works too.
const preview: Preview = {
	globalTypes: {
		theme: {
			description: "Colour scheme",
			toolbar: {
				title: "Theme",
				items: ["auto", "light", "dark"],
				dynamicTitle: true,
			},
		},
	},
	initialGlobals: { theme: "auto" },
	parameters: { layout: "fullscreen" },
	decorators: [
		(Story, context) => {
			const theme = context.globals.theme;
			if (theme === "light" || theme === "dark")
				document.documentElement.dataset.theme = theme;
			else delete document.documentElement.dataset.theme;
			return <Story />;
		},
	],
};

export default preview;
