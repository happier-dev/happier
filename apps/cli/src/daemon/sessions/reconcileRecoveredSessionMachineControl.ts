import type { RequesterSessionAccountContextCustody } from '../sessionEncryption/requesterSessionAccountContextCustody';
import type { TrackedSession } from '../types';

import { SessionWorkspaceLocationV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';

import { ensureSessionMachineAccessKeyBinding } from '@/api/session/ensureSessionMachineAccessKeyBinding';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';

const RECONCILE_PENDING_CONCURRENCY = 4;

/** Called only for runners adopted through the daemon's local process/marker proof. */
export async function reconcileRecoveredSessionMachineControl(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  machineId: string;
  runnerPid: number;
}>): Promise<void> {
  await ensureSessionMachineAccessKeyBinding({
    token: params.credentials.token,
    sessionId: params.sessionId,
    machineId: params.machineId,
  });
  const rawSession = await fetchSessionByIdCompat({ reason: 'session-control',
    token: params.credentials.token,
    sessionId: params.sessionId,
  });
  if (!rawSession) throw new Error('Recovered session not found while reconciling machine control');

  await updateSessionMetadataWithRetry({
    token: params.credentials.token,
    credentials: params.credentials,
    sessionId: params.sessionId,
    rawSession,
    updater: (metadata) => {
      // Adoption proves local custody, but a handoff may already have published another runner.
      if (metadata.hostPid !== params.runnerPid || metadata.machineId === params.machineId) return metadata;
      const location = SessionWorkspaceLocationV1Schema.safeParse(metadata.sessionWorkspaceLocationV1);
      return {
        ...metadata,
        machineId: params.machineId,
        ...(location.success && location.data.machineId === metadata.machineId
          ? { sessionWorkspaceLocationV1: { ...location.data, machineId: params.machineId } }
          : {}),
      };
    },
  });
}

/** Pending recovery belongs to the daemon; a failed binding is retried on reconnect. */
export function createRecoveredSessionMachineControlReconciler(params: Readonly<{
  /** This Machine's own Account. A guest's Session is taken over as the guest, or not at all. */
  credentials: StoredCredentials;
  withSessionAccountContext: RequesterSessionAccountContextCustody['withSessionAccountContext'];
  machineId: string;
  recoveredSessionIds: Iterable<string>;
  getLiveSessions: () => Iterable<Pick<TrackedSession, 'happySessionId' | 'pid' | 'sessionRunnerPid'>>;
  isMachineReady: () => boolean;
  onError: (error: unknown, sessionId: string) => void;
}>) {
  const pending = new Set(params.recoveredSessionIds);
  let inFlight: Promise<void> | null = null;
  const reconcileOne = async (sessionId: string, tracked: Pick<TrackedSession, 'pid' | 'sessionRunnerPid'> | undefined) => {
    if (!pending.has(sessionId)) return;
    if (!tracked) {
      pending.delete(sessionId);
      return;
    }
    try {
      await params.withSessionAccountContext(sessionId, async context => {
        const reconcile = (credentials: StoredCredentials) => reconcileRecoveredSessionMachineControl({
          credentials, sessionId, machineId: params.machineId, runnerPid: tracked.sessionRunnerPid ?? tracked.pid,
        });
        return context
          ? await runWithServerHttpBaseUrl(context.bootstrap.serverHttpBaseUrl, () => reconcile(context.bootstrap.credentials))
          : await reconcile(params.credentials);
      });
      pending.delete(sessionId);
    } catch (error) {
      params.onError(error, sessionId);
    }
  };
  const reconcilePending = async (): Promise<void> => {
    if (!params.isMachineReady() || pending.size === 0) return;
    while (inFlight) {
      await inFlight;
      if (!params.isMachineReady() || pending.size === 0) return;
    }
    const sessionIds = [...pending];
    const live = new Map([...params.getLiveSessions()].flatMap(tracked => {
      const id = tracked.happySessionId?.trim();
      return id ? [[id, tracked] as const] : [];
    }));
    inFlight = mapWithConcurrency(
      sessionIds,
      RECONCILE_PENDING_CONCURRENCY,
      async (sessionId) => {
        await reconcileOne(sessionId, live.get(sessionId));
      },
    ).then(() => undefined).finally(() => { inFlight = null; });
    await inFlight;
  };
  const reconcileSession = async (sessionId: string): Promise<void> => {
    pending.add(sessionId);
    if (!params.isMachineReady()) return;
    const tracked = [...params.getLiveSessions()].find(session => session.happySessionId?.trim() === sessionId);
    await reconcileOne(sessionId, tracked);
  };
  return { reconcilePending, reconcileSession };
}
