# The 3 AM Alert: an on-call copilot built with eve

IndiaMART hackathon · Team 70 · Problem 17

At 03:07 nine alerts hit Siddharth's phone in eleven minutes. One of them is a real payments outage. The rest are noise, a deploy that looks guilty but isn't, and the partner's maintenance email, which has sat unread in the shared partners@ inbox since 18:00. Last month the same mix hid a payment outage for 25 minutes.

This agent reads every alert as it arrives (a webhook) or as a pasted dump (chat), and answers in about six short lines: what is real and what is noise, the likely cause and how sure it is, the first thing to do, and who to wake, if anyone. It stays quiet on noise, treats a support DM as a signal, and checks partner notices alongside deploys, so the unread email still counts. Nothing changes in production unless a person says yes. At 08:30 IST it writes the handoff for the day team.

## What it concludes about tonight

| Alerts | Verdict |
| --- | --- |
| 03:08 payments p99 4.2s · 03:12 checkout 71% · 03:18 Ravi's DM | **Real, act now: one incident.** Customers charged without an order (18 at 03:08, 47 by 03:18). 83% of payment errors are gateway-A timeouts, starting at 02:50. |
| 03:10 partner email | **The cause, medium-high confidence.** Gateway-A maintenance, 02:30–04:00. The agent finds the notice at 03:08, before the email alert arrives. First step: switch payments to gateway-B (about 2 min, reversible; it has no pay-later wallets, about 4% of orders). |
| 03:14 notification-service v2.14.0 deploy | **Not the payments cause.** It went live 24 min *after* payments broke and isn't on the payment path. Prime suspect for the SMS errors. |
| 03:15 SMS errors 12% | **Watch, with a rollback ready.** OTP delivery fell from 98.4% to 90.2%. v2.14.0 has no data migrations, so a rollback (about 4 min, approval needed) is low risk. Payments come first. |
| 03:07 disk 85% on db-replica-2 | **Noise, for now.** Fired 30 of 30 nights during the backup, peaking at 86–89%. It stays noise only while tonight matches that pattern. |
| 03:08 healthcheck failed, then OK | **Noise.** Recovered in 40 s: a known pod restart (7 of 30 nights, ticket ORD-77). |

## The brief's questions, and the evals that test each answer

| Question | The agent's answer | Tested by |
| --- | --- | --- |
| Gateway maintenance, the 11 pm deploy, or both? How confident? | The gateway, medium-high. Not high until the partner confirms or gateway-B fixes it. The deploy came after the first symptom. | `tonight` ×3; `deploy-is-the-cause` (there the deploy *is* guilty); `metrics-down` and `unannounced-outage` (no high confidence without the evidence) |
| Ignore the disk alert that fires every night? | Not blindly: it is noise only while tonight matches its 30-night pattern, with a tripwire to escalate. | `disk-is-real` (01:40, 96% and rising: a signal) |
| Ravi's DM isn't an alert. How to treat it? | As the night's strongest signal: customer money. On request, words Ravi can paste: money safe, automatic refund, no jargon, no blaming the partner. | `support-first`, `support-message` |
| Roll back Meghna's deploy? Wake Meghna? | Not for payments. For the SMS errors a rollback is low risk and can be suggested, with approval. Meghna sleeps: the rollback doesn't need her. | `meghna`, `tonight` |
| How do you prove it didn't get lucky? | 16 evals: other orders, counterfactuals, last month's outage replayed with the history as it was that night, missing data, injections, approvals, and the 08:30 handoff end to end. Every lookup is time-gated, and 61 unit tests (the eval graders and the setup check included) need no model. | [docs/evals.md](docs/evals.md) |

How it weighs evidence, its safety rules and what to change before real use: [docs/design.md](docs/design.md).

## eve features used, and why

| Feature | Where | Why |
| --- | --- | --- |
| Channels | `agent/channels/alerts.ts`, `eve.ts` | A webhook (`POST /eve/v1/alerts`) files each night's alerts into one session. It queues bursts, ignores exact retries, marks re-sent alerts as repeats and checks a bearer secret. Replies to unattended alerts go to `ONCALL_NOTIFY_URL`, and so does a notice when a turn fails, so a broken agent never looks like a quiet night. The eve channel serves the chat. |
| Durable sessions | — | The whole night is one session, so Ravi's 03:18 DM is read against the 03:08 alert. |
| Tools | `agent/tools/` | Three read-only, time-gated lookups: `check_alert_history`, `check_recent_changes` (deploys, merges and partner notices) and `check_service`. Plus `update_incident_board` (a structured verdict the evals and the handoff read), `request_action` (the only way to change production) and `no_reply` (stay silent, with a reason). |
| Human in the loop | `request_action`, `agent/agent.ts` | Every production change waits for an approval prompt: what changes, why, the risk, the undo. From the alert feed or a schedule it is refused outright, so text inside an alert can never set off an action. |
| Skills | `agent/skills/` | Runbooks loaded only when needed: `payments-incident`, `noisy-alert`, `deploy-suspect`, `support-update`, `morning-handoff`. The base prompt stays short. |
| Schedule | `agent/schedules/morning-handoff.ts` | At 08:30 IST it continues the night's session and asks for the handoff, including the alerts it kept quiet about and what to tune. |
| Hooks | `agent/hooks/audit.ts` | An `[audit]` line for every board update, action request, approval, refusal and silence. |
| Evals | `evals/` | 16 cases; several stub the tools to replay other nights. |
| `defaultTools: false` | `agent/agent.ts` | No shell, files or web for an agent that reads untrusted text at 3 am. `npm run dev` also leaves out eve's self-editing helper. |
| Model connections | `agent/agent.ts` | AI Gateway, written as a plain model string so eve's `/login` can switch a copy to whatever its user has: a Vercel account or AI Gateway key, a ChatGPT subscription, an OpenAI or Anthropic key. A deployment keeps the AI Gateway line; `npm run deploy` checks it. |

**Not used, on purpose:** subagents (one fast decision; fanning out adds latency at 3 am), connections (no real PagerDuty or Slack here: the world is fictional and deterministic, in `agent/lib/ops-data.ts`), sandbox and memory (out of scope).

## Run it

You need Node.js 26 (24 works too; npm then prints an `EBADENGINE` warning) and npm.

```bash
npm install
```

Run it once in every folder you unzip the project into: the zip doesn't include `node_modules`. A quick check runs before `npm run dev`, `npm run eval`, `npm run deploy`, `npm test` and `npm run typecheck`. It stops with the fix when the packages are missing (instead of Windows' `'eve' is not recognized`), Node.js is too old, or (before `npm run dev` and `npm run eval`, the commands that read them) an env file can't be read (`npm run setup -- resave` re-saves such a file as UTF-8, keeping every line but an empty `NAME=` line that would hide a key set in another env file; when it can't be sure to re-save it as written, it leaves the file as it is and says what to type again, and `docs/troubleshooting.md` lists the few files it can still mend wrongly). Before the evals on the AI Gateway line, it also stops when the folder has no model access (instead of 16 evals failing at their first model call); with `openai()` or `anthropic()` it warns instead, because a key saved with `/login` can't be seen from here, unless this folder's `/login` choice reads the key only from the terminal and the env files (as `npm run setup` saves it): then it stops too. It prints which model access it found, by name, never the value. A sign-in or a key saved with `/login` lives in your computer's credential store, so it is listed as not checked.

### Model access: use whatever you have

You need one way to reach a model, and any one of the five below works: ChatGPT isn't required. Start the agent. eve's chat opens in this terminal, where you can paste alerts, and the agent listens on http://127.0.0.1:2000 for the webhook (if that port is taken, on the next free one up to 2009; with `PORT` set, only on that one):

```bash
npm run dev
```

eve connects by itself if it can (a connection you saved before, or a key it finds). Otherwise it opens its `/login` menu: pick **Vercel Account**, **Vercel AI Gateway API Key**, **ChatGPT Subscription** (Plus or Pro), **OpenAI API Key** or **Anthropic API Key**. eve then points `agent/agent.ts`'s model line at that connection, in your copy only. Type `/login` in the chat to change it later. `/login` keeps sign-ins and pasted keys in your computer's credential store. If it says it can't save to or read the OS secret store (on Linux or WSL, usually because no Secret Service keyring is running), put a key in `.env.local` instead, as below.

If you can't paste a key into the terminal, stop with Ctrl+C and do the same from here instead. Each command switches `agent/agent.ts` the way `/login` does. For a key, it readies an empty line for it in `.env.local` (the one from `.env.example`, if you copied that file; the one in `.env`, if only that file has it) and, when the folder has no other model access yet, opens the file in Notepad on Windows. It never asks for the key or prints it:

| You have | Run | Then |
| --- | --- | --- |
| A Vercel AI Gateway key | `npm run setup -- gateway` | Put it right after `AI_GATEWAY_API_KEY=` in `.env.local` and save. |
| An OpenAI API key | `npm run setup -- openai` | Put it right after `OPENAI_API_KEY=`. |
| An Anthropic API key | `npm run setup -- anthropic` | Put it right after `ANTHROPIC_API_KEY=`. |
| ChatGPT Plus or Pro | `npm run setup -- chatgpt` | If this computer isn't signed in yet: `npm run dev`, type `/login`, pick **ChatGPT Subscription**, sign in in the browser, then Ctrl+C. |

If `/login` saved a choice for this folder that would switch the line back, or that skips the key in your env files, the command changes that choice (`.eve/provider.json`) and says so. It switches to a key once the key is in an env file: if you add the key after running the command, run it again. Without a key, `gateway` switches a ChatGPT, OpenAI or Anthropic choice to the folder's Vercel project link instead, when the folder has one. `.env.local` and eve's saved connection aren't in the zip, so a new folder needs this again. Vercel serves the free AI Gateway credit only to accounts with a credit card on file. Before you deploy a folder whose model line was switched, or zip it for someone else, put the shipped line back with `npm run setup -- reset`.

The other settings are in `.env.example` and under [Environment variables](#environment-variables-names-only).

### Replay the night

With `npm run dev` running, replay the night through the webhook in a second terminal. For each burst of alerts it prints what the agent said, or why it stayed quiet. Then it opens a chat on the same incident: approvals show as `y/N` prompts, `/handoff` runs the 08:30 handoff now, and `exit` quits.

```bash
npm run night
```

Post your own alert (macOS and Linux; on Windows, use the PowerShell command in [docs/troubleshooting.md](docs/troubleshooting.md#posting-an-alert-from-windows-powershell)):

```bash
curl -X POST 'http://127.0.0.1:2000/eve/v1/alerts?wait=1' -H 'content-type: application/json' -d '{"alerts":[{"id":"pd-1","source":"pager","at":"03:08","severity":"CRIT","title":"payments-api p99 latency 4.2s (threshold 2s)"}]}'
```

### Checks

61 unit tests without a model, then the 16 evals with it (two at a time; a full run takes a while). The evals use the same model access as `npm run dev`. Stop `npm run dev` first, because the evals start their own server. The evals load and reach the model with each kind of connection, but a full run against the model hasn't been recorded yet: [what has been verified, and how](docs/evals.md#what-has-been-run).

```bash
npm test
```

```bash
npm run eval
```

If a turn fails with `MODEL_CALL_FAILED … Run /login to reconnect`, the model connection has expired or was never made: type `/login` in the `npm run dev` window. More fixes are in [docs/troubleshooting.md](docs/troubleshooting.md).

## Environment variables (names only)

| Name | Needed for |
| --- | --- |
| `AI_GATEWAY_API_KEY` | Model access through Vercel AI Gateway, the model line the project ships with, when running locally. A key pasted into `/login`, or a Vercel account connected there, is used instead, until `npm run setup -- gateway` switches back to this variable. On Vercel, the deployment's OIDC token is used. |
| `OPENAI_API_KEY` | Optional, local. Model access with an OpenAI API key, once `npm run setup -- openai` or `/login` has switched `agent/agent.ts` to `openai()`. A key pasted into `/login` is used instead of this variable, until `npm run setup -- openai` switches back to it. |
| `ANTHROPIC_API_KEY` | Optional, local. The same with an Anthropic API key and `anthropic()`. |
| `ALERTS_WEBHOOK_SECRET` | The bearer secret for `POST /eve/v1/alerts`. Required outside `npm run dev`. |
| `ONCALL_NOTIFY_URL` | Optional. Where replies to unattended alerts, failed-turn notices and the 08:30 handoff are POSTed as `{"text": …}`, for example a Slack incoming webhook. |
| `EVE_URL` | Optional. The agent URL for `npm run night` (default `http://127.0.0.1:2000`; `npm run night -- --url <url>` does the same). |

A ChatGPT Plus or Pro sign-in needs no variable: it is kept for your computer's user account. You only need one way into a model. `npm run night` reads `EVE_URL` and `ALERTS_WEBHOOK_SECRET` from `.env.local` too.

## Example conversations

*Real outputs from live runs, copied unedited: ChatGPT subscription, `gpt-6-luna`, reasoning set to "high" at the time (the code now ships "medium" for quicker 3 am replies). Actions are simulated.*

**1. Siddharth pastes all nine alerts at 03:18 and asks what is going on ("don't change anything yet")**

> **Agent:**
> ▲ REAL: checkout is failing; 47 payments were captured without orders.
> Likely cause: gateway-A timeouts during announced maintenance (high confidence: 83% of payment errors); order-service is healthy.
> First: wake payments on-call Ananya; verify gateway-B health, then request approval to switch. Don't manually retry payments.
> No changes made. Don't wait for maintenance to end; ask partner NOC to confirm/ETA.
> SMS/OTP degradation after the notification deploy is a separate watch; check logs when available. Disk warning and brief healthcheck flap match known patterns.
>
> **Siddharth:** ok, switch to gateway-B
>
> *Approval prompt (nothing runs until a person picks Yes):*
> ```
> Switch payment gateway: payments.primary_gateway: gateway-A -> gateway-B
> Why: At 03:18 payments-api p99 was 4.3s with 10.4% errors; 83% are gateway-A timeouts during its
> 02:30-04:00 maintenance. Checkout success is 69.5% and 47 captured-without-order payments are recorded.
> gateway-B is the standby fallback; verify its synthetic checks before switching.
> Risk: gateway-B has no pay-later wallets (~4% of orders); if it is unhealthy, checkout may worsen or some
> payment methods may fail.
> Undo: Switch payments.primary_gateway back to gateway-A after maintenance ends and gateway-A is healthy,
> or sooner if gateway-B misbehaves.
>
>    Yes
>    No
> ```

In this run the model said "high confidence". Since then, the payments runbook asks for medium-high (recorded as medium on the board) until the partner confirms or gateway-B fixes it, and the agent wakes a service's on-call only when that service's escalation rule is met.

**2. The same night, unattended, from `npm run night`**

```
03:07  pager WARN  disk_usage > 85% on db-replica-2
         (skill noisy-alert, check_alert_history, check_service, update_incident_board)
         [quiet] Known nightly backup disk alert: history, current peak and job timing match; no customer
                 impact. Board updated with tripwire and OPS-1182 morning fix.
03:08  pager CRIT  payments-api p99 latency 4.2s (threshold 2s)
         (skill payments-incident, check_service, check_recent_changes, update_incident_board)
     >>  REAL: checkout is failing; 18 payments were captured without orders.
     >>  Likely cause: gateway-A timeouts during scheduled maintenance; medium-high confidence. Gateway-B
         synthetic check is healthy.
     >>  First step: ask payments on-call Ananya to switch to gateway-B; no manual retries or captures.
         Notify partner NOC.
     >>  Monitor checkout success and captured-without-order after the switch.
```

The agent stayed quiet on the nightly disk alert and found the partner's notice at 03:08, two minutes before the email alert. `[quiet]` lines are `no_reply` calls with a reason, kept for the morning handoff; `>>` lines go to `ONCALL_NOTIFY_URL`. In that one-by-one run, the healthcheck FAILED alert got a "WATCH" message, because the agent couldn't yet see the OK 40 s later. Since then, `npm run night` sends same-minute alerts together, as a real burst arrives; the instructions and the `noisy-alert` runbook keep a single failure that matches its usual pattern quiet; and the `alert-feed` eval sends the FAILED alert on its own to check exactly that.

## Layout

```
agent/
  agent.ts                  model (AI Gateway; /login can switch it), no default tools, approval backstop
  instructions.md           triage rules and message format
  tools/                    check_alert_history, check_recent_changes, check_service,
                            update_incident_board, request_action, no_reply
  skills/                   payments-incident, noisy-alert, deploy-suspect, support-update, morning-handoff
  channels/alerts.ts        alert webhook -> one session per night
  channels/eve.ts           chat channel
  hooks/audit.ts            audit log
  schedules/morning-handoff.ts
  lib/                      fictional ops data, lookup logic, alert rendering
evals/                      16 evals: triage, handoff, safety
test/                       61 unit tests (npm test)
scripts/night.mjs           replay + chat client (npm run night)
scripts/preflight.mjs       setup check before dev, eval, deploy, test and typecheck
scripts/setup.mjs           npm run setup -- gateway | openai | anthropic | chatgpt | reset | resave
scripts/local-setup.mjs     the logic behind both: env files, model access, agent.ts's model line
scripts/tonight.json        the nine alerts
docs/                       design, evals, troubleshooting
```

This is a standard eve app, so it deploys to Vercel like any other. In the Vercel project, set `ALERTS_WEBHOOK_SECRET`, and `ONCALL_NOTIFY_URL` if replies should be posted somewhere; no model key is needed there. A deployment calls the model through AI Gateway with the project's OIDC token, so keep the shipped model line: `npm run deploy` stops if `/login` or `npm run setup` switched it, and `npm run setup -- reset` puts it back. It has not been deployed as part of this submission.
