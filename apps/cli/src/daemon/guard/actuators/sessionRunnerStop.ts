import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { listPendingQueueV2DeliveryStatusesFromServer, updatePendingQueueV2RequestedAction } from '@/api/session/pendingQueueV2Transport';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { fetchSessionById, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import type { StoredCredentials } from '@/persistence';
import type { AccountSettings, ExactSessionTurnEndMutationV1 } from '@happier-dev/protocol';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { logger } from '@/ui/logger';
import { isCustodianTrackedSession } from '../../sessionEncryption/withTrackedSessionRpc';
import { resolveTrackedSessionExitSettlementEvidence } from '../../sessions/resolveTrackedSessionExitSettlementEvidence';
import { buildObservedExitTurnEnd } from '../../sessions/stageObservedExit';
import type { createStopSession, StopSessionOptions } from '../../sessions/stopSession';
import { isTerminalHostPhysicallyRetiredStopResult, type StopSessionResult } from '../../sessions/stopSessionContract';
import { resolveTrackedSessionActiveTurn } from '../../sessions/trackedSessionActiveTurn';
import type { TrackedSession } from '../../types';
import type { createGuardSessionAccess } from '../sessionAccess';

type GuardSessionAccess = ReturnType<typeof createGuardSessionAccess>;

/** The daemon Account's own current settings; undefined while they are not loaded. */
export function readOwnAccountSettings(credentials: StoredCredentials): AccountSettings | undefined {
  const own = getActiveAccountSettingsSnapshot();
  return own && own.source !== 'none' && own.scopeKey === resolveAccountSettingsScopeKey(credentials) ? own.settings : undefined;
}

/**
 * A message accepted while the runner was ending waits as plain queued input, because its sender
 * still saw that runner. Ask Home's activation owner to start the Session for it. Home keeps
 * deciding where, for whom and whether a person's own Stop holds it.
 */
export async function requestQueuedInputActivation({ sessionId, token, serverHttpBaseUrl, readSettings, endedEarlier, personStopAt, afterWatchedExit, signal }: Readonly<{
  sessionId: string;
  token: string;
  serverHttpBaseUrl: string;
  readSettings(): Promise<AccountSettings | undefined>;
  /** Home, not this computer, ended the Session, at a time this computer didn't see. */
  endedEarlier?: boolean;
  /** A person's Stop holds every input except a later Send from that person. */
  personStopAt?: number;
  /** A watched runner ended. Use the same Home read if recovery already made it. */
  afterWatchedExit?: Readonly<{ session?: RawSessionRecord }>;
  signal?: AbortSignal;
}>): Promise<void> {
  await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
    // A guest who left no sign-in here is named by nothing this computer keeps. Home knows whose Session it is.
    const session = afterWatchedExit?.session ?? await fetchSessionById({ reason: 'session-control', token, sessionId, signal });
    if (!session || readSessionAccessProjectionRoleV1(session) !== 'owner') return;
    if (afterWatchedExit && (session.active || session.archivedAt != null || !session.pendingCount
      || session.pendingActivationAuthorization?.status === 'waiting')) return;
    let sentUntil: number | undefined;
    if (endedEarlier) {
      // Home noted when it saw the runner's connection end: later messages asked for themselves,
      // or went to a Session shown as stopped.
      if (session.runtimeActivityState !== 'unknown' || typeof session.runtimeActivityObservedAt !== 'number') return;
      sentUntil = session.runtimeActivityObservedAt;
    }
    const settings = await readSettings();
    if (!settings) throw new Error('account_settings_unavailable');
    // Someone who set "Automatic resume after sending" to Never starts it themselves.
    if (settings.sessionInactiveResumePolicy === 'manual') return;
    // A person's Stop does not carry the Guard's promise to start for the next message.
    if (personStopAt !== undefined && settings.sessionInactiveResumePolicy !== 'when_available') return;
    for (const { localId, status, requestedAction, createdAt, personMessageAt } of await listPendingQueueV2DeliveryStatusesFromServer({ token, sessionId, signal })) {
      if (status !== 'queued' || !requestedAction) continue;
      if (personStopAt !== undefined && (personMessageAt === undefined || personMessageAt < personStopAt)) continue;
      if (sentUntil !== undefined && (createdAt === undefined || createdAt > sentUntil)) continue;
      // One start delivers the whole queue; Home reports whether this input could ask for it.
      const { didUpdate } = await updatePendingQueueV2RequestedAction({ token, sessionId, localId, requestedAction,
        resumeWhenAvailable: true, signal, resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${token}` }) });
      if (didUpdate) return;
    }
  });
}

/** The computer's own stop of a Session: nobody asked for it, so a message that arrives meanwhile is still answered. */
export function createComputerSessionStop(input: Readonly<{
  stopSession: ReturnType<typeof createStopSession>;
  withAccess: GuardSessionAccess['withAccess'];
  /** Settles once this daemon has read its Account's settings, or failed to. */
  ownSettingsRead?: Promise<unknown>;
  settleRestartedTurn?: (mutation: ExactSessionTurnEndMutationV1) => Promise<void>;
}>) {
  const { settleRestartedTurn } = input;
  return async (sessionId: string, tracked: TrackedSession, options?: StopSessionOptions): Promise<StopSessionResult> => {
    const result = await input.stopSession(sessionId, {
      ...options,
      keepsAutomaticRecovery: true,
      ...(settleRestartedTurn ? {
        beforeSignalExactTrackedRunner: async (current, continuesAdmittedStop) => {
          if (await options?.beforeSignalExactTrackedRunner?.(current, continuesAdmittedStop) === false) return false;
          if (continuesAdmittedStop || !current.reattachedFromDiskMarker
              || current.agentRuntimeRunnerRestartDisposition !== 'runner_authority_unavailable') return true;
          const turn = resolveTrackedSessionActiveTurn(resolveTrackedSessionExitSettlementEvidence(current));
          // Graceful shutdown of a released runner can publish completion for its partial answer.
          if (turn) await settleRestartedTurn(buildObservedExitTurnEnd(turn, { hostLost: true, observedAt: Date.now() }));
          return true;
        },
      } : {}),
    });
    if (!isTerminalHostPhysicallyRetiredStopResult(result)) return result;
    // The stop stands either way; without this ask the message stays visibly queued.
    await input.withAccess(tracked, async access => {
      const requester = access.requesterBootstrap;
      if (!requester && !isCustodianTrackedSession(access)) throw new Error('requester_session_context_unavailable');
      const { credentials, serverHttpBaseUrl } = requester ?? access;
      await requestQueuedInputActivation({ sessionId, token: credentials.token, serverHttpBaseUrl, signal: access.retainedRecordSignal,
        readSettings: async () => {
          if (requester) return requester.savedSecretOperationContext?.readSnapshot()?.settings;
          await input.ownSettingsRead;
          return readOwnAccountSettings(credentials);
        } });
    })
      .catch((error: unknown) => logger.warn('[DAEMON RUN] Messages waiting for a Session this computer stopped could not be started',
        { sessionId, error: serializeAxiosErrorForLog(error) }));
    return result;
  };
}

/** The guard stops exactly the runner it judged, while its reason still holds. */
export function createGuardSessionRunnerStop(input: Parameters<typeof createComputerSessionStop>[0]) {
  const stop = createComputerSessionStop(input);
  return async (sessionId: string, tracked: TrackedSession, signal: AbortSignal): Promise<boolean> => {
    const receipt = tracked.guardStopReceipt;
    return isTerminalHostPhysicallyRetiredStopResult(await stop(sessionId, tracked, {
      expectedTrackedRunner: { tracked, sessionRunnerPid: tracked.sessionRunnerPid,
        processStartTimeMs: tracked.processStartTimeMs, processCommandHash: tracked.processCommandHash },
      beforeSignalExactTrackedRunner: () => {
        if (signal.aborted) return false;
        receipt?.admitStop();
        return true;
      },
    }));
  };
}
