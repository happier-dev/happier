import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { listPendingQueueV2DeliveryStatusesFromServer, updatePendingQueueV2RequestedAction } from '@/api/session/pendingQueueV2Transport';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { logger } from '@/ui/logger';
import { isCustodianTrackedSession } from '../../sessionEncryption/withTrackedSessionRpc';
import type { createStopSession } from '../../sessions/stopSession';
import { isTerminalHostPhysicallyRetiredStopResult } from '../../sessions/stopSessionContract';
import type { TrackedSession } from '../../types';
import type { createGuardSessionAccess } from '../sessionAccess';

type GuardSessionAccess = ReturnType<typeof createGuardSessionAccess>;

/**
 * A message accepted while the runner was ending waits as plain queued input, because its sender
 * still saw that runner. Ask Home's activation owner to start the Session for it. Home keeps
 * deciding where, for whom and whether a person's own Stop holds it.
 */
async function requestQueuedInputActivation(sessionId: string,
  access: Parameters<Parameters<GuardSessionAccess['withAccess']>[1]>[0]): Promise<void> {
  const requester = access.requesterBootstrap;
  if (!requester && !isCustodianTrackedSession(access)) throw new Error('requester_session_context_unavailable');
  const own = requester ? null : getActiveAccountSettingsSnapshot();
  const settings = requester ? requester.savedSecretOperationContext?.readSnapshot()?.settings
    : own?.scopeKey === resolveAccountSettingsScopeKey(access.credentials) ? own.settings : undefined;
  // Someone who set "Automatic resume after sending" to Never starts it themselves.
  if (settings?.sessionInactiveResumePolicy === 'manual') return;
  const { credentials: { token }, serverHttpBaseUrl } = requester ?? access;
  const signal = access.retainedRecordSignal;
  await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
    for (const { localId, status, requestedAction } of await listPendingQueueV2DeliveryStatusesFromServer({ token, sessionId, signal })) {
      if (status !== 'queued' || !requestedAction) continue;
      // One start delivers the whole queue; Home reports whether this input could ask for it.
      const { didUpdate } = await updatePendingQueueV2RequestedAction({ token, sessionId, localId, requestedAction,
        resumeWhenAvailable: true, signal, resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${token}` }) });
      if (didUpdate) return;
    }
  });
}

/** The computer's own stop of a Session: nobody asked for it, so a message that arrives meanwhile is still answered. */
export function createGuardSessionRunnerStop(input: Readonly<{
  stopSession: ReturnType<typeof createStopSession>;
  withAccess: GuardSessionAccess['withAccess'];
}>) {
  return async (sessionId: string, tracked: TrackedSession, signal: AbortSignal): Promise<boolean> => {
    const stopped = isTerminalHostPhysicallyRetiredStopResult(await input.stopSession(sessionId, {
      expectedTrackedRunner: { tracked, sessionRunnerPid: tracked.sessionRunnerPid,
        processStartTimeMs: tracked.processStartTimeMs, processCommandHash: tracked.processCommandHash },
      beforeSignalExactTrackedRunner: () => !signal.aborted,
      keepsAutomaticRecovery: true,
    }));
    if (!stopped) return false;
    // The stop stands either way; without this ask the message stays visibly queued.
    await input.withAccess(tracked, access => requestQueuedInputActivation(sessionId, access))
      .catch((error: unknown) => logger.warn('[DAEMON GUARD] Messages waiting for a stopped Session could not be started',
        { sessionId, error: serializeAxiosErrorForLog(error) }));
    return true;
  };
}
