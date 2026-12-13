// The checks that run before `npm run dev`, `npm run eval`, `npm run deploy` and `npm test`, and `npm run setup`.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  GATEWAY_MODEL,
  addKeyLine,
  decodeEnvFile,
  describeModelAccess,
  emptyKeyAdvice,
  inspectEnv,
  missingPackages,
  readAgentModel,
  readEnvBytes,
  removeEnvValues,
  runPreflight,
  runSetup,
  setAgentModel,
} from "../scripts/local-setup.mjs";

const SECRET = "test-gateway-value-that-must-never-be-printed";

/** An agent.ts shaped like the project's, with the given imports above it and the given model value. */
const agentWith = (imports, model) =>
  `${imports}import { defineAgent } from "eve";\n\nexport default defineAgent({\n  // The line the project ships with.\n  model: ${model},\n  reasoning: "medium",\n  defaultTools: false,\n});\n`;
const SHIPPED = agentWith("", `"${GATEWAY_MODEL}"`);
// What eve 1.10's /login (and `eve set model`) leave in that file, one switch after another,
// copied byte for byte from runs of eve: an import at the top, blank lines where one was removed.
const EVE_CHATGPT = agentWith('import { chatgpt } from "eve/models/openai";\n', 'chatgpt("gpt-6-luna-fast")');
const EVE_OPENAI = agentWith('import { openai } from "eve/models/openai";\n\n', 'openai("gpt-6-luna-fast")');
const EVE_ANTHROPIC = agentWith('import { anthropic } from "eve/models/anthropic";\n\n\n', 'anthropic("model-id")');
const EVE_BACK = agentWith("\n\n\n", `"${GATEWAY_MODEL}"`);
const HAND_WRITTEN = agentWith("", 'process.env.MODEL ?? "openai/gpt-6-luna-fast"');

/** A project folder like a fresh unzip, optionally with packages "installed". */
function project({ installed = false, files = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "local setup test (1) "));
  const pkg = { dependencies: { "@vercel/connect": "2.9.2", eve: "^1.10.0", zod: "4.6.7" }, devDependencies: { typescript: "7.0.2" } };
  writeFileSync(join(root, "package.json"), JSON.stringify(pkg));
  if (installed) {
    for (const name of ["@vercel/connect", "eve", "zod", "typescript"]) {
      mkdirSync(join(root, "node_modules", ...name.split("/")), { recursive: true });
      const meta = name === "eve" ? { version: "1.10.0", engines: { node: ">=24" } } : { version: "1.0.0" };
      writeFileSync(join(root, "node_modules", ...name.split("/"), "package.json"), JSON.stringify(meta));
    }
    mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(root, "node_modules", ".bin", "eve"), "");
  }
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), typeof content === "object" && !Buffer.isBuffer(content) ? JSON.stringify(content) : content);
  }
  return root;
}

function within(options, check) {
  const root = project(options);
  try {
    check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function run(root, mode, { env = {}, nodeVersion = "24.11.1" } = {}) {
  const out = [];
  const code = runPreflight({ root, mode, env, nodeVersion, print: (line) => out.push(line), printError: (line) => out.push(line) });
  return { code, text: out.join("\n") };
}

function setup(root, choice, { env = {} } = {}) {
  const out = [];
  const opened = [];
  const code = runSetup({ root, choice, env, print: (line) => out.push(line), openEditor: (file) => opened.push(file) > 0 });
  return { code, text: out.join("\n"), opened };
}

const read = (root, file) => readFileSync(join(root, file), "utf8");

test("a fresh unzip without npm install stops with the command to run, instead of \"'eve' is not recognized\"", () => {
  within({}, (root) => {
    assert.deepEqual(missingPackages(root).missing, ["@vercel/connect", "eve", "zod"]);
    for (const mode of ["dev", "eval", "deploy", "packages"]) {
      const { code, text } = run(root, mode);
      assert.equal(code, 1, mode);
      assert.match(text, /eve command doesn't exist here/);
      assert.match(text, /^\s+npm install$/m);
    }
  });
});

test("an install without the eve command is still reported as not installed", () => {
  within({ installed: true, files: { ".env": `AI_GATEWAY_API_KEY=${SECRET}\n` } }, (root) => {
    rmSync(join(root, "node_modules", ".bin", "eve"));
    assert.deepEqual(missingPackages(root).missing, ["the eve command"]);
    assert.equal(run(root, "eval").code, 1);
  });
});

test("Node.js older than eve's minimum stops with the version needed", () => {
  within({ installed: true }, (root) => {
    const { code, text } = run(root, "packages", { nodeVersion: "20.11.0" });
    assert.equal(code, 1);
    assert.match(text, /needs Node\.js 24 or newer, and this terminal has Node\.js 20\.11\.0/);
  });
});

test("evals in a folder with no model access stop before every eval fails; a dev server still starts and offers /login", () => {
  within({ installed: true, files: { "agent/agent.ts": SHIPPED } }, (root) => {
    const { code, text } = run(root, "eval");
    assert.equal(code, 1);
    assert.match(text, /no model access, so every eval would fail at its first model call \("AI Gateway received no credentials"\)/);
    for (const command of ["npm run dev", "npm run setup -- gateway", "npm run setup -- openai", "npm run setup -- anthropic", "npm run setup -- chatgpt"]) {
      assert.match(text, new RegExp(`^\\s+${command}\\b`, "m"), command);
    }
  });
  within({ installed: true, files: { "agent/agent.ts": SHIPPED } }, (root) => {
    const { code, text } = run(root, "dev");
    assert.equal(code, 0);
    assert.match(text, /warning: This folder has no model access yet\. When eve starts, it connects by itself if it can, or opens \/login: pick whatever you have \(Vercel Account, Vercel AI Gateway API Key, ChatGPT Subscription, OpenAI API Key or Anthropic API Key\)/);
  });
});

test("whatever a reviewer picks in /login counts: eve's five choices, as eve 1.10 saves them", () => {
  const cases = [
    // What lives in this computer's credential store (a sign-in, a pasted key) is reported as not checked.
    ["Vercel Account", { "agent/agent.ts": SHIPPED, ".eve/provider.json": { selected: "vercel", teamId: "team_test", teamName: "test" } }, /model access: AI Gateway through the Vercel Account chosen with \/login \(not checked here\)\)/],
    ["Vercel AI Gateway API Key, pasted", { "agent/agent.ts": SHIPPED, ".eve/provider.json": { selected: "ai-gateway-key", keySource: "secret" } }, /model access: AI Gateway key saved with \/login \(not checked here\)\)/],
    ["Vercel AI Gateway API Key, from .env.local", { "agent/agent.ts": SHIPPED, ".eve/provider.json": { selected: "ai-gateway-key", keySource: "environment" }, ".env.local": `AI_GATEWAY_API_KEY=${SECRET}\n` }, /model access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\.local\)\)/],
    ["ChatGPT Subscription", { "agent/agent.ts": EVE_CHATGPT, ".eve/provider.json": { selected: "chatgpt" } }, /model access: ChatGPT sign-in on this computer \(agent\/agent\.ts uses chatgpt\(\); the sign-in isn't checked here\)\)/],
    ["OpenAI API Key, pasted", { "agent/agent.ts": EVE_OPENAI, ".eve/provider.json": { selected: "openai", keySource: "secret" } }, /model access: OpenAI API key saved with \/login \(not checked here\)\)/],
    ["OpenAI API Key, found in .env.local", { "agent/agent.ts": EVE_OPENAI, ".eve/provider.json": { selected: "openai", keySource: "environment" }, ".env.local": `OPENAI_API_KEY=${SECRET}\n` }, /model access: OpenAI API key \(OPENAI_API_KEY in \.env\.local\)\)/],
    ["Anthropic API Key, pasted", { "agent/agent.ts": EVE_ANTHROPIC, ".eve/provider.json": { selected: "anthropic", keySource: "secret" } }, /model access: Anthropic API key saved with \/login \(not checked here\)\)/],
  ];
  for (const [choice, files, summary] of cases) {
    within({ installed: true, files }, (root) => {
      const { code, text } = run(root, "eval");
      assert.equal(code, 0, choice);
      assert.match(text, summary, choice);
      assert.doesNotMatch(text, /warning/, choice);
      assert.ok(!text.includes(SECRET), choice);
    });
  }
});

test("openai() or anthropic() without a key: the evals stop only when no key saved with /login could be used", () => {
  // No /login choice in this folder: eve also looks for a key saved with /login on this computer, which this check can't see.
  within({ installed: true, files: { "agent/agent.ts": EVE_OPENAI } }, (root) => {
    const { code, text } = run(root, "eval");
    assert.equal(code, 0);
    assert.match(text, /warning: agent\/agent\.ts uses openai\(\), which needs OPENAI_API_KEY\. Neither the terminal nor the env files set it: npm run setup -- openai adds it to \.env\.local\. Unless one was saved with \/login on this computer/);
  });
  // A /login choice that reads the key from the environment only.
  within({ installed: true, files: { "agent/agent.ts": EVE_OPENAI, ".eve/provider.json": { selected: "openai", keySource: "environment" } } }, (root) => {
    const { code, text } = run(root, "eval");
    assert.equal(code, 1);
    assert.match(text, /no model access, so every eval would fail at its first model call\./);
    assert.doesNotMatch(text, /AI Gateway received no credentials/);
  });
  within({ installed: true, files: { "agent/agent.ts": EVE_ANTHROPIC } }, (root) => {
    const { code, text } = run(root, "dev");
    assert.equal(code, 0);
    assert.match(text, /warning: agent\/agent\.ts uses anthropic\(\), which needs ANTHROPIC_API_KEY.* Or type \/login in the chat and pick what you have\./);
  });
});

test("with agent.ts on AI Gateway, keys and /login choices for another route are pointed out, never printed", () => {
  const files = { "agent/agent.ts": SHIPPED, ".env": `OPENAI_API_KEY=${SECRET}\n`, ".eve/provider.json": { selected: "chatgpt" } };
  within({ installed: true, files }, (root) => {
    const { code, text } = run(root, "eval");
    assert.equal(code, 1);
    assert.match(text, /OPENAI_API_KEY \(\.env\) is for openai\(\), but agent\/agent\.ts calls AI Gateway\. npm run setup -- openai switches it\./);
    assert.match(text, /This folder's \/login choice is ChatGPT Subscription, but agent\/agent\.ts calls AI Gateway again\. npm run setup -- chatgpt switches it back\./);
    assert.ok(!text.includes(SECRET));
  });
});

test("AI Gateway access that counts: a key, VERCEL_OIDC_TOKEN, a Vercel CLI login, a project link", () => {
  within({ installed: true, files: { ".env": `AI_GATEWAY_API_KEY=${SECRET}\n` } }, (root) => {
    const { code, text } = run(root, "eval");
    assert.equal(code, 0);
    assert.match(text, /model access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\)/);
    assert.doesNotMatch(text, /warning/);
    assert.ok(!text.includes(SECRET));
  });
  within({ installed: true, files: { ".env.local": `VERCEL_OIDC_TOKEN=${SECRET}\n` } }, (root) => {
    assert.match(run(root, "eval").text, /model access: AI Gateway through VERCEL_OIDC_TOKEN \(\.env\.local\)/);
  });
  within({ installed: true, files: { ".eve/provider.json": { selected: "vercel-cli" } } }, (root) => {
    assert.match(run(root, "eval").text, /model access: AI Gateway through the Vercel CLI login chosen with \/login/);
  });
  within({ installed: true, files: { ".vercel/project.json": "{}" } }, (root) => {
    assert.equal(run(root, "eval").code, 0);
  });
  within({ installed: true, files: { ".eve/provider.json": { selected: "ai-gateway-project" }, ".vercel/project.json": "{}" } }, (root) => {
    assert.match(run(root, "eval").text, /model access: AI Gateway through this folder's Vercel project link/);
  });
  // The project link choice without the link (or VERCEL_OIDC_TOKEN): eve's AI Gateway gets no credentials.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".eve/provider.json": { selected: "ai-gateway-project" }, ".env.local": `AI_GATEWAY_API_KEY=${SECRET}\n` } }, (root) => {
    const { code, text } = run(root, "eval");
    assert.equal(code, 1);
    assert.match(text, /This folder's \/login choice is its Vercel project link, but the folder isn't linked to a Vercel project \(\.vercel\/project\.json\) and VERCEL_OIDC_TOKEN isn't set, so AI Gateway gets no credentials, and that choice doesn't read AI_GATEWAY_API_KEY \(\.env\.local\)\. npm run setup -- gateway switches this folder to the key\./);
    const done = setup(root, "gateway");
    assert.match(done.text, /Changed this folder's \/login choice \(\.eve\/provider\.json\) from Vercel project link to Vercel AI Gateway API Key, read from AI_GATEWAY_API_KEY: the folder isn't linked/);
    assert.match(done.text, /Model access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\.local\)\./);
    assert.equal(run(root, "eval").code, 0);
    assert.ok(!text.includes(SECRET) && !done.text.includes(SECRET));
  });
  // ...and without a key: the choice switches to one read from the env files, and its line opens to fill in.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".eve/provider.json": { selected: "ai-gateway-project" } } }, (root) => {
    assert.match(run(root, "eval").text, /npm run setup -- gateway switches this folder to a Vercel AI Gateway key\./);
    const { text, opened } = setup(root, "gateway");
    assert.match(text, /from Vercel project link to Vercel AI Gateway API Key, read from AI_GATEWAY_API_KEY/);
    assert.match(text, /\.env\.local has an empty AI_GATEWAY_API_KEY= line, and it is open in Notepad\./);
    assert.equal(opened.length, 1);
    assert.deepEqual(JSON.parse(read(root, ".eve/provider.json")), { selected: "ai-gateway-key", keySource: "environment" });
  });
});

test("the old AGENT_MODEL setting is pointed out as no longer read", () => {
  within({ installed: true, files: { ".env.local": `AGENT_MODEL=chatgpt\nAI_GATEWAY_API_KEY=${SECRET}\n` } }, (root) => {
    const { code, text } = run(root, "eval");
    assert.equal(code, 0);
    assert.match(text, /warning: AGENT_MODEL \(\.env\.local\) is no longer read: agent\/agent\.ts's model line decides\. For ChatGPT, run npm run setup -- chatgpt\./);
  });
  within({ installed: true, files: { ".env.local": "AGENT_MODEL=chatgpt\n" } }, (root) => {
    const { code, text } = run(root, "eval");
    assert.equal(code, 1);
    assert.match(text, /AGENT_MODEL \(\.env\.local\) is no longer read/);
  });
});

test("npm run deploy stops while agent.ts uses a model connection for this computer only, and checks no keys", () => {
  within({ installed: true, files: { "agent/agent.ts": SHIPPED } }, (root) => {
    const { code, text } = run(root, "deploy");
    assert.equal(code, 0);
    assert.equal(text, "preflight: ok (Node.js 24.11.1; packages installed)");
  });
  within({ installed: true, files: { "agent/agent.ts": EVE_CHATGPT } }, (root) => {
    const { code, text } = run(root, "deploy");
    assert.equal(code, 1);
    assert.match(text, /agent\/agent\.ts uses chatgpt\(\) in this folder .* A ChatGPT sign-in works only on your own computer/);
    assert.match(text, /^\s+npm run setup -- reset$/m);
    assert.doesNotMatch(text, /on purpose/);
  });
  within({ installed: true, files: { "agent/agent.ts": setAgentModel(SHIPPED, "openai") } }, (root) => {
    const { code, text } = run(root, "deploy");
    assert.equal(code, 1);
    assert.match(text, /To deploy with openai\(\) on purpose, add OPENAI_API_KEY to the Vercel project and run npx eve deploy\./);
  });
  within({ installed: true, files: { "agent/agent.ts": HAND_WRITTEN } }, (root) => {
    const { code, text } = run(root, "deploy");
    assert.equal(code, 0);
    assert.match(text, /warning: agent\/agent\.ts's model line isn't one this check can read/);
  });
});

test("npm test in a folder switched away from AI Gateway reminds to reset before deploying or sharing it", () => {
  within({ installed: true, files: { "agent/agent.ts": EVE_CHATGPT } }, (root) => {
    const { code, text } = run(root, "packages");
    assert.equal(code, 0);
    assert.match(text, /warning: agent\/agent\.ts uses chatgpt\(\) in this folder .*, which is fine here\. Before you deploy it or zip it for someone else, put the AI Gateway line back: npm run setup -- reset/);
  });
  within({ installed: true, files: { "agent/agent.ts": SHIPPED } }, (root) => {
    assert.doesNotMatch(run(root, "packages").text, /warning/);
  });
});

test("env precedence matches eve: the terminal, then .env.local, then .env", () => {
  within({ files: { ".env": "AI_GATEWAY_API_KEY=from-env\n", ".env.local": "AI_GATEWAY_API_KEY=from-local\n" } }, (root) => {
    assert.equal(inspectEnv(root, {}).settings.get("AI_GATEWAY_API_KEY").from, ".env.local");
    assert.equal(inspectEnv(root, { AI_GATEWAY_API_KEY: "x" }).settings.get("AI_GATEWAY_API_KEY").from, "your terminal's environment");
  });
});

test('a .env saved as "UTF-8 with BOM" hides its first setting from eve, and that stops the run', () => {
  const withBom = Buffer.from(`﻿AI_GATEWAY_API_KEY=${SECRET}\nALERTS_WEBHOOK_SECRET=\n`, "utf8");
  assert.equal(readEnvBytes(withBom).hiddenByBom, "AI_GATEWAY_API_KEY");
  assert.equal(readEnvBytes(withBom).values.AI_GATEWAY_API_KEY, undefined);
  // A comment on the first line takes the hit instead, so nothing is lost.
  assert.equal(readEnvBytes(Buffer.from(`﻿# keys\nAI_GATEWAY_API_KEY=${SECRET}\n`, "utf8")).hiddenByBom, undefined);

  within({ installed: true, files: { ".env": withBom } }, (root) => {
    const { code, text } = run(root, "eval");
    assert.equal(code, 1);
    assert.match(text, /eve can't see AI_GATEWAY_API_KEY in \.env: .*byte-order mark/);
    assert.match(text, /Run npm run setup -- resave, which re-saves it as UTF-8 and changes nothing else, or open \.env in Notepad/);
    assert.ok(!text.includes(SECRET));
  });
  // Nothing is lost when a file with higher precedence sets the same name.
  within({ installed: true, files: { ".env": withBom, ".env.local": `AI_GATEWAY_API_KEY=${SECRET}\n` } }, (root) => {
    assert.equal(run(root, "eval").code, 0);
  });
  // npm run setup -- resave takes the mark off and keeps every line, text in other scripts included.
  const chinese = Buffer.from(`\ufeffALERTS_WEBHOOK_SECRET=${String.fromCodePoint(0x79d8, 0x5bc6)}\r\nAI_GATEWAY_API_KEY=${SECRET}\r\n`, "utf8");
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": chinese } }, (root) => {
    assert.equal(setup(root, "resave").text, "Re-saved .env.local as UTF-8, so eve can read all of it.");
    assert.deepEqual(readFileSync(join(root, ".env.local")), chinese.subarray(3));
    assert.equal(run(root, "eval").code, 0);
  });
});

test("a .env saved as UTF-16, with or without a BOM, stops the run", () => {
  const body = Buffer.from(`AI_GATEWAY_API_KEY=${SECRET}\n`, "utf16le");
  assert.equal(readEnvBytes(Buffer.concat([Buffer.from([0xff, 0xfe]), body])).encoding, "utf-16");
  assert.equal(readEnvBytes(body).encoding, "utf-16");
  within({ installed: true, files: { ".env.local": Buffer.concat([Buffer.from([0xff, 0xfe]), body]) } }, (root) => {
    const { code, text } = run(root, "dev");
    assert.equal(code, 1);
    assert.match(text, /\.env\.local is saved as UTF-16/);
  });
  // The fix it offers changes nothing else: not agent.ts, whatever its model line, nor /login's choice.
  for (const model of [EVE_OPENAI, SHIPPED, HAND_WRITTEN]) {
    const provider = `${JSON.stringify({ selected: "openai", keySource: "secret" }, null, 2)}\n`;
    within({ installed: true, files: { "agent/agent.ts": model, ".eve/provider.json": provider, ".env.local": body } }, (root) => {
      const { text } = run(root, "eval");
      assert.match(text, /\.env\.local is saved as UTF-16 \("Unicode"\), so eve can't read anything in it\. Run npm run setup -- resave, which re-saves it as UTF-8 and changes nothing else, or open \.env\.local in Notepad, choose File > Save as/);
      assert.doesNotMatch(text, /no model access/);
      const done = setup(root, "resave");
      assert.equal(done.code, 0);
      assert.equal(done.text, "Re-saved .env.local as UTF-8, so eve can read all of it.");
      assert.equal(read(root, ".env.local"), `AI_GATEWAY_API_KEY=${SECRET}\n`);
      assert.equal(read(root, "agent/agent.ts"), model);
      assert.equal(read(root, ".eve/provider.json"), provider);
      assert.equal(setup(root, "resave").text, "eve can read every env file in this folder: there is nothing to re-save.");
    });
  }
});

test("files eve never reads are pointed out: .env.txt from Notepad, and a key left in .env.example", () => {
  within({ installed: true, files: { ".env.txt": `AI_GATEWAY_API_KEY=${SECRET}\n`, ".env.example": `AI_GATEWAY_API_KEY=${SECRET}\n# OPENAI_API_KEY=\n` } }, (root) => {
    const { code, text } = run(root, "dev");
    assert.equal(code, 0);
    assert.match(text, /eve doesn't read the file "\.env\.txt"/);
    assert.match(text, /\.env\.example has a value for AI_GATEWAY_API_KEY\./);
    assert.ok(!text.includes(SECRET));
  });
});

test("model access details: where a key is read from, and keys that would sit unused", () => {
  const from = (entries) => new Map(Object.entries(entries).map(([name, [value, file]]) => [name, { value, from: file }]));
  const gatewayKey = from({ AI_GATEWAY_API_KEY: [SECRET, ".env"] });
  const results = [];
  const check = (...args) => {
    const result = describeModelAccess(...args);
    results.push(result);
    return result;
  };

  assert.match(check(gatewayKey, { selected: "vercel" }).warnings.join("\n"), /AI_GATEWAY_API_KEY \(\.env\) isn't used: this folder was connected with Vercel Account in \/login/);
  // A key /login saved in this computer's credential store: "secret" reads only that, "environment" only the variable, neither both.
  const secret = check(gatewayKey, { selected: "ai-gateway-key", keySource: "secret" });
  assert.equal(secret.summary, "AI Gateway key saved with /login (not checked here)");
  assert.match(secret.warnings.join("\n"), /isn't used: this folder uses the AI Gateway key saved with \/login/);
  assert.equal(check(new Map(), { selected: "ai-gateway-key" }).summary, "AI Gateway key saved with /login (not checked here)");
  // A key joined onto another line is pointed out when the model line needs it and nothing else sets it.
  const glued = [{ name: "OPENAI_API_KEY", inside: "TEAM_NAME", from: ".env" }, { name: "AI_GATEWAY_API_KEY", inside: "TEAM_NAME", from: ".env" }];
  const openaiNotes = check(new Map(), {}, { model: { route: "openai", id: "gpt" }, glued }).notes.join("\n");
  assert.match(openaiNotes, /OPENAI_API_KEY= is joined onto the end of the TEAM_NAME line in \.env/);
  assert.doesNotMatch(openaiNotes, /AI_GATEWAY_API_KEY= is joined/);
  assert.match(check(new Map(), {}, { glued }).notes.join("\n"), /AI_GATEWAY_API_KEY= is joined onto the end of the TEAM_NAME line in \.env/);
  assert.deepEqual(check(gatewayKey, {}, { glued }).notes, []);
  const envOnly = check(new Map(), { selected: "ai-gateway-key", keySource: "environment" });
  assert.equal(envOnly.summary, undefined);
  assert.equal(envOnly.maybe, false);
  assert.match(envOnly.notes.join("\n"), /reads AI_GATEWAY_API_KEY from the terminal or the env files\. None of them sets it\./);

  assert.match(check(from({ AI_GATEWAY_API_KEY: [`"${SECRET}`, ".env"] })).warnings.join("\n"), /contains a space, a quote or < >/);
  assert.equal(check(from({ AI_GATEWAY_API_KEY: ["   ", ".env"] })).summary, undefined);

  const openai = { route: "openai" };
  const pasted = check(from({ OPENAI_API_KEY: [SECRET, ".env"] }), { selected: "openai", keySource: "secret" }, { model: openai });
  assert.equal(pasted.summary, "OpenAI API key saved with /login (not checked here)");
  assert.match(pasted.warnings.join("\n"), /OPENAI_API_KEY \(\.env\) isn't used: this folder uses the OpenAI API key saved with \/login/);
  // keySource is about the connection /login saved; for another provider, eve reads the variable, then the saved key.
  assert.equal(check(new Map(), { selected: "openai", keySource: "environment" }, { model: { route: "anthropic" } }).maybe, true);
  assert.equal(check(new Map(), {}, { model: null }).summary, "agent/agent.ts sets its own model (not checked here)");

  const messages = results.flatMap((result) => [result.summary, ...result.warnings, ...result.notes]).join("\n");
  assert.ok(!messages.includes(SECRET));
});

test("readAgentModel and setAgentModel follow every form eve's /login leaves in agent.ts", () => {
  assert.deepEqual(readAgentModel(SHIPPED), { route: "gateway", id: GATEWAY_MODEL });
  assert.deepEqual(readAgentModel(EVE_CHATGPT), { route: "chatgpt" });
  assert.deepEqual(readAgentModel(EVE_OPENAI), { route: "openai" });
  assert.deepEqual(readAgentModel(EVE_ANTHROPIC), { route: "anthropic" });
  assert.deepEqual(readAgentModel(EVE_BACK), { route: "gateway", id: GATEWAY_MODEL });
  assert.deepEqual(readAgentModel(SHIPPED.replace(`"${GATEWAY_MODEL}"`, "'other/model'")), { route: "gateway", id: "other/model" });
  // Back to AI Gateway is the file as shipped, byte for byte, whatever eve left.
  for (const text of [EVE_CHATGPT, EVE_OPENAI, EVE_ANTHROPIC, EVE_BACK, SHIPPED]) assert.equal(setAgentModel(text, "gateway"), SHIPPED);

  const modules = { chatgpt: "eve/models/openai", openai: "eve/models/openai", anthropic: "eve/models/anthropic" };
  for (const route of Object.keys(modules)) {
    const ours = setAgentModel(SHIPPED, route);
    // Where eve puts it, so eve's own switches read it and tidy it up the same way.
    assert.equal(ours, agentWith(`import { ${route} } from "${modules[route]}";\n`, `${route}()`));
    assert.deepEqual(readAgentModel(ours), { route });
    for (const other of Object.keys(modules)) {
      const twice = setAgentModel(ours, other);
      assert.deepEqual(readAgentModel(twice), { route: other });
      assert.equal(twice.match(/from "eve\/models\//g).length, 1, `${route} then ${other}`);
      assert.equal(setAgentModel(twice, "gateway"), SHIPPED);
    }
  }
  // Another name imported with the helper stays.
  assert.equal(
    setAgentModel(agentWith('import { chatgpt, other } from "eve/models/openai";\n', "chatgpt()"), "gateway"),
    agentWith('import { other } from "eve/models/openai";\n', `"${GATEWAY_MODEL}"`),
  );
  // Forms eve can't switch either: a helper that isn't imported, two arguments, any other expression.
  assert.equal(readAgentModel(agentWith("", "chatgpt()")), null);
  assert.equal(readAgentModel(agentWith('import { chatgpt } from "eve/models/openai";\n', 'chatgpt("a", "b")')), null);
  assert.equal(readAgentModel(HAND_WRITTEN), null);
  assert.equal(setAgentModel(HAND_WRITTEN, "chatgpt"), undefined);
});

test("addKeyLine gives a key exactly one line to go on, and removeEnvValues removes only the named lines", () => {
  // The empty template line .env.example has is used where it is, not repeated at the end, and Windows line ends stay.
  assert.equal(addKeyLine("# c\r\n# OPENAI_API_KEY=\r\n# ANTHROPIC_API_KEY=\r\n", "OPENAI_API_KEY"), "# c\r\nOPENAI_API_KEY=\r\n# ANTHROPIC_API_KEY=\r\n");
  assert.equal(addKeyLine("A=1\r\n", "B"), "A=1\r\nB=\r\n");
  assert.equal(addKeyLine("", "OPENAI_API_KEY"), "OPENAI_API_KEY=\n");
  assert.equal(addKeyLine("A=1", "B"), "A=1\nB=\n");
  // A commented-out key isn't brought back, and OPENAI_API_KEY_X is a different name.
  assert.equal(addKeyLine("# OPENAI_API_KEY=old\nOPENAI_API_KEY_X=1\n", "OPENAI_API_KEY"), "# OPENAI_API_KEY=old\nOPENAI_API_KEY_X=1\nOPENAI_API_KEY=\n");
  // A line that is already there stays as it is, CRLF included.
  assert.equal(addKeyLine("OPENAI_API_KEY=\r\nB=2\r\n", "OPENAI_API_KEY"), "OPENAI_API_KEY=\r\nB=2\r\n");
  // Empty lines after the key go: eve would read the last one and find no key.
  assert.equal(addKeyLine("OPENAI_API_KEY=k\nOPENAI_API_KEY=\nB=2\nOPENAI_API_KEY= \n", "OPENAI_API_KEY"), "OPENAI_API_KEY=k\nB=2\n");
  assert.deepEqual([...readEnvBytes(Buffer.from("OPENAI_API_KEY=k\nOPENAI_API_KEY=\n")).blanked], ["OPENAI_API_KEY"]);
  assert.deepEqual([...readEnvBytes(Buffer.from("OPENAI_API_KEY=\nOPENAI_API_KEY=k\n")).blanked], []);

  assert.equal(removeEnvValues("# c\r\nAGENT_MODEL=chatgpt\r\nexport AGENT_MODEL=x\nAGENT_MODEL_X=1\nB=2", ["AGENT_MODEL"]), "# c\r\nAGENT_MODEL_X=1\nB=2");
  assert.equal(removeEnvValues("AGENT_MODEL=\n", ["AGENT_MODEL"]), "");
  // Nothing to remove: the text stays exactly as it is, a missing last line end included.
  assert.equal(removeEnvValues("A=1", ["AGENT_MODEL"]), "A=1");
  // Mixed line ends, as cmd's or Git Bash's echo >> leave a Notepad file: each line keeps its own,
  // and a new line ends like the last one.
  assert.equal(addKeyLine("A=1\r\nB=2\n", "K"), "A=1\r\nB=2\nK=\n");
  assert.equal(addKeyLine("A=1\nB=2\r\n", "K"), "A=1\nB=2\r\nK=\r\n");
  assert.equal(addKeyLine("A=1\nB=2\r\nC=3", "K"), "A=1\nB=2\r\nC=3\r\nK=\r\n");
  assert.equal(addKeyLine("A=1\r\nEVE_URL=x\n# K=\r\n", "K"), "A=1\r\nEVE_URL=x\nK=\r\n");
  assert.equal(addKeyLine("K=k\r\nA=1\nK=\r\n", "K"), "K=k\r\nA=1\n");
  assert.equal(removeEnvValues("A=1\nAGENT_MODEL=chatgpt\r\nB=2\n", ["AGENT_MODEL"]), "A=1\nB=2\n");
});

test("decodeEnvFile reads every encoding Windows editors produce", () => {
  const text = "OPENAI_API_KEY=\nALERTS_WEBHOOK_SECRET=s\n";
  assert.equal(decodeEnvFile(Buffer.from(text)), text);
  assert.equal(decodeEnvFile(Buffer.from(`﻿${text}`)), text);
  assert.equal(decodeEnvFile(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")])), text);
  assert.equal(decodeEnvFile(Buffer.from(text, "utf16le")), text);
  assert.equal(decodeEnvFile(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, "utf16le").swap16()])), text);
  // Lines in both encodings: echo ... >> in Windows PowerShell 5 adds UTF-16 lines to a UTF-8 file,
  // and tools that write UTF-8 add lines to a UTF-16 one. Every line comes back.
  const u16 = (part) => Buffer.from(part, "utf16le");
  assert.equal(decodeEnvFile(Buffer.concat([Buffer.from("AI_GATEWAY_API_KEY=\nB=2\n"), u16("AI_GATEWAY_API_KEY=k\r\n")])), "AI_GATEWAY_API_KEY=\nB=2\nAI_GATEWAY_API_KEY=k\r\n");
  assert.equal(decodeEnvFile(Buffer.concat([Buffer.from("B=12\n"), u16("A=1\r\n")])), "B=12\nA=1\r\n");
  assert.equal(decodeEnvFile(Buffer.concat([Buffer.from("# only a comment here\n"), u16("A=1\r\n")])), "# only a comment here\nA=1\r\n");
  assert.equal(decodeEnvFile(Buffer.concat([Buffer.from([0xff, 0xfe]), u16("A=1\r\n"), Buffer.from("B=2\n# a note\n")])), "A=1\r\nB=2\n# a note\n");
  // A UTF-16 file with text in other scripts keeps it.
  const hindi = `# ${String.fromCodePoint(0x915, 0x941, 0x902, 0x91c, 0x940)} ${String.fromCodePoint(0x928, 0x92e, 0x938, 0x94d, 0x924, 0x947)}\r\nA=1\r\n`;
  assert.equal(decodeEnvFile(Buffer.concat([Buffer.from([0xff, 0xfe]), u16(hindi)])), hindi);
  const accents = `# caf${String.fromCodePoint(0xe9)} ${String.fromCodePoint(0x2014)} ok\r\nA=1\r\n`;
  assert.equal(decodeEnvFile(Buffer.concat([Buffer.from([0xff, 0xfe]), u16(accents)])), accents);
});

test("npm run setup -- chatgpt switches agent.ts as /login would, and the evals can start", () => {
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": "ALERTS_WEBHOOK_SECRET=s\nAGENT_MODEL=chatgpt\n" } }, (root) => {
    const { code, text } = setup(root, "chatgpt");
    assert.equal(code, 0);
    assert.equal(read(root, "agent/agent.ts"), setAgentModel(SHIPPED, "chatgpt"));
    assert.equal(read(root, ".env.local"), "ALERTS_WEBHOOK_SECRET=s\n");
    assert.match(text, /agent\/agent\.ts now uses chatgpt\(\) from eve\/models\/openai\./);
    assert.match(text, /Removed the old AGENT_MODEL line from \.env\.local/);
    assert.match(text, /type \/login, pick ChatGPT Subscription/);
    assert.match(text, /before you deploy the folder or zip it for someone else, run npm run setup -- reset/);
    const check = run(root, "eval");
    assert.equal(check.code, 0);
    assert.match(check.text, /model access: ChatGPT sign-in on this computer/);
  });
  // Already on ChatGPT through /login: the file stays as eve wrote it.
  within({ installed: true, files: { "agent/agent.ts": EVE_CHATGPT } }, (root) => {
    assert.match(setup(root, "chatgpt").text, /agent\/agent\.ts already uses chatgpt\(\)/);
    assert.equal(read(root, "agent/agent.ts"), EVE_CHATGPT);
    assert.equal(existsSync(join(root, ".env.local")), false);
  });
});

test("npm run setup -- openai or anthropic: an empty key line to fill in, or the key already there", () => {
  within({ installed: true, files: { "agent/agent.ts": SHIPPED } }, (root) => {
    const { code, text, opened } = setup(root, "openai");
    assert.equal(code, 0);
    assert.deepEqual(readAgentModel(read(root, "agent/agent.ts")), { route: "openai" });
    assert.equal(read(root, ".env.local"), "OPENAI_API_KEY=\n");
    assert.deepEqual(opened, [join(root, ".env.local")]);
    assert.match(text, /\.env\.local has an empty OPENAI_API_KEY= line, and it is open in Notepad\. Put your key right after OPENAI_API_KEY=/);
    writeFileSync(join(root, ".env.local"), `OPENAI_API_KEY=${SECRET}\n`);
    const check = run(root, "eval");
    assert.equal(check.code, 0);
    assert.match(check.text, /model access: OpenAI API key \(OPENAI_API_KEY in \.env\.local\)/);
    assert.doesNotMatch(check.text, /warning/);
  });
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env": `ANTHROPIC_API_KEY=${SECRET}\n` } }, (root) => {
    const { code, text, opened } = setup(root, "anthropic");
    assert.equal(code, 0);
    assert.deepEqual(opened, []);
    assert.match(text, /Model access: Anthropic API key \(ANTHROPIC_API_KEY in \.env\)\./);
    assert.equal(existsSync(join(root, ".env.local")), false);
    assert.ok(!text.includes(SECRET));
  });
  // .env.local copied from the project's own .env.example: the key goes on its commented line, so
  // there is one OPENAI_API_KEY line, wherever the reviewer types the key.
  const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": example } }, (root) => {
    const { text } = setup(root, "openai");
    const local = read(root, ".env.local");
    assert.equal(local, example.replace(/^# OPENAI_API_KEY=$/m, "OPENAI_API_KEY="));
    assert.equal(local.match(/OPENAI_API_KEY=/g).length, 1);
    assert.match(text, /\.env\.local has an empty OPENAI_API_KEY= line/);
    writeFileSync(join(root, ".env.local"), local.replace(/^OPENAI_API_KEY=$/m, `OPENAI_API_KEY=${SECRET}`));
    assert.match(run(root, "eval").text, /model access: OpenAI API key \(OPENAI_API_KEY in \.env\.local\)/);
  });
});

test("an empty setting that hides a key is named, with its fix, and npm run setup never claims a line is empty when it isn't", () => {
  const files = (extra) => ({ "agent/agent.ts": EVE_OPENAI, ".eve/provider.json": { selected: "openai", keySource: "environment" }, ...extra });
  // .env.development.local is read before .env.local, and its empty line wins.
  within({ installed: true, files: files({ ".env.development.local": "OPENAI_API_KEY=\n", ".env.local": `OPENAI_API_KEY=${SECRET}\n` }) }, (root) => {
    const { code, text } = run(root, "eval");
    assert.equal(code, 1);
    assert.match(text, /OPENAI_API_KEY= is empty in \.env\.development\.local, which hides the key in \.env\.local: delete that line from \.env\.development\.local\./);
    assert.doesNotMatch(text, /Neither the terminal nor the env files set it/);
    const done = setup(root, "openai");
    assert.deepEqual(done.opened, []);
    assert.doesNotMatch(done.text, /has an empty OPENAI_API_KEY= line/);
    assert.match(done.text, /which hides the key in \.env\.local/);
    assert.equal(read(root, ".env.local"), `OPENAI_API_KEY=${SECRET}\n`);
    assert.ok(!text.includes(SECRET) && !done.text.includes(SECRET));
  });
  // A variable set to nothing in the terminal wins over every file.
  within({ installed: true, files: files({ ".env.local": `OPENAI_API_KEY=${SECRET}\n` }) }, (root) => {
    assert.match(run(root, "eval", { env: { OPENAI_API_KEY: "" } }).text, /OPENAI_API_KEY is set to nothing in your terminal's environment, which hides the key in \.env\.local: clear it there \(unset OPENAI_API_KEY\)/);
  });
  within({ installed: true, files: files({}) }, (root) => {
    const { text, opened } = setup(root, "openai", { env: { OPENAI_API_KEY: "" } });
    assert.equal(opened.length, 1);
    assert.match(text, /\.env\.local has an empty OPENAI_API_KEY= line[^\n]*\nOPENAI_API_KEY is set to nothing in your terminal's environment, which hides any key in the env files/);
  });
  // The same name twice in one file: eve keeps the later, empty line. npm run setup removes it.
  within({ installed: true, files: files({ ".env.local": `OPENAI_API_KEY=${SECRET}\nALERTS_WEBHOOK_SECRET=s\nOPENAI_API_KEY=\n` }) }, (root) => {
    assert.match(run(root, "eval").text, /\.env\.local sets OPENAI_API_KEY twice and the later line is empty, which hides the key on the earlier one/);
    const { text, opened } = setup(root, "openai");
    assert.deepEqual(opened, []);
    assert.match(text, /Removed an empty OPENAI_API_KEY= line from \.env\.local: it came after your key/);
    assert.match(text, /Model access: OpenAI API key \(OPENAI_API_KEY in \.env\.local\)\./);
    assert.equal(read(root, ".env.local"), `OPENAI_API_KEY=${SECRET}\nALERTS_WEBHOOK_SECRET=s\n`);
  });
  // On the AI Gateway line, an empty key left from .env.example is pointed at before the evals stop.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": "AI_GATEWAY_API_KEY=\n" } }, (root) => {
    assert.match(run(root, "eval").text, /AI_GATEWAY_API_KEY= is empty in \.env\.local: put your key right after the = and save the file\./);
  });
  within({ files: { ".env.local": `OPENAI_API_KEY=${SECRET}\n`, ".env.development.local": "OPENAI_API_KEY=\n" } }, (root) => {
    const { settings } = inspectEnv(root, {});
    assert.deepEqual(settings.get("OPENAI_API_KEY"), { value: "", from: ".env.development.local", hides: ".env.local" });
    assert.equal(emptyKeyAdvice(settings, "ANTHROPIC_API_KEY"), undefined);
  });
});

test("npm run setup -- gateway keeps another AI Gateway model; reset puts back the shipped file", () => {
  const other = agentWith("", '"anthropic/model-id"');
  within({ installed: true, files: { "agent/agent.ts": other, ".env": `AI_GATEWAY_API_KEY=${SECRET}\n` } }, (root) => {
    const { code, text, opened } = setup(root, "gateway");
    assert.equal(code, 0);
    assert.equal(read(root, "agent/agent.ts"), other);
    assert.match(text, /agent\/agent\.ts already uses the AI Gateway line, model: "anthropic\/model-id"\./);
    assert.match(text, /Model access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\)\./);
    assert.deepEqual(opened, []);
    assert.ok(!text.includes(SECRET));
    assert.match(setup(root, "reset").text, /agent\/agent\.ts now uses the AI Gateway line, model: "openai\/gpt-6-luna-fast"\.\nThat is the line the zip ships with/);
    assert.equal(read(root, "agent/agent.ts"), SHIPPED);
  });
  for (const text of [EVE_ANTHROPIC, setAgentModel(SHIPPED, "chatgpt"), EVE_BACK]) {
    within({ installed: true, files: { "agent/agent.ts": text, ".env.local": "AGENT_MODEL=chatgpt\n" } }, (root) => {
      const first = setup(root, "reset");
      assert.equal(first.code, 0);
      // eve's own switch back left blank lines at the top: same model line, tidied file.
      assert.match(first.text, text === EVE_BACK ? /already uses the AI Gateway line, [^\n]*\(the imports at the top are tidied as shipped\)\./ : /now uses the AI Gateway line/);
      assert.equal(read(root, "agent/agent.ts"), SHIPPED);
      assert.match(setup(root, "reset").text, /already uses the AI Gateway line/);
      // reset is about agent.ts only.
      assert.equal(read(root, ".env.local"), "AGENT_MODEL=chatgpt\n");
    });
  }
  // Without a key: an empty AI_GATEWAY_API_KEY= line to fill in, and the evals wait for it.
  within({ installed: true, files: { "agent/agent.ts": EVE_CHATGPT } }, (root) => {
    const { text, opened } = setup(root, "gateway");
    assert.equal(read(root, "agent/agent.ts"), SHIPPED);
    assert.equal(read(root, ".env.local"), "AI_GATEWAY_API_KEY=\n");
    assert.equal(opened.length, 1);
    assert.match(text, /Put your key right after AI_GATEWAY_API_KEY=/);
    assert.doesNotMatch(text, /npm run setup -- reset/);
    assert.equal(run(root, "eval").code, 1);
    writeFileSync(join(root, ".env.local"), `AI_GATEWAY_API_KEY=${SECRET}\n`);
    assert.equal(run(root, "eval").code, 0);
  });
});

test("npm run setup re-saves env files eve can't read as UTF-8, keeping their settings", () => {
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`AI_GATEWAY_API_KEY=${SECRET}\r\n`, "utf16le")]);
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env": utf16, ".env.local": Buffer.from("﻿ALERTS_WEBHOOK_SECRET=s\n") } }, (root) => {
    assert.equal(run(root, "eval").code, 1);
    const { text } = setup(root, "gateway");
    assert.match(text, /Re-saved \.env as UTF-8/);
    assert.match(text, /Re-saved \.env\.local as UTF-8/);
    assert.equal(read(root, ".env"), `AI_GATEWAY_API_KEY=${SECRET}\r\n`);
    assert.equal(read(root, ".env.local"), "ALERTS_WEBHOOK_SECRET=s\n");
    assert.equal(run(root, "eval").code, 0);
    assert.ok(!text.includes(SECRET));
  });
});

test("npm run setup without a choice lists them; a wrong choice or a hand-edited model line changes nothing", () => {
  within({ installed: true, files: { "agent/agent.ts": SHIPPED } }, (root) => {
    const { code, text } = setup(root, undefined);
    assert.equal(code, 0);
    for (const choice of ["gateway", "openai", "anthropic", "chatgpt", "reset", "resave"]) assert.match(text, new RegExp(`npm run setup -- ${choice} `));
    assert.equal(setup(root, "claude").code, 1);
    assert.equal(read(root, "agent/agent.ts"), SHIPPED);
    assert.equal(existsSync(join(root, ".env.local")), false);
  });
  within({ installed: true, files: { "agent/agent.ts": HAND_WRITTEN } }, (root) => {
    const { code, text } = setup(root, "chatgpt");
    assert.equal(code, 1);
    assert.match(text, /isn't one this script can change\. Set it by hand: model: chatgpt\(\)/);
    assert.equal(read(root, "agent/agent.ts"), HAND_WRITTEN);
  });
  within({ installed: true }, (root) => {
    const { code, text } = setup(root, "gateway");
    assert.equal(code, 1);
    assert.match(text, /agent\/agent\.ts isn't here/);
  });
});

test("lines PowerShell's >> adds as UTF-16 to a UTF-8 .env.local stop the run, and npm run setup re-saves the file with all of them", () => {
  const head = "AI_GATEWAY_API_KEY=\nALERTS_WEBHOOK_SECRET=s\n";
  const mixed = Buffer.concat([Buffer.from(head), Buffer.from(`AI_GATEWAY_API_KEY=${SECRET}\r\n`, "utf16le")]);
  // What eve reads: the UTF-8 lines, so its key is the empty one.
  const read16 = readEnvBytes(mixed);
  assert.equal(read16.encoding, "utf-16");
  assert.equal(read16.mixed, true);
  assert.deepEqual(read16.values, { AI_GATEWAY_API_KEY: "", ALERTS_WEBHOOK_SECRET: "s" });
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": mixed } }, (root) => {
    const before = run(root, "eval");
    assert.equal(before.code, 1);
    assert.match(before.text, /Some lines of \.env\.local are saved as UTF-16 \("Unicode"\) and others aren't, as echo \.\.\. >> in Windows PowerShell leaves a file, so eve misses AI_GATEWAY_API_KEY\. Run npm run setup -- resave, which re-saves it as UTF-8 and changes nothing else\./);
    // Notepad can't mend it, and the key in the UTF-16 line isn't asked for again.
    assert.doesNotMatch(before.text, /can't read anything|Notepad|no model access|is empty in/);
    const done = setup(root, "gateway");
    assert.match(done.text, /Re-saved \.env\.local as UTF-8, so eve can read all of it\./);
    assert.match(done.text, /Model access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\.local\)\./);
    assert.equal(read(root, ".env.local"), `${head}AI_GATEWAY_API_KEY=${SECRET}\r\n`);
    assert.equal(read(root, "agent/agent.ts"), SHIPPED);
    assert.equal(run(root, "eval").code, 0);
    assert.ok(!before.text.includes(SECRET) && !done.text.includes(SECRET));
  });
  // A hand-written model line: npm run setup -- resave doesn't need to read it.
  within({ installed: true, files: { "agent/agent.ts": HAND_WRITTEN, ".env.local": mixed } }, (root) => {
    assert.match(run(root, "dev").text, /eve misses AI_GATEWAY_API_KEY\. Run npm run setup -- resave/);
    assert.match(setup(root, "resave").text, /Re-saved \.env\.local as UTF-8/);
    assert.equal(read(root, ".env.local"), `${head}AI_GATEWAY_API_KEY=${SECRET}\r\n`);
    assert.equal(read(root, "agent/agent.ts"), HAND_WRITTEN);
  });
  // A second try with cmd's or Git Bash's >> after PowerShell's: eve can't read that line yet either (it
  // starts with the NUL of the UTF-16 line end), and once the file is re-saved, its last line counts.
  for (const [start, eol] of [[head, "\r\n"], ["AI_GATEWAY_API_KEY=old-value\n", "\n"]]) {
    const retry = Buffer.concat([Buffer.from(start), Buffer.from("AI_GATEWAY_API_KEY=first-try\r\n", "utf16le"), Buffer.from(`AI_GATEWAY_API_KEY=${SECRET}${eol}`)]);
    assert.equal(readEnvBytes(retry).keeps, true);
    within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": retry } }, (root) => {
      const before = run(root, "eval");
      assert.equal(before.code, 1);
      assert.match(before.text, /so eve misses AI_GATEWAY_API_KEY\. Run npm run setup -- resave/);
      assert.equal(setup(root, "resave").text, "Re-saved .env.local as UTF-8, so eve can read all of it.");
      assert.equal(read(root, ".env.local"), `${start}AI_GATEWAY_API_KEY=first-try\r\nAI_GATEWAY_API_KEY=${SECRET}${eol}`);
      const after = run(root, "eval");
      assert.equal(after.code, 0);
      assert.match(after.text, /model access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\.local\)/);
    });
  }
});

test("npm run setup gives the key its line where eve reads it: an empty .env.local line that hides .env's key goes, and .env's own line is used", () => {
  // .env.local's empty line (as an earlier run of setup left it) hides the key the user then put in .env.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env": `AI_GATEWAY_API_KEY=${SECRET}\n`, ".env.local": "AI_GATEWAY_API_KEY=\nALERTS_WEBHOOK_SECRET=s\n" } }, (root) => {
    const before = run(root, "eval");
    assert.equal(before.code, 1);
    assert.match(before.text, /AI_GATEWAY_API_KEY= is empty in \.env\.local, which hides the key in \.env: delete that line from \.env\.local\./);
    const { text, opened } = setup(root, "gateway");
    assert.deepEqual(opened, []);
    assert.match(text, /Removed the empty AI_GATEWAY_API_KEY= line from \.env\.local: it hid the key in \.env\./);
    assert.match(text, /Model access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\)\./);
    assert.doesNotMatch(text, /has an empty/);
    assert.equal(read(root, ".env.local"), "ALERTS_WEBHOOK_SECRET=s\n");
    assert.equal(run(root, "eval").code, 0);
    assert.ok(!text.includes(SECRET));
  });
  // .env.example copied to .env: its empty line is the one to fill in, and no .env.local line comes to hide it.
  const copied = "# Copied from .env.example\nAI_GATEWAY_API_KEY=\nALERTS_WEBHOOK_SECRET=\n";
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env": copied } }, (root) => {
    const { text, opened } = setup(root, "gateway");
    assert.deepEqual(opened, [join(root, ".env")]);
    assert.match(text, /\.env has an empty AI_GATEWAY_API_KEY= line, and it is open in Notepad\. Put your key right after AI_GATEWAY_API_KEY= /);
    assert.equal(existsSync(join(root, ".env.local")), false);
    assert.equal(read(root, ".env"), copied);
  });
});

test("npm run setup changes a /login choice that would undo it or skip the key, in eve's own format, and keeps one that fits", () => {
  const provider = (root) => read(root, ".eve/provider.json");
  const saved = (settings) => `${JSON.stringify(settings, null, 2)}\n`;
  // A ChatGPT choice would put chatgpt() back at the next npm run dev.
  within({ installed: true, files: { "agent/agent.ts": EVE_CHATGPT, ".eve/provider.json": saved({ selected: "chatgpt" }), ".env.local": `AI_GATEWAY_API_KEY=${SECRET}\n` } }, (root) => {
    const { text } = setup(root, "gateway");
    assert.equal(read(root, "agent/agent.ts"), SHIPPED);
    assert.equal(provider(root), saved({ selected: "ai-gateway-key", keySource: "environment" }));
    assert.match(text, /Changed this folder's \/login choice \(\.eve\/provider\.json\) from ChatGPT Subscription to Vercel AI Gateway API Key, read from AI_GATEWAY_API_KEY, so npm run dev keeps agent\/agent\.ts on AI Gateway\./);
    assert.match(text, /Model access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\.local\)\./);
    assert.ok(!text.includes(SECRET));
  });
  within({ installed: true, files: { "agent/agent.ts": EVE_OPENAI, ".eve/provider.json": saved({ selected: "openai", keySource: "secret" }) } }, (root) => {
    const { text } = setup(root, "chatgpt");
    assert.equal(provider(root), saved({ selected: "chatgpt" }));
    assert.match(text, /from OpenAI API Key to ChatGPT Subscription, so npm run dev keeps agent\/agent\.ts on chatgpt\(\)\./);
  });
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".eve/provider.json": saved({ selected: "vercel", teamId: "team_x", teamName: "x" }) } }, (root) => {
    setup(root, "anthropic");
    assert.equal(provider(root), saved({ selected: "anthropic", keySource: "environment" }));
  });
  // A Vercel Account or a key saved with /login, while the env files have a key: the key is read from there.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".eve/provider.json": saved({ selected: "vercel" }), ".env.local": `AI_GATEWAY_API_KEY=${SECRET}\n` } }, (root) => {
    assert.match(run(root, "dev").text, /AI_GATEWAY_API_KEY \(\.env\.local\) isn't used: this folder was connected with Vercel Account in \/login\./);
    const { text } = setup(root, "gateway");
    assert.equal(provider(root), saved({ selected: "ai-gateway-key", keySource: "environment" }));
    assert.match(text, /This folder's \/login choice \(\.eve\/provider\.json\) now reads AI_GATEWAY_API_KEY from \.env\.local, instead of the Vercel Account\./);
    assert.match(text, /Model access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\.local\)\./);
    assert.doesNotMatch(text, /isn't used/);
  });
  within({ installed: true, files: { "agent/agent.ts": EVE_OPENAI, ".eve/provider.json": saved({ selected: "openai", keySource: "secret" }), ".env.local": `OPENAI_API_KEY=${SECRET}\n` } }, (root) => {
    const { text } = setup(root, "openai");
    assert.equal(provider(root), saved({ selected: "openai", keySource: "environment" }));
    assert.match(text, /now reads OPENAI_API_KEY from \.env\.local, instead of the key saved with \/login\./);
    assert.match(text, /Model access: OpenAI API key \(OPENAI_API_KEY in \.env\.local\)\./);
  });
  // Without a key in the env files, what /login saved stays, with the way to a key instead.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".eve/provider.json": saved({ selected: "vercel" }) } }, (root) => {
    const { text, opened } = setup(root, "gateway");
    assert.equal(provider(root), saved({ selected: "vercel" }));
    assert.deepEqual(opened, []);
    assert.match(text, /Model access: AI Gateway through the Vercel Account chosen with \/login \(not checked here\)\.\nTo use a Vercel AI Gateway key instead, put it after AI_GATEWAY_API_KEY= in \.env\.local and run npm run setup -- gateway again\./);
    assert.equal(read(root, ".env.local"), "AI_GATEWAY_API_KEY=\n");
  });
  // A choice that fits stays byte for byte, and reset leaves the file alone.
  for (const [model, choice, settings] of [
    [EVE_OPENAI, "openai", { selected: "openai", keySource: "environment" }],
    [SHIPPED, "gateway", { selected: "ai-gateway-key", keySource: "environment" }],
    [SHIPPED, "gateway", { selected: "ai-gateway-key" }],
    [EVE_CHATGPT, "chatgpt", { selected: "chatgpt" }],
    [EVE_CHATGPT, "reset", { selected: "chatgpt" }],
  ]) {
    within({ installed: true, files: { "agent/agent.ts": model, ".eve/provider.json": `${JSON.stringify(settings)}\n` } }, (root) => {
      const { text } = setup(root, choice);
      assert.equal(provider(root), `${JSON.stringify(settings)}\n`, `${choice} with ${JSON.stringify(settings)}`);
      assert.doesNotMatch(text, /login choice/);
    });
  }
});

test("npm run setup -- gateway keeps a linked folder on its Vercel project link while there is no key", () => {
  const saved = (settings) => `${JSON.stringify(settings, null, 2)}\n`;
  // After npm run setup -- reset, /login's ChatGPT choice is still saved, and npm run dev would switch back to it.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".eve/provider.json": saved({ selected: "chatgpt" }), ".vercel/project.json": "{}" } }, (root) => {
    assert.equal(run(root, "eval").code, 0);
    const { text, opened } = setup(root, "gateway");
    assert.equal(read(root, ".eve/provider.json"), saved({ selected: "ai-gateway-project" }));
    assert.match(text, /Changed this folder's \/login choice \(\.eve\/provider\.json\) from ChatGPT Subscription to Vercel project link, so npm run dev keeps agent\/agent\.ts on AI Gateway\./);
    assert.match(text, /Model access: AI Gateway through this folder's Vercel project link\.\nTo use a Vercel AI Gateway key instead, put it after AI_GATEWAY_API_KEY= in \.env\.local and run npm run setup -- gateway again\./);
    assert.deepEqual(opened, []);
    assert.equal(run(root, "eval").code, 0);
  });
  // VERCEL_OIDC_TOKEN works the same way.
  within({ installed: true, files: { "agent/agent.ts": EVE_OPENAI, ".eve/provider.json": saved({ selected: "openai", keySource: "secret" }), ".env.local": `VERCEL_OIDC_TOKEN=${SECRET}\n` } }, (root) => {
    const { text } = setup(root, "gateway");
    assert.equal(read(root, ".eve/provider.json"), saved({ selected: "ai-gateway-project" }));
    assert.match(text, /Model access: AI Gateway through VERCEL_OIDC_TOKEN \(\.env\.local\)\./);
    assert.match(run(root, "eval").text, /model access: AI Gateway through VERCEL_OIDC_TOKEN \(\.env\.local\)/);
    assert.ok(!text.includes(SECRET));
  });
  // A key in the env files comes first.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".eve/provider.json": saved({ selected: "chatgpt" }), ".vercel/project.json": "{}", ".env.local": `AI_GATEWAY_API_KEY=${SECRET}\n` } }, (root) => {
    setup(root, "gateway");
    assert.equal(read(root, ".eve/provider.json"), saved({ selected: "ai-gateway-key", keySource: "environment" }));
  });
});

test("npm run setup switches a /login choice to the key in one run, once the empty line that hid it is gone", () => {
  const saved = (settings) => `${JSON.stringify(settings, null, 2)}\n`;
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".eve/provider.json": saved({ selected: "vercel" }), ".env": `AI_GATEWAY_API_KEY=${SECRET}\n`, ".env.local": "AI_GATEWAY_API_KEY=\nALERTS_WEBHOOK_SECRET=s\n" } }, (root) => {
    const { text, opened } = setup(root, "gateway");
    assert.match(text, /Removed the empty AI_GATEWAY_API_KEY= line from \.env\.local: it hid the key in \.env\.\nThis folder's \/login choice \(\.eve\/provider\.json\) now reads AI_GATEWAY_API_KEY from \.env, instead of the Vercel Account\./);
    assert.match(text, /Model access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\)\./);
    assert.doesNotMatch(text, /isn't used|put it after/);
    assert.deepEqual(opened, []);
    assert.equal(read(root, ".eve/provider.json"), saved({ selected: "ai-gateway-key", keySource: "environment" }));
    assert.equal(read(root, ".env.local"), "ALERTS_WEBHOOK_SECRET=s\n");
  });
  // An OpenAI key saved with /login, and the key on an earlier line than an empty one.
  within({ installed: true, files: { "agent/agent.ts": EVE_OPENAI, ".eve/provider.json": saved({ selected: "openai", keySource: "secret" }), ".env": `OPENAI_API_KEY=${SECRET}\nOPENAI_API_KEY=\n` } }, (root) => {
    const { text } = setup(root, "openai");
    assert.match(text, /Removed an empty OPENAI_API_KEY= line from \.env: it came after your key, so eve read no key\.\nThis folder's \/login choice \(\.eve\/provider\.json\) now reads OPENAI_API_KEY from \.env, instead of the key saved with \/login\./);
    assert.equal(read(root, ".eve/provider.json"), saved({ selected: "openai", keySource: "environment" }));
  });
  // A variable set to nothing in the terminal hides the key: that is what to fix, not where the key goes.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".eve/provider.json": saved({ selected: "vercel" }), ".env": `AI_GATEWAY_API_KEY=${SECRET}\n` } }, (root) => {
    const { text } = setup(root, "gateway", { env: { AI_GATEWAY_API_KEY: "" } });
    assert.match(text, /Model access: AI Gateway through the Vercel Account chosen with \/login \(not checked here\)\.\nAI_GATEWAY_API_KEY is set to nothing in your terminal's environment, which hides the key in \.env: clear it there/);
    assert.doesNotMatch(text, /put it after/);
    assert.equal(read(root, ".eve/provider.json"), saved({ selected: "vercel" }));
  });
  // The same with an empty line in .env.development.local, which setup leaves alone.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".eve/provider.json": saved({ selected: "vercel" }), ".env.local": `AI_GATEWAY_API_KEY=${SECRET}\n`, ".env.development.local": "AI_GATEWAY_API_KEY=\n" } }, (root) => {
    const { text } = setup(root, "gateway");
    assert.match(text, /AI_GATEWAY_API_KEY= is empty in \.env\.development\.local, which hides the key in \.env\.local: delete that line from \.env\.development\.local\./);
    assert.doesNotMatch(text, /put it after/);
    assert.equal(read(root, ".env.development.local"), "AI_GATEWAY_API_KEY=\n");
  });
});

test("env files with lines in both encodings, or text in other scripts, come back as written", () => {
  const c = String.fromCodePoint;
  const u16 = (part) => Buffer.from(part, "utf16le");
  const bom16 = (part) => Buffer.concat([Buffer.from([0xff, 0xfe]), u16(part)]);
  // Notepad's "Unicode": box drawing, symbols, CJK and Gujarati, some of them at the start of a line,
  // whose UTF-16 bytes look like a line end (0A) or like ASCII.
  const unicode = [
    `# ${c(0x2500).repeat(3)} keys ${c(0x2500).repeat(3)}`,
    `AI_GATEWAY_API_KEY=${SECRET}`,
    `TEAM_NAME=Acme${c(0x2122)} ${c(0x4e2d, 0x672c)}`,
    `# timeout ${c(0x2265)} 30s, ${c(0x6d4b, 0x8bd5, 0x7528)}`,
    c(0x4e0a, 0x6d77),
    c(0xa97, 0xac1, 0xa9c, 0xab0, 0xabe, 0xaa4, 0xac0),
    "B=2",
    c(0x4e0a, 0x6d77),
    "",
  ].join("\r\n");
  assert.equal(decodeEnvFile(bom16(unicode)), unicode);
  assert.equal(decodeEnvFile(u16(unicode)), unicode);
  assert.equal(readEnvBytes(bom16(unicode)).mixed, false);
  // Lines PowerShell's >> added as UTF-16 keep their accents; a line in a Windows code page keeps its bytes.
  const head = Buffer.concat([Buffer.from("# caf"), Buffer.from([0xe9]), Buffer.from("\r\nAI_GATEWAY_API_KEY=\n")]);
  const added = `ONCALL_NOTIFY_URL=https://hooks.example.com/${c(0xe9)}quipe\r\nAI_GATEWAY_API_KEY=${SECRET}\r\n`;
  const mixed = Buffer.concat([head, u16(added)]);
  assert.equal(readEnvBytes(mixed).mixed, true);
  // UTF-16 first (PowerShell's >, or Notepad), then lines cmd or Git Bash added; and "UTF-8 with BOM", then UTF-16.
  const tail = Buffer.concat([bom16(`ALERTS_WEBHOOK_SECRET=s\r\n# caf${c(0xe9)}\r\n`), Buffer.from(`AI_GATEWAY_API_KEY=${SECRET}\n`)]);
  const bomHead = Buffer.concat([Buffer.from(`${c(0xfeff)}AI_GATEWAY_API_KEY=\n`), u16(`AI_GATEWAY_API_KEY=${SECRET}\r\n`)]);
  for (const bytes of [tail, bomHead]) {
    assert.equal(readEnvBytes(bytes).encoding, "utf-16");
    assert.equal(readEnvBytes(bytes).mixed, true);
  }
  const multiLine = 'TEAM_NOTE="on call: week 1\r\nbackup: week 2"';
  const cases = [
    [bom16(unicode), Buffer.from(unicode)],
    [mixed, Buffer.concat([head, Buffer.from(added)])],
    [tail, Buffer.from(`ALERTS_WEBHOOK_SECRET=s\r\n# caf${c(0xe9)}\r\nAI_GATEWAY_API_KEY=${SECRET}\n`)],
    [bomHead, Buffer.from(`AI_GATEWAY_API_KEY=\nAI_GATEWAY_API_KEY=${SECRET}\r\n`)],
    // A quoted value over several lines (a PEM key, say) in a file saved as UTF-16, a URL with a
    // Chinese word in it, and a Chinese value on a line PowerShell's >> added.
    [bom16(`${multiLine}\r\nAI_GATEWAY_API_KEY=${SECRET}\r\n`), Buffer.from(`${multiLine}\r\nAI_GATEWAY_API_KEY=${SECRET}\r\n`)],
    [bom16(`ONCALL_NOTIFY_URL=https://hooks.example.com/${c(0x901a, 0x77e5)}\r\nAI_GATEWAY_API_KEY=${SECRET}\r\n`), Buffer.from(`ONCALL_NOTIFY_URL=https://hooks.example.com/${c(0x901a, 0x77e5)}\r\nAI_GATEWAY_API_KEY=${SECRET}\r\n`)],
    [Buffer.concat([Buffer.from(`AI_GATEWAY_API_KEY=${SECRET}\r\n`), u16(`ALERTS_WEBHOOK_SECRET=${c(0x79d8, 0x5bc6)}\r\n`)]), Buffer.from(`AI_GATEWAY_API_KEY=${SECRET}\r\nALERTS_WEBHOOK_SECRET=${c(0x79d8, 0x5bc6)}\r\n`)],
  ];
  for (const [bytes, expected] of cases) {
    within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": bytes } }, (root) => {
      const before = run(root, "dev");
      assert.equal(before.code, 1);
      assert.match(before.text, readEnvBytes(bytes).mixed ? /Some lines of \.env\.local are saved as UTF-16/ : /\.env\.local is saved as UTF-16/);
      if (readEnvBytes(bytes).mixed) assert.doesNotMatch(before.text, /Notepad/);
      const { text } = setup(root, "resave");
      assert.equal(text, "Re-saved .env.local as UTF-8, so eve can read all of it.");
      assert.deepEqual(readFileSync(join(root, ".env.local")), expected);
      assert.equal(run(root, "eval").code, 0);
    });
  }
  // A stray NUL byte in a value isn't a UTF-16 line: the file is one-byte text, nothing to re-save,
  // and setup adds its line as usual, every other byte as it was.
  const nul = Buffer.from(`AI_GATEWAY_API_KEY=${SECRET}\nB=x\0y\n`);
  assert.equal(readEnvBytes(nul).encoding, "utf-8");
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": nul } }, (root) => {
    assert.equal(run(root, "eval").code, 0);
    assert.equal(setup(root, "resave").text, "eve can read every env file in this folder: there is nothing to re-save.");
    assert.deepEqual(readFileSync(join(root, ".env.local")), nul);
    setup(root, "openai");
    assert.deepEqual(readFileSync(join(root, ".env.local")), Buffer.concat([nul, Buffer.from("OPENAI_API_KEY=\n")]));
  });
  // An open quote on a UTF-16 line would swallow the lines after it once eve reads it: the file stays as it is.
  const swallow = Buffer.concat([bom16('X="note\r\n'), Buffer.from(`AI_GATEWAY_API_KEY=${SECRET}\nB="2"\n`)]);
  assert.equal(readEnvBytes(swallow).keeps, false);
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": swallow } }, (root) => {
    assert.match(setup(root, "resave").text, /^\.env\.local isn't saved as UTF-8, and once re-saved, eve would read the lines after X= as part of its value \(a quote mark right after the "=" makes eve read on to the next such mark, on any line\), so it stays as it is\. Open it in Notepad, type again any line that shows odd characters, take out any quote mark the X= line doesn't close/);
    assert.deepEqual(readFileSync(join(root, ".env.local")), swallow);
    const { code, text } = run(root, "eval");
    assert.equal(code, 1);
    assert.match(text, /eve can't read X in \.env\.local: some of its lines are saved as UTF-16 \("Unicode"\) in a way npm run setup -- resave can't re-save safely\. Open \.env\.local in Notepad, type again any line that shows odd characters/);
    // setup says the evals wait for the file.
    assert.match(setup(root, "gateway").text, /Once \.env\.local is saved as UTF-8, run: npm run eval$/);
    assert.deepEqual(readFileSync(join(root, ".env.local")), swallow);
  });
  // The message names the line whose quote mark only a later line closes (the "'" of "don't", which
  // would take in the key), not a quoted value over several lines above it that closes as written.
  const title = Buffer.concat([Buffer.from(`${multiLine}\r\nEVE_URL=http://localhost:3000\r\n`), u16(`TITLE='Night shift\r\nAI_GATEWAY_API_KEY=${SECRET}\r\n# don't commit\r\n`)]);
  assert.equal(readEnvBytes(title).spans, "TITLE");
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": title } }, (root) => {
    assert.match(setup(root, "resave").text, /^\.env\.local isn't saved as UTF-8, and once re-saved, eve would read the lines after TITLE= as part of its value/);
    assert.deepEqual(readFileSync(join(root, ".env.local")), title);
  });
});

test("a line added in the other encoding after a last line with no line end gets a line of its own when npm run setup re-saves the file, and a key joined onto a line is pointed out", () => {
  const u16 = (part) => Buffer.from(part, "utf16le");
  const bom16 = (part) => Buffer.concat([Buffer.from([0xff, 0xfe]), u16(part)]);
  const key = `AI_GATEWAY_API_KEY=${SECRET}`;
  const cases = [
    // Notepad saves no last line end, and PowerShell's >> adds UTF-16 right after the last character.
    [Buffer.concat([Buffer.from("ALERTS_WEBHOOK_SECRET=s\r\n# gateway key below"), u16(`${key}\r\n`)]), `ALERTS_WEBHOOK_SECRET=s\r\n# gateway key below\r\n${key}\r\n`],
    [Buffer.concat([Buffer.from("ALERTS_WEBHOOK_SECRET=s"), u16(`${key}\r\n`)]), `ALERTS_WEBHOOK_SECRET=s\r\n${key}\r\n`],
    // Notepad's "Unicode", then cmd's or Git Bash's >>.
    [Buffer.concat([bom16("ALERTS_WEBHOOK_SECRET=s"), Buffer.from(`${key}\r\n`)]), `ALERTS_WEBHOOK_SECRET=s\r\n${key}\r\n`],
    [Buffer.concat([bom16("ALERTS_WEBHOOK_SECRET=s"), Buffer.from(`${key}\n`)]), `ALERTS_WEBHOOK_SECRET=s\n${key}\n`],
    // ...and a comment cmd added there.
    [Buffer.concat([bom16(`${key}\r\nALERTS_WEBHOOK_SECRET=s`), Buffer.from("# note\r\n")]), `${key}\r\nALERTS_WEBHOOK_SECRET=s\r\n# note\r\n`],
  ];
  for (const [bytes, expected] of cases) {
    within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": bytes } }, (root) => {
      const before = run(root, "dev");
      assert.equal(before.code, 1);
      assert.match(before.text, /Some lines of \.env\.local are saved as UTF-16 \("Unicode"\) and others aren't/);
      assert.doesNotMatch(before.text, /Notepad/);
      const { text } = setup(root, "resave");
      assert.equal(text, "Re-saved .env.local as UTF-8, so eve can read all of it. Its last line had no line end, so the lines added after it now start a line of their own.");
      assert.equal(read(root, ".env.local"), expected);
      assert.match(run(root, "eval").text, /model access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\.local\)/);
      assert.ok(!before.text.includes(SECRET) && !text.includes(SECRET));
    });
  }
  // An empty "UTF-8 with BOM" file, then PowerShell's >>.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), u16(`${key}\r\n`)]) } }, (root) => {
    assert.equal(setup(root, "resave").text, "Re-saved .env.local as UTF-8, so eve can read all of it.");
    assert.equal(read(root, ".env.local"), `${key}\r\n`);
    assert.equal(run(root, "eval").code, 0);
  });
  // In the same encoding (cmd's >> after Notepad's UTF-8, PowerShell's after its "Unicode"), the key
  // joins the last line, and eve reads it as part of that value: the check and setup say so.
  const joined = [Buffer.from(`ALERTS_WEBHOOK_SECRET=s${key}\r\n`), Buffer.concat([bom16("ALERTS_WEBHOOK_SECRET=s"), u16(`${key}\r\n`)])];
  const where = /AI_GATEWAY_API_KEY= is joined onto the end of the ALERTS_WEBHOOK_SECRET line in \.env\.local, so eve reads it as part of that value \(echo \.\.\. >> adds text right after a last line with no line end, and Notepad saves none\): put AI_GATEWAY_API_KEY= on a line of its own\./;
  for (const bytes of joined) {
    within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": bytes } }, (root) => {
      if (bytes[0] === 0xff) assert.equal(setup(root, "resave").text, "Re-saved .env.local as UTF-8, so eve can read all of it.");
      assert.equal(read(root, ".env.local"), `ALERTS_WEBHOOK_SECRET=s${key}\r\n`);
      const dev = run(root, "dev");
      assert.equal(dev.code, 0);
      assert.match(dev.text, where);
      const evals = run(root, "eval");
      assert.equal(evals.code, 1);
      assert.match(evals.text, /This folder has no model access/);
      assert.match(evals.text, where);
      // setup readies an empty key line, says where the key is, and leaves the joined line as it is.
      const gateway = setup(root, "gateway");
      assert.match(gateway.text, where);
      assert.match(gateway.text, /\.env\.local has an empty AI_GATEWAY_API_KEY= line/);
      assert.equal(read(root, ".env.local"), `ALERTS_WEBHOOK_SECRET=s${key}\r\nAI_GATEWAY_API_KEY=\r\n`);
      assert.ok(![dev.text, evals.text, gateway.text].some((text) => text.includes(SECRET)));
    });
  }
  // A key on a line of its own elsewhere is read, so nothing is said.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env": `${key}\n`, ".env.local": joined[0] } }, (root) => {
    const { code, text } = run(root, "eval");
    assert.equal(code, 0);
    assert.doesNotMatch(text, /is joined onto/);
  });
});

test("npm run setup leaves a file as it is when it can't tell where the encoding changes, and never garbles a line", () => {
  const c = String.fromCodePoint;
  const u16 = (part) => Buffer.from(part, "utf16le");
  const bom16 = (part) => Buffer.concat([Buffer.from([0xff, 0xfe]), u16(part)]);
  const be16 = (part) => Buffer.concat([Buffer.from([0xfe, 0xff]), u16(part).swap16()]);
  const key = `AI_GATEWAY_API_KEY=${SECRET}`;
  const head = Buffer.from("ALERTS_WEBHOOK_SECRET=s\n");
  // Lines PowerShell's >> added that are neither a setting nor a comment and start with a character
  // whose UTF-16 bytes hold a line end (0A) or a NUL; a UTF-16 last line without a line end whose
  // last character holds one; Chinese whose UTF-16 bytes are all ASCII, right after a one-byte line.
  // Each reads as lines in another way about as well, so the file stays as it is.
  const unclear = [
    Buffer.concat([head, u16(`${c(0x4e0a, 0x6d77)}\r\n${key}\r\n`)]),
    Buffer.concat([head, u16(`${c(0x1f60a)} ok\r\n${key}\r\n`)]),
    Buffer.concat([head, u16(`${c(0xa97, 0xac1, 0xa9c, 0xab0, 0xabe, 0xaa4, 0xac0)}\r\n${key}\r\n`)]),
    Buffer.concat([bom16("A=1\r\n"), Buffer.from("B=22\n"), u16(`${c(0x2500, 0x2500)} keys\r\n${key}\r\n`)]),
    Buffer.concat([bom16(`A=1\r\n# ${c(0x4e0a, 0x6d77)}`), Buffer.from(`${key}\r\n`)]),
    Buffer.concat([bom16(c(0x4e0a, 0x6d77)), Buffer.from(`${key}\r\n`)]),
    Buffer.concat([Buffer.from("TEAM=x"), u16(`${c(0x4e2d, 0x672c, 0x4e2d, 0x672c)}\r\n${key}\r\n`)]),
    // A last UTF-16 line that ends in a Gurmukhi letter whose bytes read as a space or LF and then LF.
    Buffer.concat([bom16(`A=1\r\nTEAM_NAME=Acme ${c(0xa20)}`), Buffer.from(`${key}\r\n`)]),
    Buffer.concat([bom16(`A=1\r\n# ${c(0xa2a, 0xa70, 0xa1c, 0xa3e, 0xa2c, 0xa0a)}`), Buffer.from(`${key}\n`)]),
    // With a line end too, after a Latin word: the letter reads as well as a space and a line end.
    Buffer.concat([bom16(`A=1\r\nTEAM_NAME=Acme ${c(0xa20)}\r\n`), Buffer.from(`${key}\n`)]),
    // A last UTF-16 line that ends in a character whose two bytes are printable (U+2020, a CJK
    // character) or make a private-use one, then cmd's line: they read as that line's start too.
    Buffer.concat([bom16(`A=1\r\nTEAM_NAME=${c(0x2020)}`), Buffer.from(`${key}\r\n`)]),
    Buffer.concat([bom16(`A=1\r\nTEAM_NAME=${c(0x6d77)}`), Buffer.from(`${key}\r\n`)]),
    Buffer.concat([bom16(`A=1\r\nTEAM_NAME=${c(0xf023)}`), Buffer.from(`${key}\r\n`)]),
    Buffer.concat([bom16(c(0x2020)), Buffer.from(`${key}\r\n`)]),
    // So can several such characters at the end of a value (Korean, Chinese), before a line that
    // isn't blank: "EVE_URL=" and "R131u1LOG_LEVEL=debug" read as well as EVE_URL=ㅒㄳㅵ and a line of its own.
    Buffer.concat([bom16(`EVE_URL=${c(0x3152, 0x3133, 0x3175)}`), Buffer.from("LOG_LEVEL=debug\n")]),
    Buffer.concat([bom16(`# x\r\nOPENAI_API_KEY=abc${c(0x5623, 0x6b35, 0x7744)}`), Buffer.from("PORT=3000\r\n")]),
    Buffer.concat([bom16(`OPENAI_API_KEY=abc${c(0x5948, 0x3134)}`), Buffer.from("TEAM_NAME=Acme\n")]),
    // ...or before a blank line (echo.>> adds an empty one) when they are all letters: they read as a
    // comment ("#hckTx") or a setting ("Nc=c") as well.
    Buffer.concat([bom16(`ONCALL_NOTIFY_URL=https://hooks.example.com/${c(0x6823, 0x6b63, 0x7854)}`), Buffer.from("\r\n")]),
    Buffer.concat([bom16(`# x\r\nALERTS_WEBHOOK_SECRET=abc${c(0x634e, 0x633d)}`), Buffer.from("\r\n")]),
    // So can any line there but a model setting's: its first two bytes could end the line before.
    Buffer.concat([bom16("A=1\r\nTEAM_NAME=Acme"), Buffer.from("ALERTS_WEBHOOK_SECRET=s\r\n")]),
    // A short note in CJK without "#" as the last UTF-16 line, with no line end, then a key line from
    // cmd or Git Bash: the note's bytes read as the start of the key's line too ("NSWSAI_GATEWAY_...").
    Buffer.concat([bom16(`A=1\r\n${c(0x534e, 0x5357)}`), Buffer.from(`${key}\r\n`)]),
    Buffer.concat([bom16(`A=1\r\nTEAM_NAME=Acme\r\n${c(0x3067, 0x3059)}`), Buffer.from(`${key}\n`)]),
    // ...or before one of this project's own settings.
    Buffer.concat([bom16(`A=1\r\n${c(0x534e, 0x5357)}`), Buffer.from("EVE_URL=http://localhost:3000\r\n")]),
    // A line Git Bash added between UTF-16 lines that ends in LF (a tab, a blank line), after a last
    // line with no line end: its last two bytes read as one UTF-16 character (U+0A09, U+0A0A), which
    // glues the lines around it together.
    Buffer.concat([bom16(`A=1\r\n${key}`), Buffer.from("\t\n"), u16(`${c(0x672c, 0x756a)} ${c(0x30c6, 0x30b9, 0x30c8)}\r\n`)]),
    Buffer.concat([bom16(`A=1\r\n${key}`), Buffer.from("\n\n"), u16(`${c(0x672c, 0x756a)}\r\n`)]),
    Buffer.concat([bom16(`A=1\r\nLABEL=${c(0xd14)}`), Buffer.from("\t\n"), u16(`${key}\r\n`)]),
    // ...or before a key's line that starts with a tab: the note's bytes read as "B2=sq2" before it.
    Buffer.concat([bom16(`A=1\r\n${c(0x3242, 0x733d, 0x3271)}`), Buffer.from(`\t${key}\n`)]),
    // A line cmd added in a Windows code page (Russian, cp866) after a UTF-16 last line with no line
    // end, or between PowerShell's lines: its bytes read as UTF-16 too, onto the key's value.
    Buffer.concat([bom16(`A=1\r\n${key}`), Buffer.from("TEAM_NAME=\xa4\xa5\xa6\xe3\xe0\xad\xeb\xa9\r\n", "latin1")]),
    Buffer.concat([bom16(`A=1\r\n${key}`), Buffer.from("# \xa4\xa5\xa6\xe3\xe0\xad\xeb\xa9\r\n", "latin1")]),
    Buffer.concat([head, u16(`${key}\r\n`), Buffer.from("# \xa4\xa5\xa6\xe3\xe0\xad\xeb\xa9\r\n", "latin1"), u16("LOG_LEVEL=debug\r\n")]),
    Buffer.concat([head, u16(`${key}\r\n`), Buffer.from("\xd4\xd1\xc3\xcc\r\n", "latin1"), u16("#\r\n")]),
    // Notepad's "UTF-16 BE", then PowerShell's >> (little-endian), or cmd's after a last line with no line end.
    Buffer.concat([be16("A=1\r\n"), u16(`${key}\r\n`)]),
    Buffer.concat([be16("A=1"), Buffer.from(`${key}\r\n`)]),
  ];
  for (const bytes of unclear) {
    assert.equal(readEnvBytes(bytes).sure, false);
    within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": bytes } }, (root) => {
      assert.match(setup(root, "resave").text, /^\.env\.local isn't saved as UTF-8, and this script can't tell for sure which of its lines are UTF-16, so it stays as it is\. Open it in Notepad, type again any line that shows odd characters/);
      assert.deepEqual(readFileSync(join(root, ".env.local")), bytes);
      // The evals stop, and say which file to mend.
      const { code, text } = run(root, "eval");
      assert.equal(code, 1);
      assert.match(text, /saved as UTF-16 \("Unicode"\).*Open \.env\.local in Notepad, type again any line that shows odd characters/);
    });
  }
  // The same characters in a comment or a value, or after a line end, come back as written.
  const clear = [
    [head, `# ${c(0x4e0a, 0x6d77)}\r\n${key}\r\n`],
    [head, `# ${c(0x1f60a)} ok\r\nTEAM_NAME=${c(0xa97, 0xac1, 0xa9c, 0xab0, 0xabe, 0xaa4, 0xac0)}\r\n${key}\r\n`],
    [Buffer.concat([bom16("A=1\r\n"), Buffer.from("B=22\n")]), `# ${c(0x2500, 0x2500)} keys\r\n${key}\r\n`],
  ];
  for (const [before, added] of clear) {
    const bytes = Buffer.concat([before, u16(added)]);
    within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": bytes } }, (root) => {
      assert.equal(setup(root, "resave").text, "Re-saved .env.local as UTF-8, so eve can read all of it.");
      const start = before[0] === 0xff ? Buffer.from(before.subarray(2, 12).toString("utf16le") + before.subarray(12).toString("latin1")) : before;
      assert.deepEqual(readFileSync(join(root, ".env.local")), Buffer.concat([start, Buffer.from(added)]));
      assert.equal(run(root, "eval").code, 0);
    });
  }
  // A UTF-16 value that ends in such a character, then a line cmd added: back as written. So is a
  // whole "UTF-16 BE" file, a Gurmukhi word with a line end before Git Bash's line, empty lines
  // Git Bash added after a UTF-16 line end (two LF bytes read as a Gurmukhi letter too), and a key
  // cmd added to an empty "Unicode" file (Notepad saves just the byte-order mark), PowerShell 5's
  // empty line ("" >>) and a key after a last line with no line end (also the only line of a file
  // saved as "UTF-8 with BOM"), a line end cmd added after a last line in Korean, a commented-out
  // setting cmd added after a UTF-16 line end, and a Gujarati comment that names a setting.
  const tails = [
    [Buffer.concat([bom16(`A=1\r\nTEAM_NAME=${c(0x4e0a, 0x6d77)}\r\n`), Buffer.from(`${key}\r\n`)]), `A=1\r\nTEAM_NAME=${c(0x4e0a, 0x6d77)}\r\n${key}\r\n`],
    [be16(`A=1\r\nTEAM_NAME=${c(0x4e2d, 0x6587)}\r\n${key}\r\n`), `A=1\r\nTEAM_NAME=${c(0x4e2d, 0x6587)}\r\n${key}\r\n`],
    [Buffer.concat([bom16(`A=1\r\nTEAM_NAME=${c(0xa20, 0xa3e, 0xa15, 0xa41, 0xa30)}\r\n`), Buffer.from(`${key}\n`)]), `A=1\r\nTEAM_NAME=${c(0xa20, 0xa3e, 0xa15, 0xa41, 0xa30)}\r\n${key}\n`],
    [Buffer.concat([bom16("A=1\r\nTEAM_NAME=Acme\r\n"), Buffer.from(`\n\n${key}\n`)]), `A=1\r\nTEAM_NAME=Acme\r\n\n\n${key}\n`],
    [Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${key}\r\n`)]), `${key}\r\n`],
    [Buffer.concat([Buffer.from("TEAM_NAME=Acme"), u16(`\r\n${key}\r\n`)]), `TEAM_NAME=Acme\r\n${key}\r\n`],
    [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("ALERTS_WEBHOOK_SECRET=abc"), u16(`\r\n${key}\r\n`)]), `ALERTS_WEBHOOK_SECRET=abc\r\n${key}\r\n`],
    [Buffer.concat([bom16(`A=1\r\nTEAM_NAME=${c(0xc11c, 0xc6b8)}`), Buffer.from(`\r\n${key}\r\n`)]), `A=1\r\nTEAM_NAME=${c(0xc11c, 0xc6b8)}\r\n${key}\r\n`],
    [Buffer.concat([bom16(`A=1\r\n${key}\r\n`), Buffer.from("# EVE_URL=http://127.0.0.1:2001\r\n")]), `A=1\r\n${key}\r\n# EVE_URL=http://127.0.0.1:2001\r\n`],
    [bom16(`# ${c(0xab8, 0xacd, 0xaa5, 0xabe, 0xaa8, 0xabf, 0xa95)} EVE_URL=http://127.0.0.1:2000\r\n${key}\r\n`), `# ${c(0xab8, 0xacd, 0xaa5, 0xabe, 0xaa8, 0xabf, 0xa95)} EVE_URL=http://127.0.0.1:2000\r\n${key}\r\n`],
  ];
  for (const [bytes, expected] of tails) {
    within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": bytes } }, (root) => {
      assert.equal(setup(root, "resave").text, "Re-saved .env.local as UTF-8, so eve can read all of it.");
      assert.equal(read(root, ".env.local"), expected);
    });
  }
  // A note PowerShell's >> added (U+2020, "\u2020") that reads as two spaces after an empty EVE_URL=:
  // eve reads a setting with only spaces after its "=" as the next line, so the file stays as it is.
  const blanks = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("# n\r\nEVE_URL="), u16(`${c(0x2020)}\r\nEVE_URL=http://localhost:3000\r\n`)]);
  assert.equal(readEnvBytes(blanks).swallows, "EVE_URL");
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": blanks } }, (root) => {
    assert.match(setup(root, "resave").text, /^\.env\.local isn't saved as UTF-8, and once re-saved, eve would read the line after EVE_URL= as its value/);
    assert.deepEqual(readFileSync(join(root, ".env.local")), blanks);
  });
  // The same with a space and the CR CR LF line ends a file gets when its line ends are converted
  // twice: the key's line would be EVE_URL's value.
  const twice = Buffer.concat([Buffer.from([0xff, 0xfe]), u16(`EVE_URL= \r\r\n${key}\r\r\n`)]);
  assert.equal(readEnvBytes(twice).swallows, "EVE_URL");
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": twice } }, (root) => {
    assert.match(setup(root, "resave").text, /^\.env\.local isn't saved as UTF-8, and once re-saved, eve would read the line after EVE_URL= as its value/);
    assert.deepEqual(readFileSync(join(root, ".env.local")), twice);
  });
  // A note in Greek that cmd added in code page 437 (which writes "?" for most Greek letters) right
  // after a UTF-16 last line with no line end reads as UTF-16 too, glued onto the key before it
  // ("test-anthropic-1" and U+2023 U+3F3F U+3FEE U+3FEB), and they could be part of the value as
  // written, so the file stays as it is. So does a file where cmd wrote an arrow there as the byte
  // 1A (code page 437), which reads as U+201A with the space after it.
  const glued = Buffer.concat([bom16(`# ${c(0x2014)} prod\nANTHROPIC_API_KEY=test-anthropic-1`), Buffer.from("# ??\xee?\xeb?\r\n", "latin1"), u16("AI_GATEWAY_API_KEY=test-gateway-value-123\r\n")]);
  assert.equal(readEnvBytes(glued).odd, "ANTHROPIC_API_KEY");
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": glued } }, (root) => {
    assert.match(setup(root, "resave").text, /^\.env\.local isn't saved as UTF-8, and once re-saved, ANTHROPIC_API_KEY would have characters in its value \(such as Chinese or Korean ones\) that bytes another tool added right after its line can read as/);
    assert.deepEqual(readFileSync(join(root, ".env.local")), glued);
  });
  const arrow = Buffer.concat([bom16(key), Buffer.from("\x1a X=1 \r\n", "latin1")]);
  assert.equal(readEnvBytes(arrow).odd, "AI_GATEWAY_API_KEY");
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": arrow } }, (root) => {
    assert.match(setup(root, "resave").text, /^\.env\.local isn't saved as UTF-8, and once re-saved, AI_GATEWAY_API_KEY would have characters in its value/);
    assert.deepEqual(readFileSync(join(root, ".env.local")), arrow);
  });
  // A value with a NUL byte, which eve cuts short now, that once re-saved wouldn't start as eve reads
  // it now (the note 大 read as the letters 'Y): the file stays as it is.
  const cut = Buffer.concat([Buffer.from("ALERTS_WEBHOOK_SECRET=s3cret-422\r\nONCALL_NOTIFY_URL= "), u16(`${c(0x5927)} #\r\n${c(0x2027)}\r\n${key}\r\n`)]);
  assert.equal(readEnvBytes(cut).keeps, false);
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": cut } }, (root) => {
    assert.match(setup(root, "resave").text, /^\.env\.local isn't saved as UTF-8, and re-saving it here would change a setting eve reads in it now, so it stays as it is/);
    assert.deepEqual(readFileSync(join(root, ".env.local")), cut);
  });
});

test("re-saving never lets an empty line hide a key eve reads now, and a file eve reads in full doesn't stop the run", () => {
  const u16 = (part) => Buffer.from(part, "utf16le");
  const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  // PowerShell's `type .env.example > .env.local` saves a UTF-16 copy, empty key line included; and a
  // "UTF-8 with BOM" file whose first line is the empty key. The key is in .env, where eve reads it.
  const copies = [
    Buffer.concat([Buffer.from([0xff, 0xfe]), u16(example.replace(/\n/g, "\r\n"))]),
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("AI_GATEWAY_API_KEY=\nALERTS_WEBHOOK_SECRET=s\n")]),
  ];
  for (const bytes of copies) {
    within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env": `AI_GATEWAY_API_KEY=${SECRET}\n`, ".env.local": bytes } }, (root) => {
      assert.equal(run(root, "dev").code, 0);
      const { text } = setup(root, "resave");
      assert.equal(text, "Re-saved .env.local as UTF-8, so eve can read all of it.\nLeft out the empty AI_GATEWAY_API_KEY= line in .env.local: eve would read it once re-saved, and it would hide the value in .env.");
      assert.doesNotMatch(read(root, ".env.local"), /^AI_GATEWAY_API_KEY=/m);
      assert.match(run(root, "eval").text, /model access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\)/);
    });
  }
  // The same with .env saved as UTF-16 too (PowerShell's `echo ... > .env`): both are re-saved, and the
  // empty line goes, though eve can't read the key in .env until then.
  const both = { "agent/agent.ts": SHIPPED, ".env.local": copies[0], ".env": Buffer.concat([Buffer.from([0xff, 0xfe]), u16(`AI_GATEWAY_API_KEY=${SECRET}\r\n`)]) };
  within({ installed: true, files: both }, (root) => {
    assert.equal(run(root, "dev").code, 1);
    const { text } = setup(root, "resave");
    assert.equal(text, "Re-saved .env.local as UTF-8, so eve can read all of it.\nLeft out the empty AI_GATEWAY_API_KEY= line in .env.local: eve would read it once re-saved, and it would hide the value in .env.\nRe-saved .env as UTF-8, so eve can read all of it.");
    assert.doesNotMatch(read(root, ".env.local"), /^AI_GATEWAY_API_KEY=/m);
    assert.equal(read(root, ".env"), `AI_GATEWAY_API_KEY=${SECRET}\r\n`);
    const after = run(root, "eval");
    assert.equal(after.code, 0);
    assert.match(after.text, /model access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\)/);
    assert.ok(!text.includes(SECRET) && !after.text.includes(SECRET));
  });
  // A line cmd added after that empty UTF-16 line starts with its NUL, so eve misses it: the check
  // says some lines are UTF-16, not the whole file, and resave mends it.
  const afterEmpty = Buffer.concat([Buffer.from(`AI_GATEWAY_API_KEY=${SECRET}\r\n`), u16("\r\n"), Buffer.from("EVE_URL=http://127.0.0.1:2001\r\n")]);
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": afterEmpty } }, (root) => {
    const { code, text } = run(root, "dev");
    assert.equal(code, 1);
    assert.match(text, /Some lines of \.env\.local are saved as UTF-16 \("Unicode"\) and others aren't, as echo \.\.\. >> in Windows PowerShell leaves a file, so eve misses EVE_URL\. Run npm run setup -- resave/);
    assert.doesNotMatch(text, /Notepad/);
    assert.equal(setup(root, "resave").text, "Re-saved .env.local as UTF-8, so eve can read all of it.");
    assert.equal(read(root, ".env.local"), `AI_GATEWAY_API_KEY=${SECRET}\r\n\r\nEVE_URL=http://127.0.0.1:2001\r\n`);
    assert.equal(run(root, "eval").code, 0);
    assert.ok(!text.includes(SECRET));
  });
  // PowerShell's `"" >> .env.local` adds an empty UTF-16 line, and a stray NUL can end a file: eve reads every setting.
  for (const bytes of [Buffer.concat([Buffer.from(`AI_GATEWAY_API_KEY=${SECRET}\n`), u16("\r\n")]), Buffer.from(`AI_GATEWAY_API_KEY=${SECRET}\n\0`)]) {
    within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": bytes } }, (root) => {
      assert.equal(run(root, "dev").code, 0);
      assert.match(run(root, "eval").text, /^preflight: ok .*model access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\.local\)/);
    });
  }
});

test("names such as constructor or toString in an env file are read like any other", () => {
  const key = `AI_GATEWAY_API_KEY=${SECRET}`;
  const lines = "NOTE= \nconstructor=1\n__proto__=2\ntoString=3\n";
  const plain = Buffer.from(`${key}\n${lines}`);
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${key}\r\n${lines.replace(/\n/g, "\r\n")}`, "utf16le")]);
  assert.equal(readEnvBytes(plain).values.toString, "3");
  assert.equal(readEnvBytes(utf16).swallows, "NOTE");
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": plain } }, (root) => {
    assert.equal(run(root, "dev").code, 0);
    assert.equal(run(root, "eval").code, 0);
  });
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": utf16 } }, (root) => {
    assert.equal(run(root, "dev").code, 1);
    assert.match(setup(root, "resave").text, /^\.env\.local isn't saved as UTF-8, and once re-saved, eve would read the line after NOTE= as its value/);
    assert.deepEqual(readFileSync(join(root, ".env.local")), utf16);
  });
});

test("npm run setup -- gateway removes every empty line that hides the key, and readies a key line in a linked folder", () => {
  const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  // .env.local copied from .env.example, and an empty line in .env.development too, over the key in .env.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": example, ".env.development": "AI_GATEWAY_API_KEY=\n", ".env": `AI_GATEWAY_API_KEY=${SECRET}\n` } }, (root) => {
    const { text, opened } = setup(root, "gateway");
    assert.match(text, /Removed the empty AI_GATEWAY_API_KEY= line from \.env\.local: it hid the key in \.env\.\nRemoved the empty AI_GATEWAY_API_KEY= line from \.env\.development: it hid the key in \.env\.\nModel access: AI Gateway key \(AI_GATEWAY_API_KEY in \.env\)\./);
    assert.deepEqual(opened, []);
    assert.doesNotMatch(read(root, ".env.local"), /^AI_GATEWAY_API_KEY=/m);
    assert.equal(read(root, ".env.development"), "");
    assert.equal(run(root, "eval").code, 0);
    assert.ok(!text.includes(SECRET));
  });
  // A folder linked to a Vercel project, with no /login choice saved: the link works, and the key's line is ready.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".vercel/project.json": JSON.stringify({ projectId: "prj_test", orgId: "team_test" }) } }, (root) => {
    const { text, opened } = setup(root, "gateway");
    assert.match(text, /Model access: AI Gateway through this folder's Vercel project link\.\nTo use a Vercel AI Gateway key instead, put it after AI_GATEWAY_API_KEY= in \.env\.local and run npm run setup -- gateway again\./);
    assert.equal(read(root, ".env.local"), "AI_GATEWAY_API_KEY=\n");
    assert.deepEqual(opened, []);
    assert.equal(existsSync(join(root, ".eve", "provider.json")), false);
    assert.equal(run(root, "eval").code, 0);
  });
});

test("npm run setup keeps each line's own line end in a file with both kinds", () => {
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": "ALERTS_WEBHOOK_SECRET=abc\r\nEVE_URL=http://127.0.0.1:2000\n# OPENAI_API_KEY=\r\n" } }, (root) => {
    setup(root, "openai");
    assert.equal(read(root, ".env.local"), "ALERTS_WEBHOOK_SECRET=abc\r\nEVE_URL=http://127.0.0.1:2000\nOPENAI_API_KEY=\r\n");
  });
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": "ALERTS_WEBHOOK_SECRET=abc\nAGENT_MODEL=chatgpt\nEVE_URL=x\r\n" } }, (root) => {
    setup(root, "chatgpt");
    assert.equal(read(root, ".env.local"), "ALERTS_WEBHOOK_SECRET=abc\nEVE_URL=x\r\n");
  });
});

test("npm run setup keeps Windows line ends and bytes saved in another code page", () => {
  const ansi = (text) => Buffer.concat([Buffer.from("# caf"), Buffer.from([0xe9]), Buffer.from(text)]);
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": ansi("\r\nAGENT_MODEL=chatgpt\r\n# OPENAI_API_KEY=\r\n") } }, (root) => {
    const { text } = setup(root, "openai");
    assert.match(text, /Removed the old AGENT_MODEL line from \.env\.local/);
    assert.deepEqual(readFileSync(join(root, ".env.local")), ansi("\r\nOPENAI_API_KEY=\r\n"));
  });
  // Without an AGENT_MODEL line, a file without a last line end isn't touched for it.
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.local": `AI_GATEWAY_API_KEY=${SECRET}` } }, (root) => {
    const { text } = setup(root, "gateway");
    assert.doesNotMatch(text, /AGENT_MODEL/);
    assert.equal(read(root, ".env.local"), `AI_GATEWAY_API_KEY=${SECRET}`);
  });
});

test("the evals' stop names the files eve skips, and an AI Gateway key agent.ts doesn't call is pointed out", () => {
  within({ installed: true, files: { "agent/agent.ts": SHIPPED, ".env.txt": `AI_GATEWAY_API_KEY=${SECRET}\n`, ".env.example": `AI_GATEWAY_API_KEY=${SECRET}\n` } }, (root) => {
    const { code, text } = run(root, "eval");
    assert.equal(code, 1);
    assert.match(text, /eve doesn't read the file "\.env\.txt"\. If your settings are in it, rename it to \.env\.local\./);
    assert.match(text, /\.env\.example has a value for AI_GATEWAY_API_KEY\./);
    assert.ok(!text.includes(SECRET));
  });
  within({ installed: true, files: { "agent/agent.ts": EVE_CHATGPT, ".env.local": `AI_GATEWAY_API_KEY=${SECRET}\n` } }, (root) => {
    const { code, text } = run(root, "dev");
    assert.equal(code, 0);
    assert.match(text, /warning: AI_GATEWAY_API_KEY \(\.env\.local\) isn't used: agent\/agent\.ts calls chatgpt\(\)\. npm run setup -- gateway switches to the AI Gateway line\./);
    assert.ok(!text.includes(SECRET));
  });
});
