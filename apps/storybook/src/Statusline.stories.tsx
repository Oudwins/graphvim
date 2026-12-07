import { Statusline } from "@graphvim/ui";
import { createEngine } from "@graphvim/vim";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

const meta = {
	title: "ui/Statusline",
	render: () => {
		const engine = createEngine({ root: document.body });
		return <Statusline engine={engine} />;
	},
} satisfies Meta;

export default meta;

export const Default: StoryObj<typeof meta> = {};
