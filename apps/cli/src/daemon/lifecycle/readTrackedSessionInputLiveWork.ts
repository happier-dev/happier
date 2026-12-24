import type { SessionInputLiveWork } from '@/agent/runtime/session/input/_types';
import { requestSessionInputLiveWork } from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import { readLocalSessionLiveWork } from '@/session/transport/rpc/localSessionRpcChannel';
import { startsOnlyByItsPerson } from '../sessionEncryption/requesterSessionAccountContextCustody';
import { withTrackedSessionRpc, withTrackedSessionRpcContext } from '../sessionEncryption/withTrackedSessionRpc';

/** Read the existing Session-input authority without hiding transport failures. */
export async function readTrackedSessionInputLiveWorkRequired(input: Parameters<typeof withTrackedSessionRpc>[0]): Promise<SessionInputLiveWork> {
  const { tracked } = input;
  // This Machine can't open that Session through Home; its own runner answers here.
  if (startsOnlyByItsPerson(tracked)) {
    const local = tracked.happySessionId && input.isTrackedCurrent() ? await readLocalSessionLiveWork({ sessionId: tracked.happySessionId,
      expectedHostPid: tracked.sessionRunnerPid ?? tracked.pid, signal: input.signal }) : null;
    if (!local || !input.isTrackedCurrent()) throw new Error('Session input activity observation is unavailable');
    return local;
  }
  // Passive activity observations reuse the runner's held RPC encryption; they read no Session record.
  const work = await withTrackedSessionRpcContext(input, callRpc => requestSessionInputLiveWork({ callRpc }));
  if (!work) throw new Error('Session input activity observation is unavailable');
  return work;
}

/** Inventory readers retain their existing unknown projection on failed observations. */
export async function readTrackedSessionInputLiveWork(input: Parameters<typeof withTrackedSessionRpc>[0]): Promise<SessionInputLiveWork> {
  try {
    return await readTrackedSessionInputLiveWorkRequired(input);
  } catch { return { session: 'unknown', input: 'unknown' }; }
}
