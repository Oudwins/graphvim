import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

// Storybook reads this file. The Solid 2 plugin has to be here: without a
// plugin named "solid" the framework preset adds the Solid 1 compiler.
export default defineConfig({ plugins: [solid()] });
