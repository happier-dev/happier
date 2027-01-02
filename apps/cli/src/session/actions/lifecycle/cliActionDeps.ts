import { completeOfflineSessionDelete } from '@happier-dev/protocol/actions/executor/session/delete';
import { listCurrentAccountMachines } from '@/api/machine/resolveCurrentAccountMachineTarget';
import { isMachineReachableV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import type { ResolvedSessionTransport } from '../cliActionDeps/types';
import type { CliActionDepsParams, CurrentMachineControlIdentity } from '../cliActionDeps/types';
import { rejectUndispatchedSessionAgentTransition } from '@happier-dev/protocol/sessions/agentTransitionEffectStage';
import type { SessionRollbackRpcParams } from '@happier-dev/protocol/sessions/rollback';
import { SESSION_ROLLBACK_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { randomUUID } from 'node:crypto';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readAgentStartCallerWorkDepthV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { isPermissionModeGrantedV1, resolveEffectiveApiTokenPermissionModeV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { resolveEffectivePermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import type { ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import { SESSION_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import type { parsePermissionIntentAlias } from '@happier-dev/agents';
import type { buildCausalSessionInputAdmissionV1, buildPluginSessionInputAdmissionV1 } from '@/session/services/sessionInputAdmissionIdentity';
import type { setSessionArchivedState } from '@/session/services/setSessionArchivedState';
import type { AdmittedResumeReplacement } from '@/session/services/requestInactiveSessionResume';
import { SessionResumeRequestV1Schema } from '@happier-dev/protocol/sessions/control/sessionResumeRequestV1';
import type { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import type { callMachineRpc } from '@/session/transport/rpc/machineRpc';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readMachineActionRpcResult } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { isPresentPersonResumeRoot, type CliMachineActionCall } from '@/session/actions/cliActionDeps/machineTransport';
import { projectSessionResumeActionFailure, type CliSessionActionTransport } from '@/session/transport/cliActionTransport';
import { isFullSessionId } from '@/session/query/resolveSessionId';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
type FamilyActionDeps = Pick<ActionExecutorDeps, 'sessionDelete' | 'sessionOpen' | 'sessionFork' | 'sessionContinueWithReplay' | 'sessionRollback' | 'checkpointCodeRollback' | 'sessionContinuationInspect' | 'sessionAgentTransition' | 'sessionArchiveSet'> & Required<Pick<ActionExecutorDeps, 'sessionOpen' | 'sessionFork' | 'sessionRollback'>>;

export function createCliSessionLifecycleActionDeps(
  params: CliActionDepsParams,
  { callMachineAction, callResolvedSessionRpc, callSessionRpcForTransport, sessionRpcAuthority, normalizeStringValue, notSupported, readCurrentMachineControlIdentity, readTransportSessionOwnerMetadata, readTransportSessionOwnerMetadataForResume, resolveServerRequestHeaders, resolveTransportForSession, resumeInactiveSessionTransport, sessionStop }: Readonly<{
    sessionRpcAuthority: CliSessionActionTransport['sessionRpcAuthority'];

    callMachineAction: CliMachineActionCall;
    sessionStop: NonNullable<ActionExecutorDeps['sessionStop']>;
    callResolvedSessionRpc: (sessionId: string, method: string, request: unknown, signal?: AbortSignal) => Promise<unknown>;
    callSessionRpcForTransport: CliSessionActionTransport['callSessionRpcForTransport'];
    normalizeStringValue: (value: unknown) => string | null;
    notSupported: () => never;
    readCurrentMachineControlIdentity: () => Promise<CurrentMachineControlIdentity>;
    readTransportSessionOwnerMetadata: CliSessionActionTransport['readTransportSessionOwnerMetadata'];
    readTransportSessionOwnerMetadataForResume: CliSessionActionTransport['readTransportSessionOwnerMetadataForResume'];
    resolveServerRequestHeaders: (context: ActionExecutorContext | undefined, effectActionId: string, request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
    resolveTransportForSession: (idOrPrefix: string, signal?: AbortSignal, caller?: Readonly<{ context: ActionExecutorContext; actionId: ActionId }>, expectedSessionAddress?: ActionExecutorContext['expectedSessionAddress']) => Promise<ResolvedSessionTransport | Readonly<{
    ok: false;
    code: string;
    candidates?: string[];
  }>>;
    resumeInactiveSessionTransport: CliSessionActionTransport['resumeInactiveSessionTransport'];
  }>,
): FamilyActionDeps {
  return {
    sessionDelete: async ({ input, context, deleteFromHome }) => {
      if (!params.credentials) return notSupported();
      // An admitted immutable id cannot become another Session's tag after deletion.
      const authorization = context.externalActionExecutionAuthorization;
      const sessionId = input.sessionId.trim();
      const direct = params.machineActionDirectTargetTransport;
      const admittedMachineId = direct && authorization?.binding.machineId === direct.machineId
        && authorization.binding.actionId === SESSION_DELETE_ACTION_ID_V1 ? direct.machineId : null;
      const expectedSessionAddress = context.expectedSessionAddress ?? (authorization && isFullSessionId(sessionId)
        ? { serverId: authorization.binding.serverIdentityId, sessionId } : undefined);
      if (admittedMachineId && direct?.sessionDelete && (!expectedSessionAddress || expectedSessionAddress.sessionId === sessionId)) {
        // A guest's scoped start already gives this installation the key and directory kind of its exact Session.
        const kept = await (context as RpcActionExecutorContext).openRequesterSessionHere?.(sessionId, context.signal);
        if (kept) {
          if (kept.material.mode === 'e2ee') kept.material.dataEncryptionKey.fill(0);
          return direct.sessionDelete({ input: { ...input, sessionId }, context, deleteFromHome,
            sessionMetadata: kept.directoryKind === 'managed' ? { sessionDirectoryV1: { v: 1, kind: 'managed' } } : undefined });
        }
      }
      const transport = await resolveTransportForSession(input.sessionId, context.signal,
        { context, actionId: 'session.delete' }, expectedSessionAddress);
      // Home remains the authority for absent Sessions; no native authority is fabricated.
      if (!transport.ok) return transport.code === 'session_not_found'
        ? deleteFromHome() : { ok: false, errorCode: transport.code, error: transport.code };
      const metadata = readTransportSessionOwnerMetadata(transport);
      // The receiving Machine already has the signed root for this exact Session.
      // A content view without placement must not bypass its native owner.
      const machineId = normalizeStringValue(transport.rawSession.machineId)
        ?? normalizeStringValue(metadata?.machineId)
        ?? (expectedSessionAddress?.sessionId === transport.sessionId ? admittedMachineId : null);
      if (!machineId) return deleteFromHome(undefined, metadata);
      if (direct?.machineId === machineId) {
        if (!direct.sessionDelete) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
        return direct.sessionDelete({ input: { ...input, sessionId: transport.sessionId }, context, deleteFromHome, sessionMetadata: metadata });
      }
      const [machine] = await listCurrentAccountMachines({ token: params.token, credentials: params.credentials,
        ...(authorization ? { authorization } : {}), effectActionId: 'session.delete',
        serverHttpBaseUrl: params.serverHttpBaseUrl, projection: 'hostFacts', machineIds: [machineId],
        ...(context.signal ? { signal: context.signal } : {}) });
      if (machine && !isMachineReachableV1({ machine })) {
        return completeOfflineSessionDelete(await deleteFromHome(undefined, metadata), machineId, metadata);
      }
      return readMachineActionRpcResult(await callMachineAction({
        machineId, method: SESSION_RPC_METHODS.SESSION_DELETE, request: { ...input, sessionId: transport.sessionId },
        effectActionId: 'session.delete', exactMachine: true, context,
        authorization: { kind: 'session.write', sessionId: transport.sessionId },
        ...(context.authority ? { authority: context.authority } : {}),
        ...(context.serverId ? { serverId: context.serverId } : {}),
        ...(context.signal ? { signal: context.signal } : {}),
        ...(context.actionRequestId ? { requestId: context.actionRequestId } : {}),
      }));
    },
    sessionOpen: async ({ sessionId, serverId, resumeRequest, actionRequestId, signal, approvedNewDirectoryCreation }, context) => {
      const exactServerId = normalizeStringValue(serverId);
      const boundServerId = normalizeStringValue(params.serverId);
      if (!exactServerId || !boundServerId || exactServerId !== boundServerId
        && !(params.machineActionDirectTargetTransport && exactServerId === params.serverIdentityId)) {
        return { ok: false, errorCode: 'session_not_found', error: 'session_not_found' };
      }
      const transport = await resolveTransportForSession(sessionId, signal,
        context ? { context, actionId: 'session.open' } : undefined);
      if (!transport.ok) {
        return { ok: false, errorCode: transport.code, error: transport.code };
      }
      const direct = params.machineActionDirectTargetTransport;
      if (resumeRequest) {
        const request = SessionResumeRequestV1Schema.safeParse(resumeRequest);
        if (!request.success || request.data.sessionId !== transport.sessionId || !direct) {
          return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
        }
      }
      const replacement = transport.rawSession.replacementContinuation;
      let admittedReplacement: AdmittedResumeReplacement | undefined;
      let openedOwnerMetadata: Record<string, unknown> | null | undefined;
      // Pending Resume carries just the Session and request IDs. The same signed root admits its replacement.
      if (direct && (resumeRequest || (replacement && context?.externalActionExecutionAuthorization))) {
        let machineId = normalizeStringValue(transport.rawSession.machineId);
        if (!machineId) {
          openedOwnerMetadata = await readTransportSessionOwnerMetadataForResume(transport, context);
          signal?.throwIfAborted();
          machineId = normalizeStringValue(openedOwnerMetadata?.machineId);
        }
        if (direct.machineId !== machineId) {
          const receivingContext: RpcActionExecutorContext | undefined = context;
          const verified = receivingContext?.verifiedExternalActionRequester?.authorization;
          const binding = verified?.binding;
          const target = context?.externalActionTarget;
          if (replacement?.status !== 'resume' || replacement.machineId !== direct.machineId
            || replacement.installationId !== params.externalActionMachineInstallationId
            || verified !== context?.externalActionExecutionAuthorization
            || !binding || !isPresentPersonResumeRoot(binding, context) || binding.machineId !== direct.machineId
            || binding.installationId !== replacement.installationId || binding.target.kind !== 'machine'
            || binding.target.machineId !== direct.machineId || target?.kind !== 'session'
            || target.sessionId !== transport.sessionId) {
            return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
          }
          admittedReplacement = replacement;
        }
      }
      if (transport.rawSession.active === true && !resumeRequest) {
        return {
          ok: true,
          status: 'opened',
          sessionId: transport.sessionId,
          serverId: exactServerId,
          address: { serverId: exactServerId, sessionId: transport.sessionId },
        };
      }
      const localId = normalizeStringValue(actionRequestId) ?? `session.open:${transport.sessionId}`;
      const resumed = await resumeInactiveSessionTransport({
        transport,
        localId,
        effectActionId: 'session.open',
        ...(context ? { context } : {}),
        ...(resumeRequest ? { resumeRequest } : {}),
        ...(admittedReplacement ? { admittedReplacement, waitForReady: true } : {}),
        ...(openedOwnerMetadata === undefined ? {} : { openedOwnerMetadata }),
        ...(approvedNewDirectoryCreation === true || resumeRequest?.approvedNewDirectoryCreation === true
          ? { approvedNewDirectoryCreation: true } : {}),
        ...(signal ? { signal } : {}),
      });
      return resumed.ok
        ? {
            ok: true,
            status: 'opened',
            sessionId: transport.sessionId,
            serverId: exactServerId,
            address: { serverId: exactServerId, sessionId: transport.sessionId },
          }
        : projectSessionResumeActionFailure(resumed);
    },
    sessionFork: async ({
      sessionId,
      forkPoint,
      strategy,
      replaySummaryRunner,
      replayMaxSeedChars,
      requestId,
      approvalProfileId,
      signal,
    }, context) => {
      if (!params.credentials) return notSupported();
      const transport = await resolveTransportForSession(sessionId, signal, context ? { context, actionId: 'session.fork' } : undefined);
      if (!transport.ok) {
        return { ok: false, errorCode: transport.code, error: transport.code };
      }
      const metadata = readTransportSessionOwnerMetadata(transport);
      const machineId = normalizeStringValue(transport.rawSession.machineId)
        ?? normalizeStringValue(metadata?.machineId);
      if (!machineId) {
        return { ok: false, errorCode: 'machine_not_found', error: 'machine_not_found' };
      }
      return await callMachineAction({
        machineId,
        method: RPC_METHODS.SESSION_FORK,
        // The fork owns replay preparation and child startup until the caller cancels.
        timeoutMs: null,
        context,
        authority: context?.authority,
        effectActionId: 'session.fork',
        authorization: { kind: 'session.write', sessionId: transport.sessionId },
        request: {
          v: 1,
          parentSessionId: transport.sessionId,
          forkPoint,
          ...(strategy ? { strategy } : {}),
          ...(replaySummaryRunner ? { replaySummaryRunner } : {}),
          ...(replayMaxSeedChars !== undefined ? { replayMaxSeedChars } : {}),
          ...(requestId ? { requestId } : {}),
          ...(approvalProfileId !== undefined ? { approvalProfileId } : {}),
        },
        ...(signal ? { signal } : {}),
      });
    },
    sessionContinueWithReplay: async (args) => {
      if (!params.credentials) return notSupported();
      const machineId = (await readCurrentMachineControlIdentity()).machineId;
      if (!machineId) {
        return { ok: false, errorCode: 'machine_not_found', error: 'machine_not_found' };
      }
      const { signal, ...request } = args;
      const { callMachineRpc } = await import("@/session/transport/rpc/machineRpc");
      return readMachineActionRpcResult(await callMachineRpc({
        credentials: params.credentials,
        machineId,
        method: RPC_METHODS.SESSION_CONTINUE_WITH_REPLAY,
        authorization: { kind: 'session.write', sessionId: request.replay.previousSessionId },
        request,
        // Replay preparation and startup follow their containing caller lifetime.
        timeoutMs: null,
        ...(signal ? { signal } : {}),
      }));
    },
    sessionRollback: async ({ sessionId, target, mode, signal }, context) => {
      const request: SessionRollbackRpcParams = { v: 1, target: target ?? { type: 'latest_turn' }, ...(mode ? { mode } : {}) };
      const method = SESSION_RPC_METHODS.SESSION_ROLLBACK;
      if (sessionId === params.sessionId && params.invokeBoundSessionRpc) {
        return await params.invokeBoundSessionRpc(method, request, signal);
      }
      const authority = sessionRpcAuthority(SESSION_ROLLBACK_ACTION_ID_V1, context);
      const transport = await resolveTransportForSession(sessionId, signal,
        context ? { context, actionId: SESSION_ROLLBACK_ACTION_ID_V1 } : undefined, context?.expectedSessionAddress);
      if (!transport.ok) return { ok: false, errorCode: transport.code, error: transport.code };
      if (transport.rawSession.active === false) {
        if (target?.type !== 'before_user_message' || !transport.rawSession.rollbackEligibleTurnStarts?.includes(target.userMessageSeq)) {
          return { ok: false, errorCode: 'action_disabled', error: 'action_disabled' };
        }
        const resumed = await resumeInactiveSessionTransport({
          transport, localId: context?.actionRequestId ?? randomUUID(), effectActionId: SESSION_ROLLBACK_ACTION_ID_V1,
          context, signal, waitForReady: true,
        });
        if (!resumed.ok) return projectSessionResumeActionFailure(resumed);
      }
      return await callSessionRpcForTransport(transport, method, request, signal, undefined, authority);
    },
    checkpointCodeRollback: async ({ request, signal }) => await callResolvedSessionRpc(
      request.sessionId,
      SESSION_RPC_METHODS.SESSION_CHECKPOINT_CODE_ROLLBACK,
      request,
      signal,
    ),
    sessionContinuationInspect: async ({ input, context }) => {
      const operationContext = params.savedSecretOperationContext;
      if ('selections' in input) {
        const { selections } = input;
        if (!params.credentials) return { status: 'batch', inspections: selections.map(() => ({ status: 'answered',
          inspection: { type: 'unavailable', reason: 'operation_unavailable' } })) };
        const { inspectSessionContinuations } = await import('@/session/agentTransition/sessionContinuationInspection');
        const batch = await inspectSessionContinuations({ credentials: params.credentials,
          ...(operationContext ? { operationContext } : {}),
          ...(context.signal ? { signal: context.signal } : {}),
          request: { v: 1, sourceSessionId: input.sessionId, selections } });
        return { status: 'batch', inspections: batch.inspections.map(inspection => ({ status: 'answered', inspection })) };
      }
      if (!params.credentials) return { status: 'answered', inspection: { type: 'unavailable', reason: 'operation_unavailable' } };
      const invocation: Parameters<typeof import('@/session/agentTransition/sessionContinuationInspection').inspectSessionContinuation>[0] = {
        credentials: params.credentials, request: { v: 1, sourceSessionId: input.sessionId, selection: input.selection,
          ...(input.includeResumeEligibility ? { includeResumeEligibility: true } : {}) },
        ...(operationContext ? { operationContext } : {}),
        ...(context.signal ? { signal: context.signal } : {}),
      };
      const { inspectSessionContinuation } = await import('@/session/agentTransition/sessionContinuationInspection');
      return { status: 'answered', inspection: await inspectSessionContinuation(invocation) };
    },
    sessionAgentTransition: async ({ request, context, sessionInputSource }) => {
      if (!params.credentials || !context.actionCaller || !context.authority) return rejectUndispatchedSessionAgentTransition('forbidden');
      const root = context.externalActionExecutionAuthorization;
      if (root && (!params.externalActionMachineRequestPrivateKey || !params.externalActionMachineInstallationId)) {
        return rejectUndispatchedSessionAgentTransition('forbidden');
      }
      const caller = context.actionCaller;
      if (sessionInputSource && caller?.kind !== 'session') return rejectUndispatchedSessionAgentTransition('forbidden');
      const { buildCausalSessionInputAdmissionV1, buildHostCallerSessionInputAdmissionV1, buildPluginSessionInputAdmissionV1 } = await import("@/session/services/sessionInputAdmissionIdentity");
      const inputAdmission = sessionInputSource && caller?.kind === 'session'
        ? buildCausalSessionInputAdmissionV1({ ...sessionInputSource, callerDepth: readAgentStartCallerWorkDepthV1(caller),
            ...(context.actionRequestAttributionV1 ? { actionRequestAttributionV1: context.actionRequestAttributionV1 } : {}) })
        : caller?.kind === 'plugin'
          ? buildPluginSessionInputAdmissionV1({ caller, surface: context.surface,
              ...(context.actionRequestAttributionV1 ? { actionRequestAttributionV1: context.actionRequestAttributionV1 } : {}) })
          : caller?.kind === 'host' && (context.authority === 'present_user' || context.externalActionCredential)
            ? buildHostCallerSessionInputAdmissionV1({ surface: context.surface, authority: context.authority,
                descendant: context.actionRequestAttributionV1 !== undefined })
            : undefined;
      if (context.authority !== 'present_user' && !inputAdmission) return rejectUndispatchedSessionAgentTransition('forbidden');
      let restrictedAdmission = inputAdmission;
      if (inputAdmission && context.authority !== 'present_user' && caller?.kind !== 'session') {
        const { parsePermissionIntentAlias } = await import("@happier-dev/agents");
        let ceiling = (typeof context.callerPermissionMode === 'string'
          ? parsePermissionIntentAlias(context.callerPermissionMode) : null) ?? 'default';
        const constraints = [context.callerInputConstraints, context.externalActionCredential?.grant]
          .filter(value => value !== undefined);
        if (constraints.some(constraint => !isPermissionModeGrantedV1(constraint, ceiling))) {
          const restricted = constraints.find(constraint => constraint.permissionModes !== null);
          if (!restricted || restricted.permissionModes === null) return rejectUndispatchedSessionAgentTransition('forbidden');
          const { parsePermissionIntentAlias } = await import("@happier-dev/agents");
          const permissionModes = restricted.permissionModes.filter(mode => {
            if (constraints.some(constraint => !isPermissionModeGrantedV1(constraint, mode))) return false;
            const narrowed = resolveEffectivePermissionMode({ currentMode: ceiling, admittedPermissionCeiling: mode });
            return narrowed.ok && narrowed.effectiveMode === parsePermissionIntentAlias(mode);
          });
          const granted = resolveEffectiveApiTokenPermissionModeV1({ permissionModes }, ceiling);
          if (!granted) return rejectUndispatchedSessionAgentTransition('forbidden');
          const narrowed = resolveEffectivePermissionMode({ currentMode: ceiling, admittedPermissionCeiling: granted });
          if (!narrowed.ok) return rejectUndispatchedSessionAgentTransition('forbidden');
          const canonicalCeiling = parsePermissionIntentAlias(narrowed.effectiveMode);
          if (!canonicalCeiling) return rejectUndispatchedSessionAgentTransition('forbidden');
          ceiling = canonicalCeiling;
        }
        if (constraints.some(constraint => !isPermissionModeGrantedV1(constraint, ceiling))) {
          return rejectUndispatchedSessionAgentTransition('forbidden');
        }
        restrictedAdmission = { ...inputAdmission, request: { ...inputAdmission.request, permission: {
          ...inputAdmission.request.permission, requestedPermissionCeiling: ceiling,
        } } };
      }
      const invocation: Parameters<typeof import('@/session/agentTransition/sessionAgentTransitionCoordinator').runSessionAgentTransition>[0] = {
        credentials: params.credentials, request,
        connectedServiceAdmission: request.selection.connectedServices || request.selection.multiProviderPoolLegIndex !== undefined
          ? await params.resolveTransitionConnectedServiceAdmission?.({ sessionId: request.sessionId, signal: context.signal })
          : undefined,
        ...(context.actionRequestId ? { actionRequestId: context.actionRequestId } : {}),
        serverIdentityId: context.serverIdentityId ?? params.serverIdentityId,
        ...(context.authority ? { executionAuthority: context.authority } : {}),
        ...(params.savedSecretOperationContext ? { operationContext: params.savedSecretOperationContext } : {}),
        ...(context.signal ? { signal: context.signal } : {}),
        ...(restrictedAdmission ? { inputAdmission: restrictedAdmission } : {}),
        ...(context.callerInputConstraints ? { callerInputConstraints: context.callerInputConstraints } : {}),
        ...(context.externalActionCredential ? { credentialInputConstraints: context.externalActionCredential.grant } : {}),
        ...(context.externalActionExecutionAuthorization ? { callerInputAuthorization: context.externalActionExecutionAuthorization } : {}),
        ...(root ? { externalAction: { context: { ...context, externalActionTarget: { kind: 'session' as const, sessionId: request.sessionId } },
          effectActionId: root.binding.actionId, installationId: params.externalActionMachineInstallationId!,
          privateKey: params.externalActionMachineRequestPrivateKey! } } : {}),
        deps: {
          // Consume the installed Action effect, including requester-local native
          // Stop. Calling the service directly bypasses that host composition.
          requestSessionStop: async ({ idOrPrefix, stopIntent }) => {
            const stop = await sessionStop({ sessionId: idOrPrefix, stopIntent, context,
              ...(context.signal ? { signal: context.signal } : {}) });
            const { projectSessionStopActionCommandResult } = await import('@/session/services/requestSessionStop');
            return projectSessionStopActionCommandResult(idOrPrefix, stop);
          },
          ...(root && params.machineActionDirectTargetTransport?.machineId === root.binding.machineId ? {
            requestInactiveSessionResume: async (resume) => {
              const { requestInactiveSessionResume } = await import('@/session/services/requestInactiveSessionResume');
              const machineId = normalizeStringValue(resume.rawSession.machineId) ?? normalizeStringValue(resume.metadata.machineId);
              if (machineId !== root.binding.machineId) return requestInactiveSessionResume(resume);
              // Activate through the same installed Action admission as Stop.
              const { externalAction: _externalAction, ...admittedResume } = resume;
              return requestInactiveSessionResume({
                ...admittedResume, machineRpcTransportMachineId: machineId,
                machineRpcTransport: (method, request, options) => callMachineAction({
                  machineId, method, request, ...options, context, effectActionId: root.binding.actionId,
                  exactMachine: true, requireCurrentMachine: true,
                }),
              });
            },
          } : {}),
          ...(params.actionsSettingsProvider?.getAccountSettings
            ? { readAccountSettings: () => params.actionsSettingsProvider!.getAccountSettings!() ?? null } : {}),
        },
        ...(params.machineAdmissionTransport ? { machineAdmissionTransport: params.machineAdmissionTransport } : {}),
      };
      const { runSessionAgentTransition } = await import('@/session/agentTransition/sessionAgentTransitionCoordinator');
      return await runSessionAgentTransition(invocation);
    },

    sessionArchiveSet: async ({ sessionId, archived, context }) => {
      if (!params.credentials) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      const effectActionId = archived ? 'session.archive' : 'session.unarchive';
      const { setSessionArchivedState } = await import("@/session/services/setSessionArchivedState");
      return await setSessionArchivedState({ credentials: params.credentials, sessionId, archived: archived === true,
        serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.(),
        ...(archived && context?.actionCaller?.kind === 'workflowRun' ? { originRunId: context.actionCaller.runId } : {}),
        ...(context && readRequesterAccountActionContext(context.externalActionExecutionAuthorization)?.sessionStop ? { stopActiveSession: async (target, signal) => {
          const { projectSessionStopActionCommandResult } = await import('@/session/services/requestSessionStop');
          const stop = await sessionStop({ sessionId: target, stopIntent: 'lifecycle_control', context,
            ...(signal ? { signal } : {}) });
          return projectSessionStopActionCommandResult(target, stop);
        } } : {}),
        ...(context?.signal ? { signal: context.signal } : {}),
        resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context, effectActionId, request),
        ...(context?.externalActionExecutionAuthorization && params.externalActionMachineRequestPrivateKey
          && params.externalActionMachineInstallationId ? { externalAction: { context, effectActionId,
            privateKey: params.externalActionMachineRequestPrivateKey, installationId: params.externalActionMachineInstallationId } } : {}),
      });
    },
  };
}
