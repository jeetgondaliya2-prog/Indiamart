// Opt-in eve tool: ends an alert-feed turn without messaging the engineer.
// The reason is recorded on the session, so the morning handoff can list what was
// kept quiet and why.
import { noReply } from "eve/tools/no_reply";

export default noReply;
