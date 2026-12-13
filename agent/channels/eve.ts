import { localDev, placeholderAuth, vercelOidc } from "eve/channels/auth";
import { type EveAuthFn, eveChannel } from "eve/channels/eve";

// localDev() only admits callers on a local `eve dev` / `eve eval` server. There we
// also allow tool stubs, so evals can replay other nights (a different deploy, no
// partner email, ...) through the same tools. Production auth is unchanged.
const authenticateLocal = localDev();
const localDevWithStubs: EveAuthFn = async (request) => {
  const caller = await authenticateLocal(request);
  return caller ? { ...caller, allowToolStubs: true } : null;
};

export default eveChannel({
  auth: [vercelOidc(), localDevWithStubs, placeholderAuth()],
});
