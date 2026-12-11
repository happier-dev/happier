import type { TrackedSession } from '../types';

import { SessionWorkspaceLocationV1Schema } from '@happier-dev/protocol';

import { ensureSessionMachineAccessKeyBinding } from '@/api/session/ensureSessionMachineAccessKeyBinding';
import { configuration } from '@/configuration';
import type { Credentials } from '@/persistence';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';

/** Called only for runners adopted through the daemon's local process/marker proof. */
export async function reconcileRecoveredSessionMachineControl(params: Readonly<{
  credentials: Credentials;
  sessionId: string;
  machineId: string;
  runnerPid: number;
}>): Promise<void> {
  await ensureSessionMachineAccessKeyBinding({
    serverUrl: configuration.apiServerUrl,
    token: params.credentials.token,
    sessionId: params.sessionId,
    machineId: params.machineId,
  });
  const rawSession = await fetchSessionByIdCompat({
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
      const next: Record<string, unknown> = {
        ...metadata,
        machineId: params.machineId,
        ...(location.success && location.data.machineId === metadata.machineId
          ? { sessionWorkspaceLocationV1: { ...location.data, machineId: params.machineId } }
          : {}),
      };
      delete next.sessionRepositoryV1;
      return next;
    },
  });
}

/** Pending recovery belongs to the daemon; a failed binding is retried on reconnect. */
export function createRecoveredSessionMachineControlReconciler(params: Readonly<{
  credentials: Credentials;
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
      await reconcileRecoveredSessionMachineControl({
        credentials: params.credentials, sessionId, machineId: params.machineId,
        runnerPid: tracked.sessionRunnerPid ?? tracked.pid,
      });
      pending.delete(sessionId);
    } catch (error) {
      params.onError(error, sessionId);
    }
  };
  const reconcilePending = async (): Promise<void> => {
    if (!params.isMachineReady() || pending.size === 0) return;
    if (inFlight) {
      await inFlight;
      if (!params.isMachineReady() || pending.size === 0) return;
    }
    const live = new Map([...params.getLiveSessions()].flatMap(tracked => {
      const id = tracked.happySessionId?.trim();
      return id ? [[id, tracked] as const] : [];
    }));
    inFlight = (async () => {
      for (const sessionId of pending) await reconcileOne(sessionId, live.get(sessionId));
    })().finally(() => { inFlight = null; });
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
