#!/usr/bin/env node
// Runs before `npm run dev`, `npm run eval`, `npm run deploy`, `npm test` and `npm run typecheck`
// (the "pre" scripts in package.json) and turns the usual first-run problems into a plain message:
// no `npm install` yet in this folder (otherwise "'eve' is not recognized"), an old Node.js,
// a .env file eve can't read, before the evals a folder with no model access (otherwise every
// eval fails at its first model call), and before a deploy an agent.ts still switched to a
// local model connection. It prints setting names, never their values.
//
//   node scripts/preflight.mjs dev|eval|deploy|packages

import { fileURLToPath } from "node:url";
import { runPreflight } from "./local-setup.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
process.exitCode = runPreflight({ root, mode: process.argv[2] ?? "packages" });
