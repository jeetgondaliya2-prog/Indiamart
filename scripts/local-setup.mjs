// Local setup helpers behind scripts/preflight.mjs (runs before dev, eval, test and deploy) and
// scripts/setup.mjs (`npm run setup -- gateway|openai|anthropic|chatgpt|reset`). No dependencies:
// the preflight has to run before `npm install`. Nothing here prints a setting's value, only its name.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as util from "node:util";

/** The env files `eve dev` and `eve eval` read (eve 1.10), highest precedence first. */
export const ENV_FILES = [".env.development.local", ".env.local", ".env.development", ".env"];

/** Where a setting comes from when the terminal sets it, as the preflight's messages say it. */
const SHELL = "your terminal's environment";

/** The settings that decide how the agent reaches its model. AGENT_MODEL is read only to say it's no longer used. */
const MODEL_SETTINGS = ["AI_GATEWAY_API_KEY", "VERCEL_OIDC_TOKEN", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "AGENT_MODEL"];

/** The connections eve's /login saves in .eve/provider.json, with the names its menu shows. */
const CONNECTION_LABELS = {
  vercel: "Vercel Account",
  "ai-gateway-key": "Vercel AI Gateway API Key",
  chatgpt: "ChatGPT Subscription",
  openai: "OpenAI API Key",
  anthropic: "Anthropic API Key",
  "vercel-cli": "Vercel CLI login",
  "ai-gateway-project": "Vercel project link",
};

/** The model line agent/agent.ts ships with: AI Gateway, which a Vercel deployment needs. */
export const GATEWAY_MODEL = "openai/gpt-6-luna-fast";

/** How agent.ts can reach its model: the eve helper it calls (none for AI Gateway) and the key that helper reads. */
const ROUTES = {
  gateway: { key: "AI_GATEWAY_API_KEY", what: "a Vercel AI Gateway key" },
  openai: { module: "eve/models/openai", key: "OPENAI_API_KEY", what: "an OpenAI API key" },
  anthropic: { module: "eve/models/anthropic", key: "ANTHROPIC_API_KEY", what: "an Anthropic API key" },
  chatgpt: { module: "eve/models/openai", what: "a ChatGPT Plus or Pro sign-in on this computer" },
};

/** The ways to give a folder model access, as printed by the preflight. The README says the same. */
export const MODEL_SETUP_STEPS = [
  "Use whatever model access you have. Either start the chat, connect in its /login menu, then press Ctrl+C:",
  "",
  "    npm run dev",
  "",
  "or set it up from here (for a key, it readies the key's line in .env.local, or in the env file",
  "that already has one, and opens that file in Notepad on Windows):",
  "",
  "    npm run setup -- gateway      a Vercel AI Gateway key",
  "    npm run setup -- openai       an OpenAI API key",
  "    npm run setup -- anthropic    an Anthropic API key",
  "    npm run setup -- chatgpt      a ChatGPT Plus or Pro sign-in on this computer",
  "",
  ".env.local isn't in the zip, so a new folder needs this again.",
].join("\n");

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** The Node.js major version eve needs: from eve's own `engines` once installed, else 24. */
export function requiredNodeMajor(root) {
  const range = readJson(join(root, "node_modules", "eve", "package.json"))?.engines?.node;
  const match = typeof range === "string" ? /(\d+)/.exec(range) : null;
  return match ? Number(match[1]) : 24;
}

/** Packages from package.json that aren't in node_modules. */
export function missingPackages(root) {
  const pkg = readJson(join(root, "package.json")) ?? {};
  const installed = (name) => existsSync(join(root, "node_modules", ...name.split("/"), "package.json"));
  const missing = Object.keys(pkg.dependencies ?? {}).filter((name) => !installed(name));
  const missingDev = Object.keys(pkg.devDependencies ?? {}).filter((name) => !installed(name));
  // An install that stopped halfway can leave the package without its `eve` command.
  const bin = join(root, "node_modules", ".bin");
  const hasEveCommand = ["eve", "eve.cmd", "eve.ps1", "eve.exe"].some((file) => existsSync(join(bin, file)));
  if (pkg.dependencies?.eve && !missing.includes("eve") && !hasEveCommand) missing.push("the eve command");
  return { missing, missingDev };
}

/** The installed eve version, when it is outside package.json's `^x.y.z` range. */
export function eveVersionMismatch(root) {
  const wanted = readJson(join(root, "package.json"))?.dependencies?.eve;
  const installed = readJson(join(root, "node_modules", "eve", "package.json"))?.version;
  const range = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(wanted ?? "");
  const actual = /^(\d+)\.(\d+)\.(\d+)/.exec(installed ?? "");
  if (!range || !actual) return undefined;
  const [major, minor, patch] = range.slice(1).map(Number);
  const [aMajor, aMinor, aPatch] = actual.slice(1).map(Number);
  const ok = aMajor === major && (aMinor > minor || (aMinor === minor && aPatch >= patch));
  return ok ? undefined : { wanted, installed };
}

/**
 * Parses env text like eve does (node:util parseEnv), with a fallback for old Node.js, into an object
 * with no prototype: a name such as "constructor" never reads as something every object has.
 */
export function parseEnvText(text) {
  const values = Object.create(null);
  if (typeof util.parseEnv === "function") return Object.assign(values, util.parseEnv(text));
  for (const line of text.split(/\r?\n/)) {
    const match = /^[ \t]*(?:export[ \t]+)?([^\s=#]+)[ \t]*=[ \t]*(.*?)[ \t]*$/.exec(line);
    if (match) values[match[1]] = match[2].replace(/^(["'`])([\s\S]*)\1$/, "$2");
  }
  return values;
}

/** A setting's name as people write it; a line saved as UTF-16, or a byte-order mark, read as UTF-8 never gives one. */
const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

/**
 * What a character costs in the search for an env file's encodings (splitRuns), by how unlikely it
 * is in text someone wrote: a NUL or another control character, an unassigned or private-use code
 * point, half a surrogate pair, a byte that isn't UTF-8 (a Windows code page, where an accented
 * letter is one byte, such as E9).
 */
const COST = {
  nul8: 12, // a NUL byte in one-byte text: UTF-16 read one byte at a time has one for each ASCII character
  nul16: 40, // U+0000 in UTF-16
  control: 15, // any other control character but tab, CR and LF
  tab: 1,
  bareCr: 4, // a CR without an LF after it: in one-byte text, often half of a UTF-16 character
  rarePunct: 1.5, // ASCII punctuation seldom written in an env file (RARE_ASCII): often half of a UTF-16 character
  invalid: 5, // a byte that isn't part of a UTF-8 character
  utf8: 0.2, // a UTF-8 character outside ASCII: random bytes seldom make one
  odd: 15, // an unassigned or private-use code point
  bom: 3, // U+FEFF after the start of the file
  latin1: 1, // U+00A0 to U+00FF in UTF-16
  other: 1, // any other UTF-16 character ...
  sameScript: 0.4, // ... or one right after a character of the same script (Han, Devanagari, ...)
  lineByte: 3, // ... else one with LF or CR as its second byte (U+0Axx, U+0Dxx): a one-byte line end read as UTF-16 ...
  lowLineByte: 2, // ... or as its first byte (U+xx0A, U+xx0D)
  broken: 30, // half a surrogate pair, or a last byte without its pair
  oneChar: 1.5, // a line end after exactly one one-byte character: how UTF-16 U+0Axx reads one byte at a time
  start16: 6, // a file that starts in UTF-16 without a byte-order mark (Notepad and PowerShell write one)
};

/** ASCII punctuation seldom written in an env file (COST.rarePunct). */
const RARE_ASCII = new Set(Buffer.from(",;!$%&()*+<>?@[]^\\`{|}~", "latin1"));

/**
 * What a change of encoding costs: where a line starts (appended lines start one), or once in the
 * middle of a line (where a file without a last line end, as Notepad saves it, got lines appended).
 * A run that a change started and that ends the file without a line end costs `end8` or `end16`:
 * every way of appending a line ends it. `asciiPair` is added for a UTF-16 character both of whose
 * bytes are printable ASCII, which two ASCII characters explain as well (Chinese text has many), and
 * `pairRun` for one right after another. Right at a change of encoding, a UTF-16 character costs
 * `edgePair` or `edgeLine`, and one-byte text that starts with LF `blankStart` (see splitRuns).
 * Two settings, one quick to change encoding and wary of such characters, one slow to change and
 * not wary: a split they both find is clear, and when they differ the file isn't re-saved.
 */
const SWITCH = [
  { lineStart: 0.5, midLine: 2, end8: 4, end16: 25, asciiPair: 1, pairRun: 1, edgePair: 4, edgeLine: 4, blankStart: 3 },
  { lineStart: 2, midLine: 3.5, end8: 15, end16: 40, asciiPair: 0.3, pairRun: 1, edgePair: 4, edgeLine: 4, blankStart: 3 },
];

/**
 * How much more any other reading of a mixed env file must cost, in both settings, for this script to
 * re-save it (splitRuns' margin). On files as Notepad, PowerShell, cmd and Git Bash leave them, with
 * text in many scripts: below 4, some were read wrong; above 5, many plain ones were refused.
 */
const MARGIN = 4.5;

/** An env file with NUL bytes beyond this size isn't split up: nobody wrote one that long. */
const SPLIT_LIMIT = 1 << 16;

const NOT_TEXT = /[\p{Cn}\p{Co}\p{Cs}]/u;
const SCRIPTS = ["Latin", "Greek", "Cyrillic", "Armenian", "Hebrew", "Arabic", "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala", "Thai", "Lao", "Tibetan", "Myanmar", "Georgian", "Hangul", "Ethiopic", "Khmer", "Hiragana", "Katakana", "Han", "Common", "Inherited"].map((name) => [name, new RegExp(`\\p{Script=${name}}`, "u")]);
const scriptCache = new Map();
function scriptOf(code) {
  if (!scriptCache.has(code)) scriptCache.set(code, SCRIPTS.find(([, script]) => script.test(String.fromCharCode(code)))?.[0]);
  return scriptCache.get(code);
}

/** The one-byte character at `i`: a UTF-8 character, or a single byte that isn't one (a Windows code page). */
function oneByteChar(bytes, i) {
  const b = bytes[i];
  if (b === 0x0a) return { len: 1, cost: 0, lf: true };
  if (b === 0x0d) return { len: 1, cost: bytes[i + 1] === 0x0a ? 0 : COST.bareCr, cr: true };
  if (b < 0x80) return { len: 1, cost: b >= 0x20 && b < 0x7f ? (RARE_ASCII.has(b) ? COST.rarePunct : 0) : b === 0x09 ? COST.tab : b === 0 ? COST.nul8 : COST.control };
  const need = b >= 0xc2 && b <= 0xdf ? 1 : b >= 0xe0 && b <= 0xef ? 2 : b >= 0xf0 && b <= 0xf4 ? 3 : 0;
  if (need === 0 || i + need >= bytes.length) return { len: 1, cost: COST.invalid };
  let code = b & [0, 0x1f, 0x0f, 0x07][need];
  for (let k = 1; k <= need; k++) {
    if ((bytes[i + k] & 0xc0) !== 0x80) return { len: 1, cost: COST.invalid };
    code = (code << 6) | (bytes[i + k] & 0x3f);
  }
  if (code < [0, 0x80, 0x800, 0x10000][need] || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff) return { len: 1, cost: COST.invalid };
  const cost = code === 0xfeff ? COST.bom : code <= 0x9f ? COST.control : NOT_TEXT.test(String.fromCodePoint(code)) ? COST.odd : COST.utf8;
  return { len: need + 1, cost };
}

/** The UTF-16 (little-endian) character at `i`. */
function twoByteChar(bytes, i) {
  if (i + 1 >= bytes.length) return { len: 1, cost: COST.broken, broken: true };
  const unit = bytes[i] | (bytes[i + 1] << 8);
  if (unit === 0x0a) return { len: 2, cost: 0, lf: true };
  if (unit === 0x0d) return { len: 2, cost: bytes[i + 2] === 0x0a && bytes[i + 3] === 0 ? 0 : COST.bareCr, cr: true };
  if (unit >= 0xd800 && unit <= 0xdbff && i + 3 < bytes.length) {
    const low = bytes[i + 2] | (bytes[i + 3] << 8);
    if (low >= 0xdc00 && low <= 0xdfff) {
      const code = 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00);
      return { len: 4, cost: NOT_TEXT.test(String.fromCodePoint(code)) ? COST.odd : COST.other };
    }
  }
  if (unit >= 0xd800 && unit <= 0xdfff) return { len: 2, cost: COST.broken, broken: true };
  if (unit < 0x7f) return { len: 2, cost: unit >= 0x20 ? 0 : unit === 0x09 ? COST.tab : unit === 0 ? COST.nul16 : COST.control };
  if (unit <= 0x9f) return { len: 2, cost: COST.control };
  if (unit === 0xfeff) return { len: 2, cost: COST.bom };
  const pair = bytes[i] >= 0x20 && bytes[i] < 0x7f && bytes[i + 1] >= 0x20 && bytes[i + 1] < 0x7f;
  if (NOT_TEXT.test(String.fromCharCode(unit))) return { len: 2, cost: COST.odd, pair };
  if (unit <= 0xff) return { len: 2, cost: COST.latin1 };
  const lineByte = unit >> 8 === 0x0a || unit >> 8 === 0x0d;
  const lowLineByte = (unit & 0xff) === 0x0a || (unit & 0xff) === 0x0d;
  return { len: 2, cost: COST.other, pair, script: scriptOf(unit), lineByte, lowLineByte };
}

// The search's states: the encoding, whether it has changed yet, and where in a line it is.
// One-byte text (0 to 5): at a line start (0), after exactly one character (1), further on (2).
// UTF-16 (6 to 9): at a line start (0), further on (1).
const STATES = 10;
const oneByteState = (changed, spot) => changed * 3 + spot;
const twoByteState = (changed, spot) => 6 + changed * 2 + spot;
const isTwoByte = (state) => state >= 6;
const hasChanged = (state) => (state >= 6 ? (state - 6) >> 1 : state >= 3 ? 1 : 0);
const lineSpot = (state) => (state >= 6 ? (state - 6) & 1 : state % 3);

/**
 * The cheapest split of `bytes`, from `start`, into one-byte and UTF-16 runs for one SWITCH setting,
 * as a shortest path over (byte offset, state): { runs: [{ twoByte, from, to, midLine }], broken,
 * cost, margin }. `margin`: how much more the cheapest reading costs that reads some byte otherwise
 * (in the other encoding, or as UTF-16 from the other side of a character); when two readings cost
 * about the same, this script can't tell which one is the file.
 */
function splitRuns(bytes, start, starts, costs, chars) {
  const n = bytes.length;
  const size = (n + 1) * STATES;
  const arrive = new Float64Array(size).fill(Infinity); // the cheapest way to (offset, state) by a character
  const leave = new Float64Array(size).fill(Infinity); // ... or by a change of encoding there
  const cameBy = new Uint8Array(size).fill(255); // (length - 1) << 4 | the state before; 254 where the search starts
  const switchedFrom = new Uint8Array(size); // the state before a change of encoding here, plus 1
  const stepLen = new Uint8Array(size); // the character read from (offset, state): its length (0: none) ...
  const stepTo = new Uint8Array(size); // ... the state after it ...
  const stepCost = new Float64Array(size); // ... and what it costs
  for (const [state, cost] of starts) {
    arrive[start * STATES + state] = cost;
    cameBy[start * STATES + state] = 254;
  }
  const switchTo = (state) => (isTwoByte(state) ? oneByteState(1, 0) : twoByteState(1, 0));
  // A UTF-16 character right at a change of encoding costs `edgePair` when both its bytes are
  // printable ASCII (two one-byte characters read in the wrong encoding), unless the character on its
  // other side is of the same script and not such a pair itself (a word), and `edgeLine` when one of
  // its bytes is a line end.
  const edgeOf = (char, inner) => (char.pair && !(char.script !== undefined && inner?.script === char.script && !inner.pair) ? costs.edgePair : 0) + (char.lineByte || char.lowLineByte ? costs.edgeLine : 0);
  // From UTF-16 to one-byte text: the UTF-16 character before, and `blankStart` when the one-byte
  // text starts with LF (the first byte of a UTF-16 character U+xx0A). The other way: the character after.
  const edge = (i, state) =>
    isTwoByte(state)
      ? (i >= start + 2 ? edgeOf(chars.two(i - 2), i >= start + 4 ? chars.two(i - 4) : undefined) : 0) + (bytes[i] === 0x0a ? costs.blankStart : 0)
      : edgeOf(chars.two(i), i + 3 < n ? chars.two(i + 2) : undefined);
  // A change of encoding where a line starts, or once (before any other) in the middle of one.
  const switchCost = (i, state) => (i === 0 || i === n ? Infinity : (lineSpot(state) === 0 ? costs.lineStart : hasChanged(state) ? Infinity : costs.midLine) + edge(i, state));
  for (let i = start; i <= n; i++) {
    const at = i * STATES;
    for (let state = 0; state < STATES; state++) leave[at + state] = arrive[at + state];
    for (let state = 0; state < STATES; state++) {
      const cost = arrive[at + state] + switchCost(i, state);
      const to = switchTo(state);
      if (cost < leave[at + to]) {
        leave[at + to] = cost;
        switchedFrom[at + to] = state + 1;
      }
    }
    if (i === n) break;
    for (let state = 0; state < STATES; state++) {
      if (leave[at + state] === Infinity) continue;
      const changed = hasChanged(state);
      const spot = lineSpot(state);
      let char, cost, to;
      if (isTwoByte(state)) {
        char = chars.two(i);
        cost = char.cost + (char.pair ? costs.asciiPair + (spot === 1 && i >= 2 && chars.two(i - 2).pair ? costs.pairRun : 0) : 0);
        if (char.script !== undefined && spot === 1 && i >= 2 && chars.two(i - 2).script === char.script) cost += COST.sameScript - COST.other;
        else if (char.lineByte) cost += COST.lineByte;
        else if (char.lowLineByte) cost += COST.lowLineByte;
        to = twoByteState(changed, char.lf ? 0 : 1);
      } else {
        char = chars.one(i);
        cost = char.cost + (char.lf && spot === 1 ? COST.oneChar : 0);
        to = oneByteState(changed, char.lf ? 0 : char.cr || spot > 0 ? 2 : 1);
      }
      const next = i + char.len;
      if (next > n) continue;
      stepLen[at + state] = char.len;
      stepTo[at + state] = to;
      stepCost[at + state] = cost;
      const total = leave[at + state] + cost;
      if (total < arrive[next * STATES + to]) {
        arrive[next * STATES + to] = total;
        cameBy[next * STATES + to] = ((char.len - 1) << 4) | state;
      }
    }
  }
  // UTF-16 that ends the file on a character whose second byte is a line end (U+0Axx, U+0Dxx) costs
  // `edgeLine` too: a one-byte line end read as half of a UTF-16 character.
  const endsOnLineByte = n - 2 >= start && (bytes[n - 1] === 0x0a || bytes[n - 1] === 0x0d);
  const endPenalty = (state) => {
    if (lineSpot(state) === 0) return 0;
    if (!isTwoByte(state)) return hasChanged(state) ? costs.end8 : 0;
    return (hasChanged(state) ? costs.end16 : 0) + (endsOnLineByte ? costs.edgeLine : 0);
  };
  let end = -1;
  let endCost = Infinity;
  for (let state = 0; state < STATES; state++) {
    const total = arrive[n * STATES + state] + endPenalty(state);
    if (total < endCost) {
      endCost = total;
      end = state;
    }
  }
  // Back from the end: the characters read in each encoding, and where it changed.
  const steps = [];
  const midLine = new Set();
  let broken = false;
  for (let i = n, state = end; ; ) {
    const from = switchedFrom[i * STATES + state];
    if (from !== 0) {
      if (lineSpot(from - 1) !== 0) midLine.add(i);
      state = from - 1;
    }
    const step = cameBy[i * STATES + state];
    if (step === 254) break;
    const len = (step >> 4) + 1;
    steps.push({ twoByte: isTwoByte(state), from: i - len, len });
    if (isTwoByte(state) && chars.two(i - len).broken) broken = true;
    i -= len;
    state = step & 15;
  }
  // The cheapest whole reading on from each (offset, state), from the end backwards ...
  const backLeave = new Float64Array(size).fill(Infinity);
  const backArrive = new Float64Array(size).fill(Infinity);
  for (let state = 0; state < STATES; state++) backArrive[n * STATES + state] = endPenalty(state);
  for (let i = n - 1; i >= start; i--) {
    const at = i * STATES;
    for (let state = 0; state < STATES; state++) {
      if (stepLen[at + state] !== 0) backLeave[at + state] = stepCost[at + state] + backArrive[(i + stepLen[at + state]) * STATES + stepTo[at + state]];
    }
    for (let state = 0; state < STATES; state++) backArrive[at + state] = Math.min(backLeave[at + state], switchCost(i, state) + backLeave[at + switchTo(state)]);
  }
  // ... gives, for each byte, the cheapest whole reading of it as one-byte text (0), or as UTF-16 from
  // an even (1) or an odd (2) offset.
  const through = new Float64Array(n * 3).fill(Infinity);
  for (let i = start; i < n; i++) {
    const at = i * STATES;
    for (let state = 0; state < STATES; state++) {
      const len = stepLen[at + state];
      if (len === 0) continue;
      const total = leave[at + state] + stepCost[at + state] + backArrive[(i + len) * STATES + stepTo[at + state]];
      const label = isTwoByte(state) ? 1 + (i & 1) : 0;
      for (let j = i; j < i + len; j++) if (total < through[j * 3 + label]) through[j * 3 + label] = total;
    }
  }
  let margin = Infinity;
  for (const { twoByte, from, len } of steps) {
    const label = twoByte ? 1 + (from & 1) : 0;
    for (let j = from; j < from + len; j++) {
      for (let other = 0; other < 3; other++) if (other !== label) margin = Math.min(margin, through[j * 3 + other] - endCost);
    }
  }
  const runs = [];
  for (let k = steps.length - 1; k >= 0; k--) {
    const { twoByte, from } = steps[k];
    const to = k > 0 ? steps[k - 1].from : n;
    const last = runs[runs.length - 1];
    if (last && last.twoByte === twoByte && last.to === from) last.to = to;
    else runs.push({ twoByte, from, to, midLine: midLine.has(from) });
  }
  return { runs, broken, cost: endCost, margin };
}

/** The first line end in `bytes` ("\r\n" or "\n"), or the last one with `last`. */
function lineEndIn(bytes, last = false) {
  const at = last ? bytes.lastIndexOf(0x0a) : bytes.indexOf(0x0a);
  if (at === -1) return undefined;
  return at > 0 && bytes[at - 1] === 0x0d ? "\r\n" : "\n";
}

/**
 * The file as UTF-8 from its runs: UTF-16 runs as UTF-8, one-byte runs as they are (an accented
 * letter saved in a Windows code page stays one byte), each without a byte-order mark. Where the encoding changed in
 * the middle of a line, the new run starts a line of its own (`broke`). `starts`: where each run's text starts.
 * `unreadLines`: the first line of each one-byte run after UTF-16 text or a UTF-16 byte-order mark,
 * which eve can't read as written (it starts with the NUL of a UTF-16 line end, or ends a UTF-16 line).
 */
function joinRuns(bytes, runs) {
  const parts = [];
  const twoByteText = [];
  const oneByteText = [];
  const unreadLines = [];
  const starts = [];
  let size = 0;
  let broke = false;
  let afterTwoByte = bytes[0] === 0xff && bytes[1] === 0xfe;
  for (const run of runs) {
    let piece;
    if (run.twoByte) {
      let text = bytes.subarray(run.from, run.to).toString("utf16le");
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      twoByteText.push(text);
      piece = Buffer.from(text, "utf8");
    } else {
      piece = bytes.subarray(run.from, run.to);
      if (piece[0] === 0xef && piece[1] === 0xbb && piece[2] === 0xbf) piece = piece.subarray(3);
      const text = piece.toString("utf8");
      oneByteText.push(text);
      if (afterTwoByte) unreadLines.push(text.split(/\r?\n/)[0]);
    }
    afterTwoByte = run.twoByte;
    const before = parts[parts.length - 1];
    if (run.midLine && before && piece.length > 0 && before[before.length - 1] !== 0x0a && piece[0] !== 0x0a && !(piece[0] === 0x0d && piece[1] === 0x0a)) {
      const eol = Buffer.from(lineEndIn(piece) ?? lineEndIn(Buffer.concat(parts), true) ?? "\n");
      parts.push(eol);
      size += eol.length;
      broke = true;
    }
    starts.push(size);
    if (piece.length > 0) parts.push(piece);
    size += piece.length;
  }
  // A UTF-16 line end counts as UTF-16 text (PowerShell's `"" >>` adds an empty line): the line after it starts with a NUL.
  const written = (texts) => texts.join("").trim() !== "";
  return { bytes: Buffer.concat(parts, size), starts, twoByteText, unreadLines, oneByteWritten: written(oneByteText), mixed: twoByteText.join("") !== "" && written(oneByteText), broke };
}

/** A blank line, a comment or a setting, as people write them in an env file. */
const CLEAN_LINE = /^[ \t]*(?:#.*|(?:export[ \t]+)?[A-Za-z_][A-Za-z0-9_.-]*[ \t]*=.*)?$/;

/** A line that sets one of the model settings, the line these instructions tell people to add. */
const KEY_LINE = new RegExp(`^(?:export[ \\t]+)?(?:${MODEL_SETTINGS.filter((name) => name !== "AGENT_MODEL").join("|")})[ \\t]*=`);

/** The settings this project reads (the model's, and the agent's own). */
const KNOWN_SETTINGS = [...MODEL_SETTINGS, "ALERTS_WEBHOOK_SECRET", "ONCALL_NOTIFY_URL", "EVE_URL"];
/**
 * Whether a value has a character that two bytes of one-byte text make when read as UTF-16, as the
 * bytes cmd or Git Bash add right after a UTF-16 last line with no line end can read: one with no NUL
 * byte, such as U+2023 for "# ", Chinese or Korean for bytes in a Windows code page, U+201A for the
 * byte cmd writes for an arrow in code page 437 and a space, or one past U+FFFF. Letters in ASCII and
 * Latin-1 (such as \u00e9) have a NUL byte, which cmd and Git Bash never write.
 */
const pairLike = (value) => [...value].some((ch) => ch.length > 1 || ((ch.charCodeAt(0) & 0xff) !== 0 && ch.charCodeAt(0) >> 8 !== 0));

/** A line that sets one of them, and one with "#" before it. */
const KNOWN_NAMES = KNOWN_SETTINGS.join("|");
const KNOWN_LINE = new RegExp(`^[ \\t]*(?:export[ \\t]+)?(?:${KNOWN_NAMES})[ \\t]*=`);
const KNOWN_COMMENT = new RegExp(`^[ \\t]*#[ \\t]*(?:export[ \\t]+)?(?:${KNOWN_NAMES})[ \\t]*=`);

/**
 * Whether a split of an env file reads like lines someone wrote: no UTF-16 character with a line end
 * as one of its bytes right at a change of encoding (a line end read as half of a character), no
 * one-byte text there that is such a character read one byte at a time (see lineCharAt), and where
 * the encoding changes (or one-byte text follows a UTF-16 byte-order mark) the nearest line before
 * and after it is blank, a comment or a setting.
 */
function cleanBoundaries(joined, runs, bom16, bytes) {
  const lineByteAt = (i) => {
    const unit = bytes[i] | (bytes[i + 1] << 8);
    return unit > 0xff && (unit < 0xd800 || unit > 0xdfff) && [unit >> 8, unit & 0xff].some((b) => b === 0x0a || b === 0x0d);
  };
  const isLineEnd = (b) => b === 0x0a || b === 0x0d;
  // Two bytes of one-byte text, up to `end`, that read as one byte and a line end, and as a UTF-16
  // character as well (U+0Axx or U+0Dxx: Gurmukhi, Gujarati, Malayalam, Sinhala): UTF-16 text that
  // ends or starts with such a character reads about as well with it as a short one-byte line.
  const lineCharAt = (i, end) => i >= 0 && i + 1 < end && isLineEnd(bytes[i + 1]) && !NOT_TEXT.test(String.fromCharCode(bytes[i] | (bytes[i + 1] << 8)));
  // From UTF-16 (or its byte-order mark, `bom`) to one-byte text: its first two bytes, unless they
  // are empty lines after a UTF-16 line end (as Git Bash's and cmd's >> add them).
  const fromTwoByte = (run, bom) => lineCharAt(run.from, run.to) && (!isLineEnd(bytes[run.from]) || (!bom && !(isLineEnd(bytes[run.from - 2]) && bytes[run.from - 1] === 0)));
  // From one-byte text to UTF-16: its last two bytes, when their first byte is a line of its own
  // (else they end a longer line, as written).
  const toTwoByte = (before, run) => {
    const at = run.from - 2;
    return at >= before.from && !isLineEnd(bytes[at]) && lineCharAt(at, run.from) && (at === before.from || isLineEnd(bytes[at - 1]));
  };
  // From UTF-16 (or its byte-order mark) to one-byte text in the middle of a line, as cmd's or Git
  // Bash's >> add a line after a last line with no line end: its first two bytes can be a UTF-16
  // character someone wrote (a CJK character, a symbol such as U+2020, an icon font's private-use
  // one) that ends the UTF-16 line, when what follows them is a line too; so can the bytes after them,
  // two at a time, where the UTF-16 line ends in several such characters (a value that ends in Korean
  // or Chinese), when what follows them is a line that isn't blank, or a blank one (echo.>> adds an
  // empty line) when they are all letters, marks or digits ("# ", as most comments start, reads as
  // U+2023, which isn't one). Only the line people are told to add, a model setting's, is told apart:
  // that reading cuts its name. `writable`: a character someone could write, with no NUL byte (U+00xx).
  const writable = (unit) => unit > 0xff && !/[\p{Cn}\p{Cs}]/u.test(String.fromCharCode(unit));
  const letter = (unit) => /[\p{L}\p{M}\p{N}]/u.test(String.fromCharCode(unit));
  const pairStart = (run) => {
    const unitAt = (at) => bytes[run.from + at] | (bytes[run.from + at + 1] << 8);
    if (run.to - run.from < 2 || !writable(unitAt(0))) return false;
    const text = bytes.subarray(run.from, Math.min(run.to, run.from + 256)).toString("latin1");
    if (KEY_LINE.test(text) || (/^[\r\n]/.test(text) && KEY_LINE.test(text.slice(1)))) return false;
    const line = text.split("\n")[0].replace(/\r$/, "");
    if (CLEAN_LINE.test(line.slice(2))) return true;
    let letters = letter(unitAt(0));
    for (let at = 2; at + 1 < line.length && writable(unitAt(at)); at += 2) {
      letters &&= letter(unitAt(at));
      const rest = line.slice(at + 2);
      if (rest.trim() === "" ? letters : CLEAN_LINE.test(rest)) return true;
    }
    return false;
  };
  // A short note in CJK or symbols, without "#", left as the last UTF-16 line with no line end reads
  // as well as one-byte text at the start of the line added after it: where the line of a setting this
  // project reads follows such characters there, one of the two readings cuts its name. The note
  // is one line: past the first line end of the one-byte text (other than a first byte such as the
  // LF of U+4E0A), a setting's line is one of its own. "# NAME=" is a comment as written: the other
  // reading needs a note that is just U+2023.
  const knownAfterPairs = (run) => {
    const text = bytes.subarray(run.from, Math.min(run.to, run.from + 512)).toString("latin1");
    if (KNOWN_LINE.test(text) || KNOWN_COMMENT.test(text)) return false;
    for (let at = 0; at + 1 < text.length && writable(bytes[run.from + at] | (bytes[run.from + at + 1] << 8)); at += 2) {
      if ((at > 0 && isLineEnd(bytes[run.from + at])) || isLineEnd(bytes[run.from + at + 1])) return false;
      if (KNOWN_LINE.test(text.slice(at + 2))) return true;
    }
    return false;
  };
  // From UTF-16 to a one-byte line end in the middle of a line: the UTF-16 characters before it can be
  // a line that cmd's >> added in a Windows code page (Cyrillic, Greek, Arabic: bytes that aren't
  // UTF-8) after a last line with no line end, read two bytes at a time, when they read as such a line
  // (no NUL, line end or other control byte but tab). Words someone typed in UTF-16 there (Korean,
  // Chinese, Bengali) are in one script; such bytes read as UTF-16 land in several, or none.
  const absorbed = (before, run) => {
    if (!isLineEnd(bytes[run.from])) return false;
    const stop = Math.max(before.from, run.from - 1024);
    const plain = (at) => ![bytes[at], bytes[at + 1]].some((b) => b < 0x20 && b !== 0x09);
    let from = run.from;
    while (from - 2 >= stop && plain(from - 2)) from -= 2;
    if (from === run.from || !bytes.subarray(from, run.from).toString("utf8").includes("\ufffd")) return false;
    const scripts = new Set();
    for (let at = from; at < run.from; at += 2) {
      const ch = String.fromCharCode(bytes[at] | (bytes[at + 1] << 8));
      const script = NOT_TEXT.test(ch) ? "odd" : scriptOf(ch.charCodeAt(0)) ?? "other";
      if (script !== "Common" && script !== "Inherited") scripts.add(script);
    }
    return scripts.size !== 1;
  };
  // UTF-16 with an unassigned character in it, such as U+0A0D (a one-byte CR and LF read as one
  // character): a line in a Windows code page that cmd's >> added between UTF-16 lines, read as UTF-16.
  if (runs.some((run) => run.twoByte && /\p{Cn}/u.test(bytes.subarray(run.from, run.to).toString("utf16le")))) return false;
  // A line cmd or Git Bash added between UTF-16 lines, ending in LF ("#", a tab, a blank line), read
  // as UTF-16: its last two bytes read as one character from U+0A00 to U+0AFF (Gurmukhi or Gujarati,
  // with LF as its second byte), such as \u0a09 for a tab and LF, glued onto the lines around it. On
  // a line that sets one of this project's settings, or right before one, that is never what was written.
  const lfInside = (line) => {
    const pieces = line.split(/[\u0a00-\u0aff]/u);
    return pieces.length > 1 && (KNOWN_LINE.test(line) || pieces.slice(1).some((text) => /^[^ \t]/.test(text) && KNOWN_LINE.test(text)));
  };
  if (runs.some((run) => run.twoByte && bytes.subarray(run.from, run.to).toString("utf16le").split(/\r\n|\r|\n/).some(lfInside))) return false;
  if (bom16 && runs.length > 0 && !runs[0].twoByte && (fromTwoByte(runs[0], true) || pairStart(runs[0]) || knownAfterPairs(runs[0]))) return false;
  for (let k = 1; k < runs.length; k++) {
    const run = runs[k];
    const before = runs[k - 1];
    if (run.twoByte && run.to - run.from >= 2 && lineByteAt(run.from)) return false;
    if (before.twoByte && before.to - before.from >= 2 && lineByteAt(before.to - 2)) return false;
    if (before.twoByte ? fromTwoByte(run, false) : toTwoByte(before, run)) return false;
    if (before.twoByte && ((run.midLine && (pairStart(run) || absorbed(before, run))) || knownAfterPairs(run))) return false;
  }
  const text = joined.bytes.toString("latin1");
  const changes = joined.starts.slice(1);
  if (bom16 && runs.length > 0 && !runs[0].twoByte) changes.unshift(0);
  const written = (line) => line.replace(/[ \t\r]/g, "") !== "";
  const clean = (line) => line === undefined || CLEAN_LINE.test(line.replace(/\r$/, ""));
  // The nearest line before `at` (or after it) that isn't blank, read line by line from `at`.
  const before = (at) => {
    for (let end = at; ; ) {
      const lf = end > 0 ? text.lastIndexOf("\n", end - 1) : -1;
      const line = text.slice(lf + 1, end);
      if (written(line)) return line;
      if (lf < 0) return undefined;
      end = lf;
    }
  };
  const after = (at) => {
    for (let from = at; ; ) {
      const lf = text.indexOf("\n", from);
      const line = text.slice(from, lf === -1 ? text.length : lf);
      if (written(line)) return line;
      if (lf === -1) return undefined;
      from = lf + 1;
    }
  };
  for (const at of changes) if (!clean(before(at)) || !clean(after(at))) return false;
  return true;
}

/**
 * An env file as UTF-8: { bytes, utf16, mixed, broke, sure, twoByteText, unreadLines, other }. `utf16`: some or
 * all of it is UTF-16; `mixed`: it also has lines eve can read; `sure`: both SWITCH settings split
 * it the same way and nothing is lost (else `other` is the second setting's reading).
 */
function splitEnvFile(bytes) {
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    // UTF-16 big-endian (Notepad's "Unicode big endian"), read whole. Lines appended to it (by
    // PowerShell's >> as little-endian UTF-16, by cmd or Git Bash one byte at a time) read as characters
    // with a line end as one of their bytes, so a file with such a character isn't re-saved.
    const body = bytes.subarray(2, 2 + ((bytes.length - 2) & ~1));
    const text = Buffer.from(body).swap16().toString("utf16le");
    const lineChar = (unit) => unit > 0xff && (unit < 0xd800 || unit > 0xdfff) && [unit >> 8, unit & 0xff].some((b) => b === 0x0a || b === 0x0d);
    let appended = false;
    for (let k = 0; k < text.length && !appended; k++) appended = lineChar(text.charCodeAt(k));
    const whole = body.length === bytes.length - 2 && !/[\ud800-\udfff]/u.test(text) && !appended;
    return { bytes: Buffer.from(text, "utf8"), utf16: true, mixed: false, broke: false, sure: whole, twoByteText: [text], unreadLines: [] };
  }
  const bom16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  const bom8 = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  // UTF-16 spells every ASCII character and line end with a NUL byte; one-byte text has none.
  if (!bom16 && !bytes.includes(0)) {
    return { bytes: bom8 ? bytes.subarray(3) : bytes, utf16: false, mixed: false, broke: false, sure: true, twoByteText: [], unreadLines: [] };
  }
  if (bytes.length > SPLIT_LIMIT) {
    const text = bom16 ? bytes.subarray(2).toString("utf16le") : undefined;
    return { bytes: text === undefined ? bytes : Buffer.from(text, "utf8"), utf16: true, mixed: false, broke: false, sure: false, twoByteText: text === undefined ? [] : [text], unreadLines: [] };
  }
  const one = [];
  const two = [];
  const chars = { one: (i) => (one[i] ??= oneByteChar(bytes, i)), two: (i) => (two[i] ??= twoByteChar(bytes, i)) };
  const start = bom16 ? 2 : bom8 ? 3 : 0;
  const starts = bom16 ? [[twoByteState(0, 0), 0]] : bom8 ? [[oneByteState(0, 0), 0]] : [[oneByteState(0, 0), 0], [twoByteState(0, 0), COST.start16]];
  const [quick, slow] = SWITCH.map((costs) => splitRuns(bytes, start, starts, costs, chars));
  const first = joinRuns(bytes, quick.runs);
  const second = joinRuns(bytes, slow.runs);
  const same = first.bytes.equals(second.bytes);
  // A UTF-16 byte-order mark before one-byte lines hides the first of them from eve, as lines of both do.
  const mixed = first.mixed || (bom16 && first.oneByteWritten);
  // Sure: both settings read it the same way, each by a clear margin, into lines that look written.
  const clear = Math.min(quick.margin, slow.margin) >= MARGIN && cleanBoundaries(first, quick.runs, bom16, bytes);
  return { ...first, mixed, ...edgeLines(first, quick.runs, bom16), utf16: bom16 || quick.runs.some((run) => run.twoByte), sure: same && !quick.broken && clear, other: same ? undefined : second.bytes };
}

/**
 * The lines of a split env file (`joined`, from joinRuns) right at a change of encoding, as UTF-8
 * text, where bytes read in the wrong encoding would be: `edges`, the line before and the line after
 * each change (and the first line, when one-byte text follows a UTF-16 byte-order mark), and `glued`,
 * the last line of each UTF-16 run that one-byte text follows, where the bytes cmd or Git Bash add
 * after a UTF-16 last line with no line end read as UTF-16 characters glued onto it.
 */
function edgeLines(joined, runs, bom16) {
  const text = joined.bytes.toString("latin1");
  const lineAt = (i) => {
    const end = text.indexOf("\n", i);
    return Buffer.from(text.slice(i > 0 ? text.lastIndexOf("\n", i - 1) + 1 : 0, end === -1 ? text.length : end).replace(/\r$/, ""), "latin1").toString("utf8");
  };
  const edges = bom16 && runs.length > 0 && !runs[0].twoByte && text.length > 0 ? [lineAt(0)] : [];
  const glued = [];
  for (let k = 1; k < runs.length; k++) {
    const at = joined.starts[k];
    if (at > 0) edges.push(lineAt(at - 1));
    if (at < text.length) edges.push(lineAt(at));
    if (at > 0 && runs[k - 1].twoByte && !runs[k].twoByte) glued.push(lineAt(at - 1));
  }
  return { edges, glued };
}

/**
 * The text of an env file whatever it was saved as: UTF-8 with or without BOM, UTF-16 (either byte
 * order), or lines of both, as `echo ... >>` leaves a file in Windows PowerShell 5.
 */
export function decodeEnvFile(bytes) {
  return splitEnvFile(bytes).bytes.toString("utf8");
}

/** Env file bytes without the lines that set one of `names` to nothing; every other line keeps its bytes. */
function withoutEmptyLines(bytes, names) {
  const lines = envLines(bytes.toString("latin1"));
  const kept = lines.filter((line) => {
    const parsed = parseEnvText(Buffer.from(line, "latin1").toString("utf8"));
    return !names.some((name) => parsed[name] !== undefined && parsed[name].trim() === "");
  });
  return Buffer.from(kept.join(""), "latin1");
}

/**
 * What a re-save as UTF-8 writes: the file as UTF-8, less any empty `NAME=` line that eve would read
 * once re-saved and that would hide a value it reads in the file now (`removed`).
 */
function resavedBytes(split, values) {
  const after = parseEnvText(split.bytes.toString("utf8"));
  const removed = Object.keys(values).filter((name) => values[name].trim() !== "" && after[name] !== undefined && after[name].trim() === "");
  return { bytes: removed.length > 0 ? withoutEmptyLines(split.bytes, removed) : split.bytes, removed };
}

/**
 * Reads an env file's bytes the way eve does (as UTF-8) and says what eve would miss: { encoding,
 * mixed, values, blanked, unread, unseen, hiddenByBom, sure, keeps, swallows, spans, odd, cut }.
 * - encoding: "utf-16" when some or all of it is UTF-16 (with `mixed`, it also has lines eve reads, as
 *   `echo ... >>` in Windows PowerShell 5 leaves a file), "utf-8 with BOM" (eve sees "\ufeffNAME" for
 *   the first setting, not NAME), or "utf-8".
 * - values: what eve reads; `cut`: names whose value has a NUL byte, which ends the value eve sets.
 *   Re-saving keeps such a name (a plain one) only when it gets a value that what eve sets now starts
 *   with, or one a line eve can't read yet sets.
 * - unread: names the file sets to a value that eve doesn't read as written; `unseen`: names in it
 *   that eve doesn't see at all, empty ones included; hiddenByBom: the first name, when it is unread.
 * - sure, keeps: npm run setup -- resave can tell the file's encodings apart, and re-saving it keeps
 *   every setting eve reads in it now (a line eve can't read yet may set it again).
 * - swallows: a name that would have only blanks after its "=" once re-saved, which eve (Node's
 *   parseEnv) reads as the next line that isn't blank or a comment, where it doesn't read it so now.
 *   `keeps` is false then too.
 * - spans: a name whose value would run on past its own line once re-saved, where it doesn't now: a
 *   quote mark right after its "=" makes eve read on to the next such mark, on any line further down.
 *   Only a line at a change of encoding can get a quote mark nobody wrote, so it is looked for only
 *   when such a line has one. `keeps` is false then too.
 * - odd: one of this project's settings that would have, once re-saved, a value eve doesn't read now,
 *   set on the last UTF-16 line before text another tool added, with a character in it that bytes of
 *   that text can read as (pairLike), such as Chinese or Korean. `keeps` is false then too.
 * - blanked: names set to a value and then again, further down, to nothing, which eve reads as empty.
 */
export function readEnvBytes(bytes) {
  const text = bytes.toString("utf8");
  const values = Object.create(null);
  const cut = [];
  let bomName;
  for (const [name, value] of Object.entries(parseEnvText(text))) {
    if (name.charCodeAt(0) === 0xfeff) bomName = name.slice(1);
    // A line saved as UTF-16 reads as a name full of NULs, which matches no setting.
    else if (/[\0\ufffd]/.test(name)) continue;
    else if (value.includes("\0")) cut.push(name);
    else values[name] = value;
  }
  const blanked = new Set();
  for (const line of text.split(/\r?\n/)) {
    for (const [name, value] of Object.entries(parseEnvText(line))) {
      if (value.trim() !== "" && values[name] !== undefined && values[name].trim() === "") blanked.add(name);
    }
  }
  const split = splitEnvFile(bytes);
  const encoding = split.utf16 ? "utf-16" : text.charCodeAt(0) === 0xfeff ? "utf-8 with BOM" : "utf-8";
  if (encoding === "utf-8") return { encoding, mixed: false, values: { ...values }, blanked, unread: [], unseen: [], sure: true, keeps: true, cut };
  const unreadIn = (decoded) => {
    const after = parseEnvText(decoded.toString("utf8"));
    return Object.keys(after).filter((name) => PLAIN_NAME.test(name) && after[name].trim() !== "" && !after[name].includes("\0") && values[name] !== after[name]);
  };
  const unread = [...new Set([...unreadIn(split.bytes), ...(split.other ? unreadIn(split.other) : [])])];
  const unseen = Object.keys(parseEnvText(split.bytes.toString("utf8"))).filter((name) => PLAIN_NAME.test(name) && values[name] === undefined && !cut.includes(name));
  // A value eve reads now must come back as it is, or as a line it can't read yet sets it: a UTF-16
  // line, or one added right after one (as cmd's or Git Bash's >> add a line after PowerShell's).
  const written = resavedBytes(split, values).bytes.toString("utf8");
  const after = parseEnvText(written);
  const swallows = written.split("\n").map((line) => /^[ \t]*(?:export[ \t]+)?([^\s=#]+)[ \t]*=[ \t\r]*[ \t][ \t\r]*$/.exec(line)?.[1]).find((name) => name !== undefined && (after[name] ?? "") !== "" && after[name] !== values[name]);
  const added = new Set();
  for (const part of [...split.twoByteText, ...split.unreadLines]) {
    for (const piece of [part, ...part.split(/\r?\n/)]) {
      for (const [name, value] of Object.entries(parseEnvText(piece))) added.add(`${name}\n${value}`);
    }
  }
  // Names eve would read otherwise in the whole re-saved text than line by line: a value that runs on
  // past its own line (a quote mark right after its "=", or only blanks after it) and the names on the
  // lines it takes in. Only where eve doesn't read the same value now, and where a line right at a
  // change of encoding has a quote mark (bytes read in the wrong encoding there can make or hide one).
  const lines = Object.create(null);
  if (split.sure) for (const line of written.split(/\r?\n/)) Object.assign(lines, parseEnvText(line));
  const runOn = Object.keys({ ...after, ...lines }).filter((name) => PLAIN_NAME.test(name) && name in lines && after[name] !== lines[name]);
  const changed = (name) => after[name] !== values[name];
  const spans = (split.edges ?? []).some((line) => /["'`]/.test(line)) && runOn.some(changed) ? runOn.find((name) => changed(name) && after[name]?.includes("\n")) ?? runOn.find(changed) : undefined;
  // One of this project's settings on the last line of a UTF-16 run that one-byte text follows, with a
  // character in its value that glued bytes read as UTF-16 make.
  const odd = KNOWN_SETTINGS.find((name) => after[name] !== undefined && changed(name) && pairLike(after[name]) && (split.glued ?? []).some((line) => parseEnvText(line)[name] === after[name]));
  // A value eve reads up to a NUL byte now (one-byte text that runs into UTF-16) comes back as the
  // part of it before the UTF-16 text, or as a line eve can't read yet sets it.
  const now = eveSets(bytes);
  const keepsCut = (name) => !PLAIN_NAME.test(name) || (after[name] !== undefined && (now[name].startsWith(after[name]) || added.has(`${name}\n${after[name]}`)));
  const keeps = swallows === undefined && spans === undefined && odd === undefined && cut.every(keepsCut) && Object.entries(values).every(([name, value]) => after[name] === value || (after[name] !== undefined && after[name].trim() !== "" && added.has(`${name}\n${after[name]}`)));
  const hiddenByBom = encoding === "utf-8 with BOM" && unread.includes(bomName) ? bomName : undefined;
  return { encoding, mixed: split.mixed, values: { ...values }, blanked, unread, unseen, hiddenByBom, sure: split.sure, keeps, swallows, spans, odd, cut };
}

/** Whether the terminal sets `name` (a name read from a file, which can be one such as "constructor"). */
const inEnv = (env, name) => Object.prototype.hasOwnProperty.call(env, name) && env[name] !== undefined;

/** What eve sets from env file bytes: each name's value, up to a NUL byte if it has one. */
function eveSets(bytes) {
  const sets = Object.create(null);
  for (const [name, value] of Object.entries(parseEnvText(bytes.toString("utf8")))) {
    if (PLAIN_NAME.test(name)) sets[name] = value.split("\0")[0];
  }
  return sets;
}

/**
 * Re-saves as UTF-8 each env file eve can't fully read (UTF-16, lines of both, "UTF-8 with BOM"),
 * unless it can't tell the file's encodings apart or re-saving could change what eve reads in a way
 * nobody wrote (see readEnvBytes: sure, keeps). An empty `NAME=` line eve would read once the file
 * is re-saved, and that would hide a value eve reads now (in that file or another), is left out.
 * Says what it did; returns the files it found ({ found }) and those it left as they are ({ blocked }).
 */
function resaveEnvFiles(root, env, print) {
  const found = [];
  const blocked = [];
  const contents = new Map();
  for (const file of ENV_FILES) {
    try {
      contents.set(file, readFileSync(join(root, file)));
    } catch {}
  }
  // What eve will read in each file: a file this run re-saves counts as re-saved, so an empty line
  // that would hide a key in another file this run re-saves is found too.
  const reads = new Map([...contents].map(([file, bytes]) => [file, readEnvBytes(bytes)]));
  const resaves = (read) => read.encoding !== "utf-8" && read.sure && read.keeps;
  const sets = new Map([...contents].map(([file, bytes]) => [file, eveSets(resaves(reads.get(file)) ? resavedBytes(splitEnvFile(bytes), reads.get(file).values).bytes : bytes)]));
  const setIn = (file, name) => Object.prototype.hasOwnProperty.call(sets.get(file) ?? {}, name);
  for (const file of ENV_FILES) {
    const bytes = contents.get(file);
    if (bytes === undefined) continue;
    const read = reads.get(file);
    if (read.encoding === "utf-8") continue;
    found.push(file);
    if (!read.sure || !read.keeps) {
      blocked.push(file);
      const swallows = read.sure && read.swallows !== undefined;
      const spans = read.sure && !swallows && read.spans !== undefined;
      const odd = read.sure && !swallows && !spans && read.odd !== undefined;
      const why = !read.sure ? "this script can't tell for sure which of its lines are UTF-16" : swallows ? `once re-saved, eve would read the line after ${read.swallows}= as its value (eve reads a setting with only spaces after its "=" that way)` : spans ? `once re-saved, eve would read the lines after ${read.spans}= as part of its value (a quote mark right after the "=" makes eve read on to the next such mark, on any line)` : odd ? `once re-saved, ${read.odd} would have characters in its value (such as Chinese or Korean ones) that bytes another tool added right after its line can read as, so this script can't be sure it read that line as written` : "re-saving it here would change a setting eve reads in it now";
      const mend = swallows ? `type again any line that shows odd characters, leave only a value (or nothing) after ${read.swallows}=, then choose` : spans ? `type again any line that shows odd characters, take out any quote mark the ${read.spans}= line doesn't close, then choose` : odd ? `type the ${read.odd}= line again, and any line that shows odd characters, then choose` : read.mixed || !read.sure ? "type again any line that shows odd characters, then choose" : "check its lines, choose";
      print(`${file} isn't saved as UTF-8, and ${why}, so it stays as it is. Open it in Notepad, ${mend} File > Save as, set Encoding to "UTF-8", and save.`);
      continue;
    }
    const split = splitEnvFile(bytes);
    const resaved = resavedBytes(split, read.values);
    const notes = resaved.removed.map((name) => `Left out the empty ${name}= line further down in ${file}: eve would read it once re-saved, and it would hide the value above it.`);
    // An empty line eve can read once re-saved also hides the value of a file eve reads after this one.
    const after = parseEnvText(resaved.bytes.toString("utf8"));
    const earlier = ENV_FILES.slice(0, ENV_FILES.indexOf(file));
    const hiding = [];
    for (const [name, value] of Object.entries(after)) {
      if (value.trim() !== "" || !PLAIN_NAME.test(name) || inEnv(env, name) || Object.prototype.hasOwnProperty.call(read.values, name) || earlier.some((other) => setIn(other, name))) continue;
      const source = ENV_FILES.slice(ENV_FILES.indexOf(file) + 1).find((other) => setIn(other, name));
      if (source === undefined || sets.get(source)[name].trim() === "") continue;
      hiding.push(name);
      notes.push(`Left out the empty ${name}= line in ${file}: eve would read it once re-saved, and it would hide the value in ${source}.`);
    }
    const written = hiding.length > 0 ? withoutEmptyLines(resaved.bytes, hiding) : resaved.bytes;
    writeFileSync(join(root, file), written);
    sets.set(file, eveSets(written));
    const broke = split.broke ? " Its last line had no line end, so the lines added after it now start a line of their own." : "";
    print(`Re-saved ${file} as UTF-8, so eve can read all of it.${broke}`);
    for (const note of notes) print(note);
  }
  return { found, blocked };
}

/**
 * The env files present, and where each model setting comes from, resolved as eve does:
 * a variable already set in the terminal wins, even when empty, then the files in ENV_FILES
 * order. An empty setting gets `hides`: the file whose value it hides (its own file when a
 * later, empty line in it repeats a name set with a value). Each file says what eve can't read in
 * it (`unread`, `unseen`, as readEnvBytes says them, less what a source eve reads first sets) and
 * whether npm run setup -- resave can mend that (`fixable`).
 */
export function inspectEnv(root, env = process.env) {
  const files = [];
  const settings = new Map();
  // Model settings written right after another setting's value with no line end between (echo ... >>
  // after a last line with no line end): eve reads them as part of that value. { name, inside, from }
  const glued = [];
  for (const name of MODEL_SETTINGS) {
    if (env[name] !== undefined) settings.set(name, { value: env[name], from: SHELL });
  }
  for (const file of ENV_FILES) {
    let bytes;
    try {
      bytes = readFileSync(join(root, file));
    } catch {
      continue;
    }
    const read = readEnvBytes(bytes);
    // A setting eve can't read in this file is lost only if nothing it reads first sets the same name.
    const shadowed = (name) => inEnv(env, name) || files.some((f) => f.names.has(name));
    files.push({
      name: file,
      encoding: read.encoding,
      mixed: read.mixed,
      fixable: read.sure && read.keeps,
      unread: read.unread.filter((name) => !shadowed(name)),
      unseen: read.unseen.filter((name) => !shadowed(name)),
      names: new Set([...Object.keys(read.values), ...read.cut]),
    });
    for (const name of MODEL_SETTINGS) {
      if (!Object.prototype.hasOwnProperty.call(read.values, name)) continue;
      const setting = settings.get(name);
      if (!setting) settings.set(name, { value: read.values[name], from: file, ...(read.blanked.has(name) ? { hides: file } : {}) });
      else if (setting.value.trim() === "" && setting.hides === undefined && read.values[name].trim() !== "") setting.hides = file;
    }
    for (const [inside, value] of Object.entries(read.values)) {
      for (const name of MODEL_SETTINGS) if (name !== inside && value.includes(`${name}=`)) glued.push({ name, inside, from: file });
    }
  }
  return { files, settings, glued };
}

/**
 * When `name` is set but empty where eve reads it: where, what that hides, and the fix, as one
 * sentence. undefined when it has a value or isn't set at all.
 */
export function emptyKeyAdvice(settings, name) {
  const setting = settings.get(name);
  if (!setting || setting.value.trim() !== "") return undefined;
  const { from, hides } = setting;
  if (hides === from) return `${from} sets ${name} twice and the later line is empty, which hides the key on the earlier one: delete the empty ${name}= line.`;
  if (from === SHELL) return `${name} is set to nothing in ${SHELL}, which hides ${hides ? `the key in ${hides}` : "any key in the env files"}: clear it there (unset ${name}), then try again.`;
  if (hides) return `${name}= is empty in ${from}, which hides the key in ${hides}: delete that line from ${from}.`;
  if (from === ".env.development.local") return `${name}= is empty in ${from}, which hides any key in .env.local: put your key on that line in ${from}, or delete the line.`;
  return `${name}= is empty in ${from}: put your key right after the = and save the file.`;
}

/** A setting written onto the end of another one's value, as one sentence: where it is, and the fix. */
function gluedAdvice({ name, inside, from }) {
  return `${name}= is joined onto the end of the ${inside} line in ${from}, so eve reads it as part of that value (echo ... >> adds text right after a last line with no line end, and Notepad saves none): put ${name}= on a line of its own.`;
}

/** Files that look like env files but that eve never reads, such as `.env.txt` saved by Notepad. */
export function misnamedEnvFiles(root) {
  let names = [];
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  } catch {}
  return names.filter((name) => /^\.?env(\.[\w.-]+)?\.txt$/i.test(name) || /^env(\.local)?$/i.test(name));
}

/** Names with a value in .env.example, the template that ships with the project, whatever it was saved as. */
export function filledInExample(root) {
  let bytes;
  try {
    bytes = readFileSync(join(root, ".env.example"));
  } catch {
    return [];
  }
  return Object.entries(parseEnvText(decodeEnvFile(bytes)))
    .filter(([name, value]) => PLAIN_NAME.test(name) && value.trim() !== "")
    .map(([name]) => name);
}

/** The connection /login saved for this folder (.eve/provider.json), as eve reads it: unknown values count as none. */
export function savedProvider(root) {
  const saved = readJson(join(root, ".eve", "provider.json"));
  const selected = typeof saved?.selected === "string" && Object.prototype.hasOwnProperty.call(CONNECTION_LABELS, saved.selected) ? saved.selected : undefined;
  if (!selected) return {};
  return { selected, keySource: saved.keySource === "environment" || saved.keySource === "secret" ? saved.keySource : undefined };
}

// The `model:` line of agent/agent.ts in the forms eve's /login and `eve set model` can switch:
// a string (AI Gateway) or an eve helper call with at most one string argument.
const MODEL_LINE = /^([ \t]*)model:[ \t]*(?:"([^"\n]*)"|'([^'\n]*)'|(chatgpt|openai|anthropic)\([ \t]*(?:"[^"\n]*"|'[^'\n]*')?[ \t]*\))[ \t]*(,?)/m;
const HELPER_IMPORT = /^[ \t]*import[ \t]*\{([^}]*)\}[ \t]*from[ \t]*(["'])(eve\/models\/(?:openai|anthropic))\2;?[ \t]*(?:\r?\n|$)/gm;

/**
 * Which route agent/agent.ts's model line takes: { route: "gateway", id } for a string, or
 * { route: "chatgpt" | "openai" | "anthropic" } for an imported eve helper. null when the line
 * is something else (a hand-written expression), which this check doesn't try to follow.
 */
export function readAgentModel(text) {
  const match = MODEL_LINE.exec(text);
  if (!match) return null;
  const helper = match[4];
  if (!helper) return { route: "gateway", id: match[2] ?? match[3] };
  for (const imported of text.matchAll(HELPER_IMPORT)) {
    const names = imported[1].split(",").map((name) => name.trim());
    if (imported[3] === ROUTES[helper].module && names.includes(helper)) return { route: helper };
  }
  return null;
}

/**
 * agent.ts text with its model line switched to a route, as eve's /login would do it: the
 * AI Gateway string, or chatgpt(), openai() or anthropic() with their eve defaults, imported at
 * the top of the file as eve does. Unused helper imports and the blank lines eve's own switches
 * leave where an import was are removed, so switching back to "gateway" restores the file as
 * shipped. undefined when the line isn't one of the forms readAgentModel knows.
 */
export function setAgentModel(text, route) {
  const match = MODEL_LINE.exec(text);
  if (!match || !Object.prototype.hasOwnProperty.call(ROUTES, route)) return undefined;
  const value = route === "gateway" ? `"${GATEWAY_MODEL}"` : `${route}()`;
  let next = `${text.slice(0, match.index)}${match[1]}model: ${value}${match[5]}${text.slice(match.index + match[0].length)}`;
  next = next.replace(HELPER_IMPORT, (line, names, quote, module) => {
    const kept = names.split(",").map((name) => name.trim()).filter((name) => name && !["chatgpt", "openai", "anthropic"].includes(name));
    return kept.length > 0 ? `import { ${kept.join(", ")} } from ${quote}${module}${quote};\n` : "";
  });
  // In the imports at the top: no blank lines before them, and at most one in a row between them.
  next = next.replace(/^(?:[ \t]*\r?\n)+/, "");
  const headerEnd = /^(?:import[^\n]*\n|[ \t]*\r?\n)*/.exec(next)[0].length;
  next = next.slice(0, headerEnd).replace(/\n(?:[ \t]*\r?\n){2,}/g, "\n\n") + next.slice(headerEnd);
  return route === "gateway" ? next : `import { ${route} } from "${ROUTES[route].module}";\n${next}`;
}

/** agent/agent.ts's model route; eve's default (AI Gateway) when the file is missing. */
export function agentModel(root) {
  let text;
  try {
    text = readFileSync(join(root, "agent", "agent.ts"), "utf8");
  } catch {
    return { route: "gateway", id: GATEWAY_MODEL };
  }
  return readAgentModel(text);
}

/**
 * How the agent will reach its model, resolved the way eve 1.10 does in `eve dev` and `eve eval`:
 * from agent.ts's model line (`model` as agentModel gives it: null when it can't be read, AI Gateway
 * when left out), the connection /login saved, and the keys in the terminal and env files.
 * `summary` is undefined when nothing gives access; `maybe` is then true when a key saved with /login
 * in this computer's credential store, which this check can't see, could still be used.
 */
export function describeModelAccess(settings, provider = {}, { linked = false, model = { route: "gateway", id: GATEWAY_MODEL }, glued = [] } = {}) {
  const warnings = [];
  const notes = [];
  const get = (name) => {
    const setting = settings.get(name);
    return setting && setting.value.trim() !== "" ? setting : undefined;
  };
  const checkKey = (name) => {
    const key = get(name);
    if (key && /[\s"'<>]/.test(key.value.trim())) warnings.push(`${name} (${key.from}) contains a space, a quote or < >. Write the line as ${name}= followed directly by the key.`);
    return key;
  };
  const { selected, keySource } = provider;
  const label = CONNECTION_LABELS[selected] ?? selected;
  const legacy = get("AGENT_MODEL");
  const result = (summary, maybe = false) => {
    // AGENT_MODEL was this project's old switch; agent.ts's model line decides now.
    if (legacy) (summary ? warnings : notes).push(`AGENT_MODEL (${legacy.from}) is no longer read: agent/agent.ts's model line decides.${legacy.value.trim() === "chatgpt" ? " For ChatGPT, run npm run setup -- chatgpt." : ""}`);
    // A setting this route needs, written onto the end of another line: eve reads it as part of that value.
    if (!summary && model) {
      const needed = model.route === "gateway" ? ["AI_GATEWAY_API_KEY", "VERCEL_OIDC_TOKEN"] : [ROUTES[model.route]?.key];
      for (const spot of glued) if (needed.includes(spot.name) && !get(spot.name)) notes.push(gluedAdvice(spot));
    }
    return { summary, warnings, notes, maybe };
  };

  if (!model) return result("agent/agent.ts sets its own model (not checked here)");
  if (model.route !== "gateway") {
    const unused = get("AI_GATEWAY_API_KEY");
    if (unused) warnings.push(`AI_GATEWAY_API_KEY (${unused.from}) isn't used: agent/agent.ts calls ${model.route}(). npm run setup -- gateway switches to the AI Gateway line.`);
  }
  // A sign-in or key kept in this computer's credential store can't be seen from here.
  if (model.route === "chatgpt") return result("ChatGPT sign-in on this computer (agent/agent.ts uses chatgpt(); the sign-in isn't checked here)");

  if (model.route === "openai" || model.route === "anthropic") {
    const name = ROUTES[model.route].key;
    const what = model.route === "openai" ? "OpenAI API key" : "Anthropic API key";
    const key = checkKey(name);
    if (selected === model.route && keySource === "secret") {
      if (key) warnings.push(`${name} (${key.from}) isn't used: this folder uses the ${what} saved with /login. To use the variable instead, run npm run setup -- ${model.route}.`);
      return result(`${what} saved with /login (not checked here)`);
    }
    if (key) return result(`${what} (${name} in ${key.from})`);
    notes.push(`agent/agent.ts uses ${model.route}(), which needs ${name}. ${emptyKeyAdvice(settings, name) ?? `Neither the terminal nor the env files set it: npm run setup -- ${model.route} adds it to .env.local.`}`);
    // A /login key saved for this connection "from the environment" is read only from there.
    return result(undefined, !(selected === model.route && keySource === "environment"));
  }

  // An AI Gateway string: the credential depends on the connection /login saved.
  const key = checkKey("AI_GATEWAY_API_KEY");
  if (selected === "vercel" || selected === "vercel-cli") {
    if (key) warnings.push(`AI_GATEWAY_API_KEY (${key.from}) isn't used: this folder was connected with ${label} in /login. To use the key instead, run npm run setup -- gateway.`);
    return result(`AI Gateway through the ${label} chosen with /login (not checked here)`);
  }
  if (selected === "ai-gateway-project") {
    const oidc = get("VERCEL_OIDC_TOKEN");
    if (oidc || linked) {
      if (key) warnings.push(`AI_GATEWAY_API_KEY (${key.from}) isn't used: this folder was connected through its Vercel project link. To use the key instead, run npm run setup -- gateway.`);
      return result(oidc && !linked ? `AI Gateway through VERCEL_OIDC_TOKEN (${oidc.from})` : "AI Gateway through this folder's Vercel project link");
    }
    // That choice reads neither a key nor anything else: without the link, AI Gateway gets no credentials.
    notes.push(`This folder's /login choice is its Vercel project link, but the folder isn't linked to a Vercel project (.vercel/project.json) and VERCEL_OIDC_TOKEN isn't set, so AI Gateway gets no credentials${key ? `, and that choice doesn't read AI_GATEWAY_API_KEY (${key.from})` : ""}. npm run setup -- gateway switches this folder to ${key ? "the key" : "a Vercel AI Gateway key"}.`);
  } else if (selected === "ai-gateway-key") {
    // keySource "secret": only the key saved with /login; "environment": only AI_GATEWAY_API_KEY; neither: the variable, then the saved key.
    if (keySource === "secret") {
      if (key) warnings.push(`AI_GATEWAY_API_KEY (${key.from}) isn't used: this folder uses the AI Gateway key saved with /login. To use the variable instead, run npm run setup -- gateway.`);
      return result("AI Gateway key saved with /login (not checked here)");
    }
    if (key) return result(`AI Gateway key (AI_GATEWAY_API_KEY in ${key.from})`);
    if (keySource !== "environment") return result("AI Gateway key saved with /login (not checked here)");
    notes.push(`This folder's /login choice reads AI_GATEWAY_API_KEY from the terminal or the env files. ${emptyKeyAdvice(settings, "AI_GATEWAY_API_KEY") ?? "None of them sets it."}`);
  } else {
    if (key) return result(`AI Gateway key (AI_GATEWAY_API_KEY in ${key.from})`);
    const oidc = get("VERCEL_OIDC_TOKEN");
    if (oidc) return result(`AI Gateway through VERCEL_OIDC_TOKEN (${oidc.from})`);
    if (linked) return result("AI Gateway through this folder's Vercel project link");
    const empty = emptyKeyAdvice(settings, "AI_GATEWAY_API_KEY");
    if (empty) notes.push(empty);
  }

  // Nothing opens AI Gateway: point at what is there but unused.
  for (const route of ["openai", "anthropic"]) {
    const other = get(ROUTES[route].key);
    if (other) notes.push(`${ROUTES[route].key} (${other.from}) is for ${route}(), but agent/agent.ts calls AI Gateway. npm run setup -- ${route} switches it.`);
  }
  if (selected === "chatgpt" || selected === "openai" || selected === "anthropic") {
    notes.push(`This folder's /login choice is ${label}, but agent/agent.ts calls AI Gateway again. npm run setup -- ${selected} switches it back.`);
  }
  return result(undefined);
}

/**
 * Runs the checks for one command. `mode` is "dev", "eval", "deploy" or "packages" (Node.js and
 * packages only). Returns the exit code: 1 when the command can't work, else 0.
 */
export function runPreflight({ root, mode = "packages", env = process.env, nodeVersion = process.versions.node, print = console.log, printError = console.error }) {
  const errors = [];
  const warnings = [];

  const needed = requiredNodeMajor(root);
  if (Number(nodeVersion.split(".")[0]) < needed) {
    errors.push(`This project needs Node.js ${needed} or newer, and this terminal has Node.js ${nodeVersion}. Install Node.js ${needed} or newer from https://nodejs.org, open a new terminal, and run npm install again.`);
  }

  const { missing, missingDev } = missingPackages(root);
  if (missing.length > 0) {
    errors.push(
      `This folder's packages aren't installed yet${missing.includes("eve") || missing.includes("the eve command") ? ", so the eve command doesn't exist here" : ""} (missing: ${missing.join(", ")}). The zip doesn't include them, so every new folder needs this once. Run it in this folder, then run your command again:\n\n    npm install`,
    );
  } else if (missingDev.length > 0) {
    warnings.push(`Some development packages aren't installed (${missingDev.join(", ")}). Run npm install.`);
  } else {
    const mismatch = eveVersionMismatch(root);
    if (mismatch) warnings.push(`The installed eve is ${mismatch.installed}, but package.json asks for ${mismatch.wanted}. Run npm install.`);
  }

  const model = agentModel(root);
  if (mode === "deploy") {
    if (!model) {
      warnings.push(`agent/agent.ts's model line isn't one this check can read. A Vercel deployment of this project needs the AI Gateway line, model: "${GATEWAY_MODEL}".`);
    } else if (model.route !== "gateway") {
      const chatgpt = model.route === "chatgpt";
      const why = chatgpt ? "A ChatGPT sign-in works only on your own computer, so a deployment can't use it." : `A deployment would need ${ROUTES[model.route].key} set in the Vercel project, and this project deploys on AI Gateway.`;
      const anyway = chatgpt ? "" : `\n\n(To deploy with ${model.route}() on purpose, add ${ROUTES[model.route].key} to the Vercel project and run npx eve deploy.)`;
      errors.push(`agent/agent.ts uses ${model.route}() in this folder (set by /login or npm run setup). ${why} Put the AI Gateway line back, then deploy again:\n\n    npm run setup -- reset${anyway}`);
    }
  } else if (mode === "packages" && model && model.route !== "gateway") {
    warnings.push(`agent/agent.ts uses ${model.route}() in this folder (set by /login or npm run setup), which is fine here. Before you deploy it or zip it for someone else, put the AI Gateway line back: npm run setup -- reset`);
  }

  let summary;
  if (mode === "dev" || mode === "eval") {
    const { files, settings, glued } = inspectEnv(root, env);
    // npm run setup -- resave touches nothing but the env files eve can't fully read.
    const resave = "Run npm run setup -- resave, which re-saves it as UTF-8 and changes nothing else";
    const notepad = (file) => `, or open ${file} in Notepad, choose File > Save as, set Encoding to "UTF-8", and save.`;
    // Notepad's Save as can't mend a file with lines in two encodings: the lines it shows wrong have to be typed again.
    const retype = (file) => `Open ${file} in Notepad, type again any line that shows odd characters, then choose File > Save as, set Encoding to "UTF-8", and save.`;
    // Files with lines eve can't read, where a key may be waiting: said with the no-access stop below too.
    const keyHints = [];
    for (const file of files) {
      const names = file.unread.join(", ");
      if (file.unread.length === 0) {
        // eve misses nothing in it yet, but it won't see a key put there either, or what this
        // script can't re-save has lines that show odd characters.
        if (file.encoding === "utf-16" && (file.unseen.length > 0 || !file.fixable)) {
          keyHints.push(`eve can't read ${file.mixed ? "some lines of " : ""}${file.name}: ${file.mixed ? "they are" : "it is"} saved as UTF-16 ("Unicode"), so it won't see a key you put there. ${file.fixable ? `${resave}.` : retype(file.name)}`);
        }
      } else if (file.encoding === "utf-8 with BOM") {
        errors.push(`eve can't see ${names} in ${file.name}: the file starts with an invisible byte-order mark (it was saved as "UTF-8 with BOM"). ${resave}${notepad(file.name)}`);
      } else if (!file.fixable) {
        errors.push(`eve can't read ${names} in ${file.name}: ${file.mixed ? "some of its lines are" : "it is"} saved as UTF-16 ("Unicode") in a way npm run setup -- resave can't re-save safely. ${retype(file.name)}`);
      } else if (file.mixed) {
        errors.push(`Some lines of ${file.name} are saved as UTF-16 ("Unicode") and others aren't, as echo ... >> in Windows PowerShell leaves a file, so eve misses ${names}. ${resave}.`);
      } else {
        errors.push(`${file.name} is saved as UTF-16 ("Unicode"), so eve can't read anything in it. ${resave}${notepad(file.name)}`);
      }
    }
    const unreadable = files.some((file) => file.unread.length > 0);
    // Files eve skips, where a key may be waiting: said with the stop below too, which prints alone.
    const fileHints = [...keyHints, ...misnamedEnvFiles(root).map((name) => `eve doesn't read the file "${name}". If your settings are in it, rename it to .env.local.`)];
    const example = filledInExample(root);
    if (example.length > 0) {
      fileHints.push(`.env.example has a value for ${example.join(", ")}. eve doesn't read that file, and it goes into the zip when the project is shared. Move the values to .env.local and leave .env.example empty.`);
    }
    warnings.push(...fileHints);
    const linked = existsSync(join(root, ".vercel", "project.json"));
    const access = describeModelAccess(settings, savedProvider(root), { linked, model, glued });
    summary = access.summary;
    warnings.push(...access.warnings);
    const gateway = model?.route === "gateway";
    // While eve can't read all of an env file, its stop comes first: what eve reads says little about access.
    const noAccess = !summary && !unreadable;
    if (noAccess && mode === "eval" && !access.maybe) {
      // Without this stop, every eval fails at its first model call ("AI Gateway received no credentials").
      errors.push(
        [`This folder has no model access, so every eval would fail at its first model call${gateway ? ' ("AI Gateway received no credentials")' : ""}.`, ...access.notes, ...fileHints, "", MODEL_SETUP_STEPS, "", "Then run npm run eval again. (npx eve eval runs the evals without this check.)"].join("\n"),
      );
    } else if (noAccess && mode === "eval") {
      warnings.push([...access.notes, "Unless one was saved with /login on this computer, every eval will fail at its first model call."].join(" "));
    } else if (noAccess && gateway) {
      // eve dev connects by itself when it can (a connection saved earlier, a key it finds), else it opens /login.
      warnings.push(
        [
          `This folder has no model access yet. When eve starts, it connects by itself if it can, or opens /login: pick whatever you have (Vercel Account, Vercel AI Gateway API Key, ChatGPT Subscription, OpenAI API Key or Anthropic API Key). If you can't paste a key there, stop with Ctrl+C and run npm run setup -- gateway (or openai, anthropic), which readies the key's line in .env.local (or in the env file that already has one) and, on Windows, opens it in Notepad.`,
          ...access.notes,
        ].join(" "),
      );
    } else if (noAccess) {
      warnings.push([...access.notes, "Or type /login in the chat and pick what you have."].join(" "));
    }
  }

  // Errors first and alone: a warning is noise while the command can't run.
  if (errors.length > 0) {
    const indent = (text) => text.split("\n").map((line) => (line ? `  ${line}` : line)).join("\n");
    printError("");
    printError("preflight: this can't run yet.");
    for (const error of errors) printError(`\n${indent(error)}`);
    printError("");
    return 1;
  }
  for (const warning of warnings) print(`preflight: warning: ${warning}`);
  const facts = [`Node.js ${nodeVersion}`, "packages installed"];
  if (summary) facts.push(`model access: ${summary}`);
  print(`preflight: ok (${facts.join("; ")})`);
  return 0;
}

/** Env text as lines, each with its own line end ("\n", "\r\n", or none for a last line without one). */
const envLines = (text) => (text === "" ? [] : text.split(/(?<=\n)/));
const lineEnd = (line) => /\r?\n$/.exec(line)?.[0] ?? "";

/**
 * Env text with a line to put the key `name` on. An empty `# NAME=` (as .env.example has it) is
 * uncommented where it is, so the file keeps one line for the key; otherwise `NAME=` is added at
 * the end, ending like the file's last line (CRLF on Windows). When a line has a value and a later
 * one is empty, which eve reads as no key, the later empty lines go. The text comes back unchanged
 * when it already has a line for the key. Every other line keeps its bytes and its line end.
 */
export function addKeyLine(text, name) {
  const lines = envLines(text);
  const sets = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);
  const empty = (line) => (parseEnvText(line.slice(0, line.length - lineEnd(line).length))[name] ?? "").trim() === "";
  const set = lines.flatMap((line, i) => (sets.test(line) ? [i] : []));
  if (set.length > 0) {
    const lastWithValue = set.filter((i) => !empty(lines[i])).pop();
    const emptyAfter = set.filter((i) => lastWithValue !== undefined && i > lastWithValue);
    return emptyAfter.length === 0 ? text : lines.filter((_, i) => !emptyAfter.includes(i)).join("");
  }
  const ended = lines.filter((line) => lineEnd(line) !== "");
  const eol = ended.length > 0 ? lineEnd(ended[ended.length - 1]) : "\n";
  const template = lines.findIndex((line) => new RegExp(`^\\s*#\\s*(?:export\\s+)?${name}\\s*=\\s*$`).test(line));
  if (template !== -1) {
    lines[template] = `${name}=${lineEnd(lines[template]) || eol}`;
  } else {
    if (lines.length > 0 && lineEnd(lines[lines.length - 1]) === "") lines[lines.length - 1] += eol;
    lines.push(`${name}=${eol}`);
  }
  return lines.join("");
}

/** Removes every `NAME=` line for the given names from env text; the other lines keep their bytes and line ends. */
export function removeEnvValues(text, names) {
  const lines = envLines(text);
  const kept = lines.filter((line) => !names.some((name) => new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`).test(line)));
  return kept.length === lines.length ? text : kept.join("");
}

/**
 * Changes an env file's text and saves it if it changed. The bytes are read and written one for
 * one (latin1), so lines saved in another code page than UTF-8 come back as they were. A file with
 * UTF-16 lines, which a one-byte edit would garble, stays as it is. Returns whether it changed.
 */
function editEnvFile(root, file, change) {
  const path = join(root, file);
  const bytes = existsSync(path) ? readFileSync(path) : Buffer.alloc(0);
  if (readEnvBytes(bytes).encoding === "utf-16") return false;
  const text = bytes.toString("latin1");
  const next = change(text);
  if (next !== text) writeFileSync(path, next, "latin1");
  return next !== text;
}

/** For each setup choice, the /login choice that reads its key from the terminal and the env files. */
const ENV_CHOICES = { gateway: "ai-gateway-key", openai: "openai", anthropic: "anthropic", chatgpt: "chatgpt" };

/** The /login choices for agent.ts's AI Gateway string. */
const GATEWAY_CHOICES = ["vercel", "vercel-cli", "ai-gateway-project", "ai-gateway-key"];

/**
 * Saves a /login choice for this folder (.eve/provider.json) in eve's own format, as eve saves it
 * when it connects by itself: a key read from the terminal and the env files, ChatGPT, or the Vercel
 * project link (which also covers VERCEL_OIDC_TOKEN).
 */
function saveProviderChoice(root, selected) {
  mkdirSync(join(root, ".eve"), { recursive: true });
  const keyed = selected === "ai-gateway-key" || selected === "openai" || selected === "anthropic";
  writeFileSync(join(root, ".eve", "provider.json"), `${JSON.stringify(keyed ? { selected, keySource: "environment" } : { selected }, null, 2)}\n`);
}

/**
 * Removes the empty `NAME=` lines that hide a key the env files have: a later empty line in the
 * key's own file, and empty lines in files eve reads first (.env.local, .env.development). Leaves
 * .env.development.local alone. Says what it removed.
 */
function unhideKey(root, name, print) {
  // One empty layer at a time (.env.local, then .env.development, ...), until the key shows.
  for (let pass = 0; pass <= ENV_FILES.length; pass++) {
    const setting = inspectEnv(root, {}).settings.get(name);
    if (!setting?.hides || setting.from === ".env.development.local") return;
    if (setting.hides === setting.from) {
      if (!editEnvFile(root, setting.from, (text) => addKeyLine(text, name))) return;
      print(`Removed an empty ${name}= line from ${setting.from}: it came after your key, so eve read no key.`);
    } else {
      if (!editEnvFile(root, setting.from, (text) => removeEnvValues(text, [name]))) return;
      print(`Removed the empty ${name}= line from ${setting.from}: it hid the key in ${setting.hides}.`);
    }
  }
}

const SETUP_USAGE = [
  "How should the agent reach its model? Run one of these in the project folder:",
  "",
  "  npm run setup -- gateway     a Vercel AI Gateway key (the model line the project ships with)",
  "  npm run setup -- openai      an OpenAI API key",
  "  npm run setup -- anthropic   an Anthropic API key",
  "  npm run setup -- chatgpt     a ChatGPT Plus or Pro sign-in on this computer (local only)",
  "  npm run setup -- reset       put agent/agent.ts back as shipped, before you deploy or share the folder",
  "  npm run setup -- resave      only re-save env files eve can't read (UTF-16, UTF-8 with BOM) as UTF-8",
  "",
  "Or run npm run dev and use its /login menu, which does the same.",
].join("\n");

/**
 * `npm run setup -- gateway|openai|anthropic|chatgpt|reset|resave`: switches agent/agent.ts's model
 * line the way eve's /login does, and for a key, makes sure an env file eve reads has a line for it
 * (opened in a text editor, never asked for on the command line or printed). It also re-saves env
 * files eve can't read (UTF-16, UTF-8 with a BOM) as UTF-8, which is all `resave` does, drops the
 * old AGENT_MODEL line from .env.local, and changes a /login choice that would undo the switch or
 * skip the key in the env files. Returns the exit code.
 */
export function runSetup({ root, choice, env = process.env, print = console.log, openEditor = () => false }) {
  if (choice === "resave") {
    if (resaveEnvFiles(root, env, print).found.length === 0) print("eve can read every env file in this folder: there is nothing to re-save.");
    return 0;
  }
  if (choice !== "reset" && !Object.prototype.hasOwnProperty.call(ROUTES, choice)) {
    print(SETUP_USAGE);
    return choice === undefined ? 0 : 1;
  }
  const route = choice === "reset" ? "gateway" : choice;

  const agentFile = join(root, "agent", "agent.ts");
  let agentText;
  try {
    agentText = readFileSync(agentFile, "utf8");
  } catch {
    print("agent/agent.ts isn't here. Run this in the project folder, the one with package.json.");
    return 1;
  }
  // A route agent.ts already takes stays as it is (another model picked with /model included);
  // `reset` always puts back the shipped line and file.
  const current = readAgentModel(agentText);
  const keep = choice !== "reset" && current?.route === route;
  const switched = keep ? agentText : setAgentModel(agentText, route);
  if (switched === undefined) {
    const line = route === "gateway" ? `model: "${GATEWAY_MODEL}",` : `model: ${route}(),  plus  import { ${route} } from "${ROUTES[route].module}";`;
    print(`agent/agent.ts's model line isn't one this script can change. Set it by hand: ${line}`);
    return 1;
  }
  const modelName = route === "gateway" ? `the AI Gateway line, model: "${keep ? current.id : GATEWAY_MODEL}"` : `${route}() from ${ROUTES[route].module}`;
  if (switched !== agentText) writeFileSync(agentFile, switched);
  const already = keep || (current?.route === "gateway" && current.id === GATEWAY_MODEL && route === "gateway");
  // reset on a file eve switched back still tidies it: the blank lines eve leaves where an import was.
  const tidied = already && switched !== agentText ? " (the imports at the top are tidied as shipped)" : "";
  print(`agent/agent.ts ${already ? "already uses" : "now uses"} ${modelName}${tidied}.`);
  if (choice === "reset") {
    print("That is the line the zip ships with and a Vercel deployment needs.");
    return 0;
  }
  const { blocked } = resaveEnvFiles(root, env, print);
  // A file eve can't read yet, and that this script left as it is, comes first.
  const thenRun = blocked.length > 0 ? `Once ${blocked.join(" and ")} ${blocked.length > 1 ? "are" : "is"} saved as UTF-8, run: npm run eval` : "Then run: npm run eval";
  if (editEnvFile(root, ".env.local", (text) => removeEnvValues(text, ["AGENT_MODEL"]))) {
    print("Removed the old AGENT_MODEL line from .env.local: agent/agent.ts's model line decides now.");
  }

  const later = route === "gateway" ? "" : " This is for your own computer: before you deploy the folder or zip it for someone else, run npm run setup -- reset.";
  const keyName = ROUTES[route].key;
  // A key already in the env files comes first: an empty line that hides it goes.
  if (keyName) unhideKey(root, keyName, print);
  const linked = existsSync(join(root, ".vercel", "project.json"));
  const check = () => {
    const { settings, glued } = inspectEnv(root, env);
    return { settings, access: describeModelAccess(settings, savedProvider(root), { linked, model: readAgentModel(readFileSync(agentFile, "utf8")), glued }) };
  };
  let { settings, access } = check();
  const valueOf = (name) => (settings.get(name)?.value.trim() ?? "") !== "";
  const envKey = keyName && valueOf(keyName) ? settings.get(keyName) : undefined;

  // npm run dev puts agent.ts back on this folder's /login choice (.eve/provider.json) when it starts,
  // so a choice for another route would undo the switch above. A key or sign-in saved with /login for
  // this route gives way to a key the terminal or the env files have.
  const provider = savedProvider(root);
  const otherRoute = provider.selected !== undefined && (route === "gateway" ? !GATEWAY_CHOICES.includes(provider.selected) : provider.selected !== ENV_CHOICES[route]);
  const keyIgnored = provider.selected !== undefined && !otherRoute && route !== "chatgpt" && (provider.keySource === "secret" || (route === "gateway" && provider.selected !== "ai-gateway-key"));
  // Without a key, AI Gateway goes through the folder's Vercel project link or VERCEL_OIDC_TOKEN when it has one, as eve picks it.
  const project = otherRoute && route === "gateway" && !envKey && (linked || valueOf("VERCEL_OIDC_TOKEN"));
  // A project link choice without the link or VERCEL_OIDC_TOKEN gives AI Gateway no credentials at all.
  const deadProject = route === "gateway" && provider.selected === "ai-gateway-project" && !linked && !valueOf("VERCEL_OIDC_TOKEN");
  if (otherRoute || deadProject) {
    const selected = project ? "ai-gateway-project" : ENV_CHOICES[route];
    saveProviderChoice(root, selected);
    const now = `${CONNECTION_LABELS[selected]}${keyName && !project ? `, read from ${keyName}` : ""}`;
    const why = deadProject
      ? ": the folder isn't linked to a Vercel project and VERCEL_OIDC_TOKEN isn't set, so that choice gave AI Gateway no credentials"
      : `, so npm run dev keeps agent/agent.ts on ${route === "gateway" ? "AI Gateway" : `${route}()`}`;
    print(`Changed this folder's /login choice (.eve/provider.json) from ${CONNECTION_LABELS[provider.selected]} to ${now}${why}.`);
    ({ settings, access } = check());
  } else if (keyIgnored && envKey) {
    saveProviderChoice(root, ENV_CHOICES[route]);
    const before = provider.selected === ENV_CHOICES[route] ? "the key saved with /login" : `the ${CONNECTION_LABELS[provider.selected]}`;
    print(`This folder's /login choice (.eve/provider.json) now reads ${keyName} from ${envKey.from}, instead of ${before}.`);
    ({ settings, access } = check());
  }

  if (route === "chatgpt") {
    print(`If you haven't signed in with ChatGPT on this computer yet, or a run says to use /login: run npm run dev, type /login, pick ChatGPT Subscription, sign in in the browser, then press Ctrl+C.${later}`);
    print(thenRun);
    return 0;
  }

  // Model access that doesn't come from a key in the terminal or the env files (a choice saved with
  // /login, the project link, VERCEL_OIDC_TOKEN): the key's line is readied all the same, unopened.
  const keyUnused = Boolean(keyName && !envKey && access.summary);
  // The key's line goes in the env file eve reads it from: .env.local, or .env.development or .env
  // when only that one has it.
  if (!access.summary || keyUnused) {
    const setting = inspectEnv(root, {}).settings.get(keyName);
    if (setting?.from !== ".env.development.local") editEnvFile(root, setting?.from ?? ".env.local", (text) => addKeyLine(text, keyName));
    ({ settings, access } = check());
  }
  const fileSetting = inspectEnv(root, {}).settings.get(keyName);
  const keyFile = fileSetting && fileSetting.from !== ".env.development.local" ? fileSetting.from : undefined;
  const emptyLine = keyFile !== undefined && fileSetting.value.trim() === "";
  // An empty setting in the terminal or in .env.development.local hides the key in the other files.
  const deciding = settings.get(keyName);
  const hiding = deciding && (deciding.from === SHELL || deciding.from === ".env.development.local") ? emptyKeyAdvice(settings, keyName) : undefined;
  if (access.summary) {
    print(`Model access: ${access.summary}.${later}`);
    for (const warning of access.warnings) print(`Note: ${warning}`);
    if (keyUnused && hiding) print(hiding);
    else if (keyUnused && emptyLine) print(`To use ${ROUTES[route].what} instead, put it after ${keyName}= in ${keyFile} and run npm run setup -- ${route} again.`);
    print(thenRun);
    return 0;
  }
  // A key written onto the end of another line: said before the line it can move to.
  for (const spot of inspectEnv(root, {}).glued) if (spot.name === keyName) print(gluedAdvice(spot));
  if (emptyLine) {
    const path = join(root, keyFile);
    const opened = openEditor(path);
    print(`${keyFile} has an empty ${keyName}= line${opened ? ", and it is open in Notepad" : ""}. Put your key right after ${keyName}= (no spaces or quotes) and save the file${opened ? "" : `: ${path}`}.${later}`);
  }
  if (hiding) print(hiding);
  print(thenRun);
  return 0;
}
