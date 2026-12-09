import { configureFiles } from "@graphvim/review";
import { configureKeys } from "@graphvim/vim";
import * as api from "./api/client.ts";
import { DEFAULT_KEYS, PAGES } from "./keys.ts";

// The settings a config file may have. The daemon reads and checks "inbox"
// (see GET /api/inbox) and "agents" (the chat's harnesses).
const SETTINGS = ["keys", "files", "repos", "inbox", "agents"];

// What the config file sets: the keys every page runs, and the rules for
// each PR's files, as the daemon read it when the app started (a reload
// reads it again).
export const config = api
	.config()
	.catch((err: unknown) => ({
		path: "/api/config",
		error: err instanceof Error ? err.message : String(err),
	}))
	.then((answer) => ({
		keys: configureKeys(DEFAULT_KEYS, PAGES, answer, SETTINGS),
		files: configureFiles(answer),
	}));

export type Config = Awaited<typeof config>;
