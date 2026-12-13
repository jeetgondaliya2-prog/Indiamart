import { defineAgent } from "eve";

export default defineAgent({
  // AI Gateway, written as a plain string so eve can switch it: locally, `npm run dev` connects
  // whatever model access you have (/login: a Vercel account or AI Gateway key, a ChatGPT
  // subscription, an OpenAI or Anthropic key) and rewrites this line in your copy when needed.
  // A Vercel deployment needs this line as shipped: `npm run deploy` checks it, and
  // `npm run setup -- reset` puts it back.
  model: "openai/gpt-6-luna-fast",
  // "high" took up to ~100 s per alert in testing; medium keeps 3 am replies quicker.
  reasoning: "medium",
  // Only the tools in agent/tools: no shell, files, web or self-delegation for an
  // agent that reads untrusted alert text at 3 am.
  defaultTools: false,
  // Backstop: request_action always needs a person, even if its own policy is edited.
  // eve keeps the stricter of this and the tool's own policy.
  approval: ({ toolName }) => (toolName === "request_action" ? "user-approval" : undefined),
});
