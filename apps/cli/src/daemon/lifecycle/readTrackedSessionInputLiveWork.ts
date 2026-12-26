import type { SessionInputLiveWork } from '@/agent/runtime/session/input/_types';
import { requestSessionInputLiveWork } from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import { readLocalSessionLiveWork } from '@/session/transport/rpc/localSessionRpcChannel';
import { startsOnlyByItsPerson } from '../sessionEncryption/requesterSessionAccountContextCustody';
import { isCustodianTrackedSession, withTrackedSessionRpc, withTrackedSessionRpcContext } from '../sessionEncryption/withTrackedSessionRpc';

type LiveWorkAccess = Parameters<typeof withTrackedSessionRpc>[0];

/** Read the existing Session-input authority without hiding transport failures. */
export async function readTrackedSessionInputLiveWorkRequired(
  input: LiveWorkAccess,
  withRequesterBootstrap: (
    read: (bootstrap: LiveWorkAccess['requesterBootstrap']) => Promise<SessionInputLiveWork | null>,
  ) => Promise<SessionInputLiveWork | null> = read => read(input.requesterBootstrap),
): Promise<SessionInputLiveWork> {
  const { tracked } = input;
  const localOnly = startsOnlyByItsPerson(tracked);
  if (localOnly || (tracked.requesterWorkAttributionV1 && !isCustodianTrackedSession(input))) {
    // The local daemon can observe its exact guest runner after the guest's Home access ends.
    const sessionId = tracked.happySessionId;
    if (sessionId && input.isTrackedCurrent()) {
      const local = await readLocalSessionLiveWork({ sessionId, expectedHostPid: tracked.sessionRunnerPid ?? tracked.pid, signal: input.signal });
      if (local && input.isTrackedCurrent() && tracked.happySessionId === sessionId) return local;
    }
    if (localOnly) throw new Error('Session input activity observation is unavailable');
  }
  // Passive activity observations reuse the runner's held RPC encryption; they read no Session record.
  const work = await withRequesterBootstrap(requesterBootstrap =>
    withTrackedSessionRpcContext({ ...input, requesterBootstrap }, callRpc => requestSessionInputLiveWork({ callRpc })));
  if (!work) throw new Error('Session input activity observation is unavailable');
  return work;
}

/** Inventory readers retain their existing unknown projection on failed observations. */
export async function readTrackedSessionInputLiveWork(input: Parameters<typeof withTrackedSessionRpc>[0]): Promise<SessionInputLiveWork> {
  try {
    return await readTrackedSessionInputLiveWorkRequired(input);
  } catch { return { session: 'unknown', input: 'unknown' }; }
}
