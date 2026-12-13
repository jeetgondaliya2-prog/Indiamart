import { defineEvalConfig } from "eve/evals";

export default defineEvalConfig({
  // Each eval drives the real model through several tool calls, and some send up to
  // four messages. Two at a time keeps a ChatGPT subscription under its rate limits.
  maxConcurrency: 2,
  // A live reply took up to ~100 s per message in testing, so allow 10 min per eval.
  timeoutMs: 600_000,
});
