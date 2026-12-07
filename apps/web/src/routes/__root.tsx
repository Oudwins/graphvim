import { createRootRoute, Outlet } from "@tanstack/solid-router";
import { config } from "../config.ts";

// The router shows a page once its loaders are done, so the config file's
// keys and file rules are in before any page handles a key or shows a diff.
// The file is read once, when the app starts; its read runs alongside the
// page's own code loading.
export const Route = createRootRoute({
	component: Outlet,
	loader: () => config,
	staleTime: Number.POSITIVE_INFINITY,
});
