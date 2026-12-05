import { createRootRoute, Outlet } from "@tanstack/solid-router";
import { keys } from "../keys.ts";

// The router shows a page once its loaders are done, so the config file's
// keys are in before any page handles a key. The file is read once, when
// the app starts; its read runs alongside the page's own code loading.
export const Route = createRootRoute({
	component: Outlet,
	loader: () => keys,
	staleTime: Number.POSITIVE_INFINITY,
});
