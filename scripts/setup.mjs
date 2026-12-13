#!/usr/bin/env node
// Chooses how the agent reaches its model, the way the /login menu of `npm run dev` does: it
// switches agent/agent.ts's model line and, for a key, readies an empty line for it where eve reads
// it (.env.local, or .env when only that file has the line), opened in Notepad on Windows when the
// folder has no other model access yet:
//
//   npm run setup -- gateway     a Vercel AI Gateway key (the model line the project ships with)
//   npm run setup -- openai      an OpenAI API key
//   npm run setup -- anthropic   an Anthropic API key
//   npm run setup -- chatgpt     your ChatGPT Plus or Pro sign-in on this computer (local only)
//   npm run setup -- reset       agent/agent.ts as shipped, before you deploy or zip the folder
//   npm run setup -- resave      only re-save env files eve can't read (UTF-16, UTF-8 with BOM) as UTF-8
//
// gateway, openai, anthropic and chatgpt re-save such files too and, when /login saved a choice for
// another route or one that skips the key (.eve/provider.json), change it the way eve writes it: to
// the key in the env files or, for gateway without a key, to the folder's Vercel project link when
// it has one. It keeps the env files' other lines byte for byte, leaves a file whose encodings it
// can't tell apart for sure as it is (saying which lines to type again), and never asks for or
// prints a key.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runSetup } from "./local-setup.mjs";

function openInNotepad(file) {
  if (process.platform !== "win32") return false;
  try {
    const child = spawn("notepad.exe", [file], { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

const root = fileURLToPath(new URL("..", import.meta.url));
process.exitCode = runSetup({ root, choice: process.argv[2], openEditor: openInNotepad });
