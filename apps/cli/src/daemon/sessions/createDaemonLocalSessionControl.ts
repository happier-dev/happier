import { randomUUID } from 'node:crypto';

import { SESSION_LIST_ACTION_ID_V1, SESSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions';
import type { SignedRootActionExecuteRequest } from '../externalActions/signedRootActionControl';
import { buildSessionStopHoldV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { describeUnreachableHome, isLocalSessionControl } from '@/session/actions/localSessionControl';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import type { SessionHostStopOptions } from '@/session/transport/rpc/localSessionRpcChannel';
import { LocalSessionRpcUnavailableError } from '@/session/transport/rpc/localSessionRpcChannel';

import type { DaemonSessionMutationCustody } from '../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { isAnotherAccountsSession, keepsAccountContentClosed, readTrackedRequester } from '../sessionEncryption/requesterSessionAccountContextCustody';
import { SESSION_AGENT_TERMINAL_OPS, type SessionAgentTerminalRouteRequest } from '../sessionAgentTerminalRoute';
import type { TrackedSession } from '../types';
import type { ChildExitHandler } from './onChildExited';
import type { TrackedSessionMap } from './sessionTrackingKey';
import { projectSessionStopOutcomeV1 } from '@happier-dev/protocol/sessions/control/contract';
import { createStopSession } from './stopSession';
import { waitForExistingSessionExitIfStopRequested } from './waitForExistingSessionExitIfStopRequested';
import { waitForTrackedRunnerProcessesExit } from './waitForTrackedRunnerProcessesExit';

export function observeExactStopExit(trackedSessionsByKey: TrackedSessionMap, onChildExited: (...args: Parameters<ChildExitHandler>) => Promise<void>) {
  return {
    areTrackedRunnersExited: ({ runners }: Parameters<NonNullable<Parameters<typeof createStopSession>[0]['areTrackedRunnersExited']>>[0]) =>
      waitForTrackedRunnerProcessesExit({ runners, timeoutMs: 0, pollIntervalMs: 0 }),
    waitForTrackedRunnersExit: async ({ sessionId, runners }: Parameters<NonNullable<Parameters<typeof createStopSession>[0]['waitForTrackedRunnersExit']>>[0]) => {
      await waitForExistingSessionExitIfStopRequested({
        sessionId, expectedRunners: runners, trackedSessionsByKey,
        timeoutMs: configuration.daemonStopSessionWaitForExitMs,
        pollIntervalMs: configuration.daemonStopSessionWaitForExitPollIntervalMs,
        onExitObserved: onChildExited,
      });
      return runners.every(({ trackingKey }) => !trackedSessionsByKey.has(trackingKey));
    },
  };
}

export function createDaemonLocalSessionControl(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  serverBaseUrl: string;
  machineId: string;
  trackedSessionsByKey: TrackedSessionMap;
  mutationCustody: Partial<Pick<DaemonSessionMutationCustody, 'stageStopHold'>>;
  stop: ReturnType<typeof createStopSession>;
}>) {
  const notice = describeUnreachableHome(params.serverBaseUrl);
  const unavailable = { ok: false, errorCode: 'server_unreachable', error: notice } as const;
  const readSessions = (accountId: string) => {
    if (readRestrictedMachineCredentialScope(params.credentials.token)) return [];
    return [...params.trackedSessionsByKey.values()].filter((tracked): tracked is TrackedSession & { happySessionId: string } => {
      const requester = readTrackedRequester(tracked, params.serverId);
      return !!tracked.happySessionId && tracked.reportMarkerCustody?.retiring !== true
        && (tracked.processStartTimeMs !== undefined || tracked.processCommandHash !== undefined)
        && (!requester || requester.serverId === params.serverId && requester.machineId === params.machineId)
        && !isAnotherAccountsSession(tracked, accountId) && !keepsAccountContentClosed(tracked, accountId);
    });
  };
  const exactRunner = (tracked: TrackedSession) => ({
    tracked, sessionRunnerPid: tracked.sessionRunnerPid,
    processStartTimeMs: tracked.processStartTimeMs, processCommandHash: tracked.processCommandHash,
  });
  const stop = async (tracked: TrackedSession & { happySessionId: string }, accountId: string, requestId: string = randomUUID()) => {
    const sessionId = tracked.happySessionId;
    const stage = params.mutationCustody.stageStopHold;
    if (!stage) return { status: 'incomplete', reason: 'explicit_stop_failed' } as const;
    const hold = buildSessionStopHoldV1({ rawSession: { id: sessionId }, stopIntent: 'explicit_stop', requestId, requestedAtMs: Date.now() });
    if (hold.kind !== 'hold') return { status: 'incomplete', reason: 'explicit_stop_failed' } as const;
    let staged: Promise<void> | undefined;
    return await params.stop(sessionId, {
      transport: 'local_http', stoppedByPerson: true,
      expectedTrackedRunner: exactRunner(tracked),
      beforeSignalExactTrackedRunner: async () => {
        staged ??= stage({ sessionId, accountId, machineId: params.machineId, hold: hold.stop });
        await staged;
        return true;
      },
    });
  };
  return {
    readSessions, stop, unavailable,
    retireForDrain(tracked: TrackedSession & { happySessionId: string }, stop: Pick<SessionHostStopOptions, 'hostStopping'>) {
      return params.stop(tracked.happySessionId, { ...stop, expectedTrackedRunner: exactRunner(tracked) });
    },
    async attach({ sessionId, op, request }: SessionAgentTerminalRouteRequest, accountId: string, signal: AbortSignal) {
      if (!readSessions(accountId).some(tracked => tracked.happySessionId === sessionId)) return { kind: 'unavailable' } as const;
      try {
        const response = await callSessionRpc({ token: params.credentials.token, sessionId,
          method: `${sessionId}:${SESSION_AGENT_TERMINAL_OPS[op]}`, request, timeoutMs: null, signal, mode: 'plain', localOnly: true });
        return { kind: 'attached', response } as const;
      } catch (error) {
        if (!(error instanceof LocalSessionRpcUnavailableError)) throw error;
        return { kind: 'unavailable' } as const;
      }
    },
    async execute(request: SignedRootActionExecuteRequest, custody: Readonly<{ serverIdentityId: string; accountId: string }>): Promise<ActionExecuteResult | null> {
      if (!isLocalSessionControl(request.actionId) || readRestrictedMachineCredentialScope(params.credentials.token)) return null;
      const sessions = readSessions(custody.accountId);
      if (request.actionId === SESSION_LIST_ACTION_ID_V1) {
        const { SessionListActionInputV1Schema } = await import('@happier-dev/protocol/actions/actionSpecs');
        const parsed = SessionListActionInputV1Schema.safeParse(request.input);
        if (!parsed.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        const { activeOnly: _activeOnly, includeRows: _includeRows, limit, ...filters } = parsed.data;
        if (Object.values(filters).some(value => value != null && value !== false)) return unavailable;
        return { ok: true, result: { notice, localSessions: sessions.slice(0, limit ?? sessions.length)
          .map(session => ({ id: session.happySessionId, active: true })) } };
      }
      const { loadSignedRootActionSpecAsync } = await import('@happier-dev/protocol/actions/actionSpecsAsync');
      const parsed = (await loadSignedRootActionSpecAsync(request.actionId))?.inputSchema.safeParse(request.input);
      if (!parsed?.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      const input = parsed.data;
      if (!input || typeof input !== 'object' || !('sessionId' in input)) return unavailable;
      if ('serverId' in input && input.serverId !== undefined
        && input.serverId !== params.serverId && input.serverId !== custody.serverIdentityId) return unavailable;
      if (request.actionId === SESSION_STOP_ACTION_ID_V1 && 'stopIntent' in input
        && input.stopIntent === 'lifecycle_control') return unavailable;
      const tracked = sessions.find(session => session.happySessionId === input.sessionId);
      if (!tracked) return unavailable;
      if (request.actionId === SESSION_STOP_ACTION_ID_V1) {
        const result = await stop(tracked, custody.accountId, request.actionRequestId);
        return { ok: true, result: { sessionId: tracked.happySessionId, stopped: result.status === 'stopped',
          ...(result.status !== 'stopped' ? { stopOutcome: projectSessionStopOutcomeV1({
            result, sessionInactive: false, notFoundReason: 'local_session_not_found',
          }) } : {}) } };
      }
      return { ok: true, result: { notice, localSessions: [{ id: tracked.happySessionId, active: true }] } };
    },
  };
}
