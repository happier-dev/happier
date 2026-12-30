import { resolveAmbientConnectedAccountModelForModelIntent, resolveAmbientTeamCredentialModelForModelIntent } from '@happier-dev/agents/session/state/metadataReaders';
import type { StoredCredentials } from '@/persistence';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ProviderBoundModelRefSchema, SessionActiveModelSelectionV1Schema, SessionModelSelectionResolutionError } from '@happier-dev/protocol/providers/model-selection';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import type { QualifiedConnectedAccountPurposeBindingV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { SESSION_MODEL_NOT_SAVED_V1, SessionModelTransitionResultV1Schema, projectSessionModelTransitionRequestedSelectionV1, type SessionModelMutationExpectedV1, type SessionModelMutationReversalV1 } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { AGENT_CONVERSATION_STAYS_WITH_PROVIDER_REFUSAL, readSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { readSessionProviderBindingMetadataStateV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { leavesConversationWithProvider, resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import { SessionModelSelectionV2Schema, sessionModelSelectionV2TeamBindingIntent, type ConnectedAccountSessionModelRefV2, type PersonalSessionModelRef, type SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { isModelRefGrantedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import type { CallerInputConstraintsV1, ProviderConnectionId, ProviderBoundModelRef, SessionModelSelectionV2, SessionModelTransitionResultV1 } from '@happier-dev/protocol';
import { TeamCredentialProviderModelSelectionV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams';
import { readTeamCredentialProviderModelSelection, resolveRetainedTeamProviderBindingRevisionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { configuration } from '@/configuration';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { resolveAmbientProviderConnectionForModelIntent, resolveModelSelectionIntentFromSessionMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import {
  createModelIntentMetadataCasCandidate,
  createModelIntentV2MetadataCasCandidate,
  isInactiveModelIntentSessionActiveError,
  runModelIntentAtAuthoritativeDisposition,
} from '@happier-dev/agents/session/state/metadataWriters';

import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import { createSessionModelIntentCandidate } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import {
  projectPluginFailureMessage,
  projectPluginFailureText,
} from '@/plugins/runtime/lifecycle/utils';

import {
  resolveSessionTransportContext,
  type ResolveSessionTransportContextResult,
} from './resolveSessionTransportContext';
import { readServerIdentityIdFromFeaturesSnapshot, type CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { SessionTeamCredentialBindingIntentListV1 } from '@happier-dev/protocol/teams';
import { prepareDirectTeamModelChange } from './prepareDirectTeamModelChange';

type SetSessionModelLookupFailure = Readonly<Extract<
  ResolveSessionTransportContextResult,
  Readonly<{ ok: false }>
>>;
type SetSessionModelGrantFailure = Readonly<{ ok: false; code: 'model_not_granted' | typeof SESSION_MODEL_NOT_SAVED_V1; sessionId: string }>;

type SetSessionModelActiveResult = SessionModelTransitionResultV1 & Readonly<{
  sessionId: string;
}>;

const MODEL_TRANSITION_OWNER_UNAVAILABLE_CAUSE = {
  phase: 'turn_start', failureReason: 'unknown',
} as const;

type SetSessionModelInactiveResult = Readonly<{
  ok: true;
  status: 'intent_updated';
  sessionId: string;
  selection: ProviderBoundModelRef;
  updatedAt: number;
  metadata: Record<string, unknown>;
  version: number;
  reversal?: Extract<SessionModelMutationReversalV1, { owner: 'inactive' }>;
}>;

type SetSessionModelV2InactiveResult = Readonly<{
  ok: true;
  status: 'intent_updated';
  sessionId: string;
  selection: SessionModelSelectionV2;
  updatedAt: number;
  metadata: Record<string, unknown>;
  version: number;
}>;

type SetSessionTeamModelFailure = Readonly<{
  ok: false;
  status: 'restart_required' | 'team_resource_active_transition_unsupported';
  sessionId: string;
  reason: 'session_activated_before_team_resource_commit' | 'team_resource_binding_changed';
  requestedTeamSelection?: TeamCredentialProviderModelSelectionV1;
}>;

export type SetSessionModelResult =
  | SetSessionModelLookupFailure
  | SetSessionModelGrantFailure
  | SetSessionModelActiveResult
  | SetSessionModelInactiveResult
  | SetSessionModelV2InactiveResult
  | SetSessionTeamModelFailure;

type ResolvedSessionTransportContext = Extract<
  ResolveSessionTransportContextResult,
  Readonly<{ ok: true }>
>;

function resolveRequestedSelection(params: Readonly<{
  sessionTarget: ResolvedSessionTransportContext;
  metadata: ReturnType<typeof tryDecryptSessionOwnerMetadataView>;
  modelId?: string;
  modelSelection?: ConnectedAccountSessionModelRefV2;
  hasExplicitProviderConnectionId: boolean;
  explicitProviderConnectionId: ProviderConnectionId | null;
}>): Readonly<{
  selection: PersonalSessionModelRef;
  currentSelection: ProviderBoundModelRef;
}> | null {
  const metadata = params.metadata;
  if (!metadata) return null;
  const backendTarget = resolveBackendTargetFromSessionMetadata(metadata);
  if (!backendTarget) {
    throw new SessionModelSelectionResolutionError(
      'model_selection_agent_target_unknown',
    );
  }
  const agentTargetKey = buildBackendTargetKeyV2(backendTarget);
  const currentIntent = resolveModelSelectionIntentFromSessionMetadata(
    metadata,
    agentTargetKey,
  );
  const currentSelection: ProviderBoundModelRef =
    currentIntent?.selection ?? {
      agentTargetKey,
      providerConnectionId: null,
      modelId: 'default',
    };
  if (params.modelSelection) {
    if (params.modelSelection.agentTargetKey !== agentTargetKey) {
      throw new SessionModelSelectionResolutionError('model_selection_agent_target_unknown');
    }
    return { currentSelection, selection: params.modelSelection };
  }
  let providerConnectionId: string | null;
  if (params.hasExplicitProviderConnectionId) {
    providerConnectionId = params.explicitProviderConnectionId;
  } else {
    const connectedAccountModel = resolveAmbientConnectedAccountModelForModelIntent(
      metadata, agentTargetKey, params.modelId ?? null);
    if (connectedAccountModel) return { currentSelection, selection: connectedAccountModel };
    const ambient = resolveAmbientProviderConnectionForModelIntent({
      metadata,
      agentTargetKey,
      sessionActive: params.sessionTarget.rawSession.active === true,
    });
    if (ambient.status === 'unreadable') {
      throw new SessionModelSelectionResolutionError(ambient.code);
    }
    providerConnectionId = ambient.providerConnectionId;
  }
  return {
    currentSelection,
    selection: ProviderBoundModelRefSchema.parse({
      agentTargetKey,
      providerConnectionId,
      modelId: params.modelId,
    }),
  };
}

const ownsSession = ({ rawSession }: ResolvedSessionTransportContext) => readSessionAccessProjectionRoleV1(rawSession) === 'owner';
const modelNotSaved = ({ sessionId }: ResolvedSessionTransportContext) => ({ ok: false, code: SESSION_MODEL_NOT_SAVED_V1, sessionId }) as const;

/** The Session runs where nobody can write its owner's record. This process belongs to the owner, so it saves the choice. */
async function saveModelIntentAsRequester(params: Readonly<{
  credentials: StoredCredentials;
  sessionTarget: ResolvedSessionTransportContext;
  resolveAuthorizationHeaders?: Parameters<typeof updateSessionMetadataWithRetry>[0]['resolveAuthorizationHeaders'];
  commitDirectTeamModel?: Parameters<typeof updateSessionMetadataWithRetry>[0]['commitDirectTeamModel'];
}>, selection: SessionModelRef, notBefore: number): Promise<void> {
  await updateSessionMetadataWithRetry({
    token: params.credentials.token, credentials: params.credentials,
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    sessionId: params.sessionTarget.sessionId, rawSession: params.sessionTarget.rawSession,
    accountEncryptionCurrentness: params.sessionTarget.accountEncryptionCurrentness,
    updater: createSessionModelIntentCandidate({ selection, notBefore }, undefined).update,
    commitDirectTeamModel: params.commitDirectTeamModel,
  });
}

async function invokeActiveModelTransition(params: Readonly<{
  credentials: StoredCredentials;
  sessionTarget: ResolvedSessionTransportContext;
  selection: PersonalSessionModelRef;
  connectedAccountBinding?: QualifiedConnectedAccountPurposeBindingV1;
  currentSelection: ProviderBoundModelRef;
  metadata: ReturnType<typeof tryDecryptSessionOwnerMetadataView>;
  applyTiming?: 'immediate' | 'next_prompt';
  captureBefore?: boolean;
  expected?: SessionModelMutationExpectedV1;
  callerInputConstraints?: CallerInputConstraintsV1;
  externalAction?: Parameters<typeof callSessionRpc>[0]['externalAction'];
  resolveAuthorizationHeaders?: Parameters<typeof updateSessionMetadataWithRetry>[0]['resolveAuthorizationHeaders'];
}>): Promise<SetSessionModelActiveResult | SetSessionModelGrantFailure> {
  if (params.callerInputConstraints && !isModelRefGrantedV1(params.callerInputConstraints, params.selection)) {
    return { ok: false, code: 'model_not_granted', sessionId: params.sessionTarget.sessionId };
  }
  if (params.expected?.owner === 'inactive') {
    const requestedSelection = projectSessionModelTransitionRequestedSelectionV1(params.selection);
    return { ok: false, status: 'superseded', sessionId: params.sessionTarget.sessionId,
      activeSelection: requestedSelection, requestedSelection, reason: 'model_mutation_owner_changed' };
  }
  // An unconditional reassertion consumes the runner's published applied fact.
  // Intent alone is insufficient; conditional mutations still belong to the live owner.
  const catalog = params.metadata?.sessionModelsV1;
  const activeFact = SessionActiveModelSelectionV1Schema.safeParse(
    catalog && typeof catalog === 'object' && 'activeSelectionV1' in catalog
      ? catalog.activeSelectionV1 : undefined,
  );
  if (!('source' in params.selection) && !params.expected && !params.captureBefore
    && params.currentSelection.agentTargetKey === params.selection.agentTargetKey
    && params.currentSelection.providerConnectionId === params.selection.providerConnectionId
    && params.currentSelection.modelId === params.selection.modelId
    && activeFact.success
    && activeFact.data.selection.agentTargetKey === params.selection.agentTargetKey
    && activeFact.data.selection.providerConnectionId === params.selection.providerConnectionId
    && activeFact.data.selection.modelId === params.selection.modelId) {
    return { ok: true, status: 'already_active', sessionId: params.sessionTarget.sessionId,
      activeSelection: activeFact.data.selection };
  }

  let unsavedIntent: Readonly<{ updatedAt: number }> | undefined;
  let answered: SetSessionModelActiveResult;
  try {
    const { unsavedIntent: unsaved, ...result } = SessionModelTransitionResultV1Schema.parse(
      await callSessionRpc({
        token: params.credentials.token,
        ...params.sessionTarget,
        method:
          `${params.sessionTarget.sessionId}:${SESSION_RPC_METHODS.SESSION_MODEL_TRANSITION}`,
        request: { v: 1, selection: params.selection,
          ...(params.connectedAccountBinding ? { connectedAccountBinding: params.connectedAccountBinding } : {}),
          ...(params.applyTiming ? { applyTiming: params.applyTiming } : {}),
          ...(params.captureBefore !== undefined ? { captureBefore: params.captureBefore } : {}),
          ...(params.expected ? { expected: params.expected } : {}) },
        ...(params.externalAction ? { externalAction: params.externalAction } : {}),
      }),
    );
    const safeResult = !result.ok && result.reason
      ? { ...result, reason: projectPluginFailureMessage(result.reason) }
      : result;
    unsavedIntent = unsaved;
    answered = { ...safeResult, sessionId: params.sessionTarget.sessionId };
  } catch (error) {
    return {
      ok: false,
      status: 'owner_unavailable',
      sessionId: params.sessionTarget.sessionId,
      activeSelection: null,
      requestedSelection: projectSessionModelTransitionRequestedSelectionV1(params.selection),
      reason: projectPluginFailureText(error),
      failureCause: readSessionRuntimeFailureCause(error, 'turn_start') ?? MODEL_TRANSITION_OWNER_UNAVAILABLE_CAUSE,
    };
  }
  if (unsavedIntent) {
    if (!ownsSession(params.sessionTarget)) return answered.ok ? modelNotSaved(params.sessionTarget) : answered;
    await saveModelIntentAsRequester(params, params.selection, unsavedIntent.updatedAt);
  }
  return answered;
}

export async function setSessionModel(params: Readonly<{
  credentials: StoredCredentials;
  idOrPrefix: string;
  /** Captured by the existing exact-Home Action/CLI invocation, never caller input. */
  serverId?: string;
  modelId?: string;
  modelSelection?: ConnectedAccountSessionModelRefV2;
  connectedAccountBinding?: QualifiedConnectedAccountPurposeBindingV1;
  applyTiming?: 'immediate' | 'next_prompt';
  captureBefore?: boolean;
  unarm?: true;
  expected?: SessionModelMutationExpectedV1;
  providerConnectionId?: ProviderConnectionId | string | null;
  teamCredentialModel?: TeamCredentialProviderModelSelectionV1;
  teamVisibilityGrantConsent?: Readonly<{ teamId: string }>;
  /** Retained for caller compatibility; ordering is assigned by the owning CAS/RPC. */
  updatedAt?: number;
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
  expectedSessionAddress?: Parameters<typeof resolveSessionTransportContext>[0]['expectedSessionAddress'];
  context?: ActionExecutorContext;
  callerInputConstraints?: CallerInputConstraintsV1;
  externalAction?: Parameters<typeof callSessionRpc>[0]['externalAction'];
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'GET' | 'POST' | 'PATCH'; path: string; body?: unknown;
  }>) => Readonly<Record<string, string>> | null;
}>): Promise<SetSessionModelResult> {
  const mutationServerId = params.serverId ?? params.credentials.requesterSessionCredentialScope?.serverId ?? configuration.activeServerId;
  const mutationAccountId = readAccountIdFromToken(params.credentials.token);
  const sessionTarget = await resolveSessionTransportContext({
    reason: 'session-control',
    credentials: params.credentials,
    idOrPrefix: params.idOrPrefix,
    ...(params.expectedSessionAddress ? { expectedSessionAddress: params.expectedSessionAddress } : {}),
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    ...(params.serverFeaturesSnapshot ? { serverFeaturesSnapshot: params.serverFeaturesSnapshot } : {}),
  });
  if (!sessionTarget.ok) {
    return {
      ok: false,
      code: sessionTarget.code,
      ...(sessionTarget.candidates ? { candidates: sessionTarget.candidates } : {}),
    };
  }

  /** A directly shared model reaches the Session's computer only together with its sealed value. */
  const prepareDirectCommit = async (requested: TeamCredentialProviderModelSelectionV1,
    teamCredentialBindings: SessionTeamCredentialBindingIntentListV1, ownMachineId?: string | null) => {
    const machineId = params.externalAction?.context.externalActionExecutionAuthorization?.binding.machineId
      ?? sessionTarget.rawSession.computerMachineBinding?.machineId
      ?? ownMachineId;
    return requested.deliveryMode === 'direct' && typeof machineId === 'string' && machineId
      && sessionTarget.rawSession.runtimePlacement?.kind !== 'home'
      ? await prepareDirectTeamModelChange({
          credentials: params.credentials, serverId: mutationServerId,
          homeIdentityId: params.context?.serverIdentityId ?? readServerIdentityIdFromFeaturesSnapshot(params.serverFeaturesSnapshot),
          session: sessionTarget, machineId, selection: requested, teamCredentialBindings,
          context: params.context ?? params.externalAction?.context,
          resolveAuthorizationHeaders: params.resolveAuthorizationHeaders,
        })
      : undefined;
  };
  const readOwnerMetadata = () => tryDecryptSessionOwnerMetadataView({
    credentials: params.credentials, rawSession: sessionTarget.rawSession,
    accountEncryptionMode: sessionTarget.accountEncryptionCurrentness.mode,
  });

  if (params.unarm) {
    if (sessionTarget.rawSession.active !== true) return { ok: false, code: 'unsupported' };
    const { unsavedIntent, ...result } = SessionModelTransitionResultV1Schema.parse(await callSessionRpc({
      token: params.credentials.token, ...sessionTarget,
      method: `${sessionTarget.sessionId}:${SESSION_RPC_METHODS.SESSION_MODEL_TRANSITION}`,
      request: { v: 1, unarm: true },
      ...(params.externalAction ? { externalAction: params.externalAction } : {}),
    }));
    if (unsavedIntent) {
      if (!ownsSession(sessionTarget)) return result.ok ? modelNotSaved(sessionTarget) : { ...result, sessionId: sessionTarget.sessionId };
      const { ref, updatedAt } = unsavedIntent;
      const selection = 'source' in ref ? { v: 2 as const, updatedAt, ref } : null;
      const shared = readTeamCredentialProviderModelSelection({ modelSelection: selection });
      try {
        const commitDirectTeamModel = selection && shared ? await prepareDirectCommit(shared,
          [sessionModelSelectionV2TeamBindingIntent(selection)], readOwnerMetadata()?.machineId) : undefined;
        await saveModelIntentAsRequester({ ...params, sessionTarget, commitDirectTeamModel }, ref, updatedAt);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'session_team_credential_binding_rejected') throw error;
        // The computer is back on this model already, but the Home keeps the cancelled one until it is chosen again.
        const requestedSelection = projectSessionModelTransitionRequestedSelectionV1(ref);
        return { ok: false, status: 'publication_failed_rolled_back', sessionId: sessionTarget.sessionId,
          activeSelection: result.activeSelection ?? requestedSelection, requestedSelection, reason: projectPluginFailureText(error) };
      }
    }
    return { ...result, sessionId: sessionTarget.sessionId };
  }

  const metadata = readOwnerMetadata();
  const teamCredentialModel = params.teamCredentialModel ?? (
    params.modelSelection || params.modelId === undefined || Object.prototype.hasOwnProperty.call(params, 'providerConnectionId') ? null
      : resolveAmbientTeamCredentialModelForModelIntent(metadata, params.modelId)
  );
  if (teamCredentialModel) {
    if (params.captureBefore || params.expected) return { ok: false, code: 'unsupported' };
    // Team refs are not encodable in the finite ProviderBoundModelRef grant vocabulary.
    if (params.callerInputConstraints && !isModelRefGrantedV1(params.callerInputConstraints, 'automatic')) {
      return { ok: false, code: 'model_not_granted', sessionId: sessionTarget.sessionId };
    }
    const requested = TeamCredentialProviderModelSelectionV1Schema.parse(teamCredentialModel);
    if (!metadata) return { ok: false, code: 'unsupported' };
    const backendTarget = resolveBackendTargetFromSessionMetadata(metadata);
    if (!backendTarget || buildBackendTargetKeyV2(backendTarget) !== requested.agentTargetKey) {
      throw new SessionModelSelectionResolutionError('model_selection_agent_target_unknown');
    }
    const observedActive = sessionTarget.rawSession.active === true;
    const selection = SessionModelSelectionV2Schema.parse({
      v: 2,
      updatedAt: 0,
      ref: {
        source: 'team_resource',
        resourceId: requested.resourceId,
        teamId: requested.teamId,
        expectedResourceRevision: requested.expectedResourceRevision,
        deliveryMode: requested.deliveryMode,
        agentTargetKey: requested.agentTargetKey,
        modelId: requested.modelId,
        ...(requested.nativeDelivery ? { nativeDelivery: requested.nativeDelivery } : {}),
      },
    });
    const candidate = createModelIntentV2MetadataCasCandidate({ selection });
    const teamCredentialBindings: SessionTeamCredentialBindingIntentListV1 = [
      requested.deliveryMode !== 'vendor-native' ? sessionModelSelectionV2TeamBindingIntent(selection) : {
        v: 1,
        slot: { kind: 'provider_model' },
        resourceId: requested.resourceId,
        expectedResourceRevision: requested.expectedResourceRevision,
        deliveryMode: requested.deliveryMode,
        teamId: requested.teamId,
        ...(requested.nativeDelivery ? { nativeDelivery: requested.nativeDelivery } : {}),
      },
    ];
    const commitDirectTeamModel = await prepareDirectCommit(requested, teamCredentialBindings, metadata.machineId);
    try {
      const result = await updateSessionMetadataWithRetry({
        token: params.credentials.token,
        ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
        credentials: params.credentials,
        sessionId: sessionTarget.sessionId,
        rawSession: sessionTarget.rawSession,
        accountEncryptionCurrentness: sessionTarget.accountEncryptionCurrentness,
        updater: candidate.update,
        sessionExpectation: observedActive ? undefined : { kind: 'inactive_model_intent' },
        teamCredentialBindings,
        commitDirectTeamModel,
        teamVisibilityGrantConsent: params.teamVisibilityGrantConsent,
      });
      const state = candidate.readState();
      if (!state.accepted || state.updatedAt === null) {
        return {
          ok: false,
          status: 'team_resource_active_transition_unsupported',
          sessionId: sessionTarget.sessionId,
          reason: 'session_activated_before_team_resource_commit',
        };
      }
      const retainedTeamModel = resolveAmbientTeamCredentialModelForModelIntent(metadata, requested.modelId);
      const appliesOnNextPrompt = (requested.deliveryMode === 'direct' && params.applyTiming !== 'immediate'
        && (commitDirectTeamModel !== undefined || (retainedTeamModel?.agentTargetKey === requested.agentTargetKey
          && resolveRetainedTeamProviderBindingRevisionV1(retainedTeamModel, requested) !== null)))
        || (params.teamCredentialModel === undefined && requested.deliveryMode === 'brokered'
          && params.applyTiming === 'next_prompt');
      if (observedActive && !appliesOnNextPrompt) {
        return {
          ok: false,
          status: 'restart_required',
          sessionId: sessionTarget.sessionId,
          reason: 'team_resource_binding_changed',
          requestedTeamSelection: requested,
        };
      }
      return {
        ok: true,
        status: 'intent_updated',
        sessionId: sessionTarget.sessionId,
        selection: SessionModelSelectionV2Schema.parse({
          v: 2,
          updatedAt: state.updatedAt,
          ref: {
            source: 'team_resource', resourceId: requested.resourceId, teamId: requested.teamId,
            expectedResourceRevision: requested.expectedResourceRevision,
            deliveryMode: requested.deliveryMode,
            agentTargetKey: requested.agentTargetKey, modelId: requested.modelId,
            ...(requested.nativeDelivery ? { nativeDelivery: requested.nativeDelivery } : {}),
          },
        }),
        updatedAt: state.updatedAt,
        metadata: result.metadata,
        version: result.version,
      };
    } catch (error) {
      if (!isInactiveModelIntentSessionActiveError(error)) throw error;
      return {
        ok: false,
        status: 'team_resource_active_transition_unsupported',
        sessionId: sessionTarget.sessionId,
        reason: 'session_activated_before_team_resource_commit',
      };
    }
  }

  const modelId = params.modelId;
  if (modelId === undefined && !params.modelSelection) {
    throw new SessionModelSelectionResolutionError('model_selection_agent_target_unknown');
  }
  const hasExplicitProviderConnectionId = Object.prototype.hasOwnProperty.call(
    params,
    'providerConnectionId',
  );
  const explicitProviderConnectionId = params.providerConnectionId == null
    ? null
    : ProviderConnectionIdSchema.parse(params.providerConnectionId);
  const request = resolveRequestedSelection({
    sessionTarget,
    metadata,
    modelId,
    modelSelection: params.modelSelection,
    hasExplicitProviderConnectionId,
    explicitProviderConnectionId,
  });
  if (!request) {
    return { ok: false, code: 'unsupported' };
  }
  if ('source' in request.selection && (params.captureBefore || params.expected)) return { ok: false, code: 'unsupported' };
  if (params.callerInputConstraints && !isModelRefGrantedV1(params.callerInputConstraints, request.selection)) {
    return { ok: false, code: 'model_not_granted', sessionId: sessionTarget.sessionId };
  }
  const requestedSelection = projectSessionModelTransitionRequestedSelectionV1(request.selection);

  return await runModelIntentAtAuthoritativeDisposition({
    observedActive: sessionTarget.rawSession.active === true,
    invokeObservedActiveOwner: async () =>
      await invokeActiveModelTransition({
        credentials: params.credentials,
        sessionTarget,
        selection: request.selection,
        connectedAccountBinding: params.connectedAccountBinding,
        currentSelection: request.currentSelection,
        metadata,
        applyTiming: params.applyTiming,
        captureBefore: params.captureBefore,
        expected: params.expected,
        callerInputConstraints: params.callerInputConstraints,
        externalAction: params.externalAction,
        resolveAuthorizationHeaders: params.resolveAuthorizationHeaders,
      }),
    updateInactiveIntent: async () => {
      // Only its owner's accounts are saved in a Session.
      if (params.connectedAccountBinding && !ownsSession(sessionTarget)) return modelNotSaved(sessionTarget);
      if (params.expected?.owner === 'active') return { ok: false as const, status: 'superseded' as const,
        sessionId: sessionTarget.sessionId, activeSelection: request.currentSelection,
        requestedSelection, reason: 'model_mutation_owner_changed' };
      if (leavesConversationWithProvider(resolveAgentIdFromSessionMetadata(metadata), {
        ranOnProvider: readSessionProviderBindingMetadataStateV1(metadata).kind !== 'absent',
        hasMessages: (sessionTarget.rawSession.seq ?? 0) > 0,
        toOwnSignIn: !('source' in request.selection) && request.selection.providerConnectionId === null,
      })) {
        return { ok: false as const, ...AGENT_CONVERSATION_STAYS_WITH_PROVIDER_REFUSAL, sessionId: sessionTarget.sessionId,
          activeSelection: request.currentSelection, requestedSelection };
      }
      const qualifiedSelection = 'source' in request.selection
        ? { v: 2 as const, ref: request.selection, updatedAt: 0 } : null;
      const candidate: ReturnType<typeof createModelIntentMetadataCasCandidate> = qualifiedSelection ? createModelIntentV2MetadataCasCandidate({
        selection: qualifiedSelection, connectedAccountBinding: params.connectedAccountBinding })
        : createModelIntentMetadataCasCandidate({
        selection: requestedSelection,
        captureBefore: params.captureBefore,
        ...(mutationAccountId ? { ownerScope: { serverId: mutationServerId, accountId: mutationAccountId, sessionId: sessionTarget.sessionId } } : {}),
        ...(params.expected ? { expected: params.expected } : {}),
      });
      const result = await updateSessionMetadataWithRetry({
        token: params.credentials.token,
        ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
        credentials: params.credentials,
        sessionId: sessionTarget.sessionId,
        rawSession: sessionTarget.rawSession,
        accountEncryptionCurrentness: sessionTarget.accountEncryptionCurrentness,
        updater: candidate.update,
        sessionExpectation: { kind: 'inactive_model_intent' },
      });
      const candidateState = candidate.readState();
      if (!candidateState.accepted || candidateState.updatedAt === null) {
        return {
          ok: false as const,
          status: candidateState.refusal === 'unsupported' ? 'unsupported' as const : 'superseded' as const,
          sessionId: sessionTarget.sessionId,
          activeSelection: request.currentSelection,
          requestedSelection,
          reason: 'accepted_intent_was_superseded',
        };
      }
      const updated = {
        ok: true as const,
        status: 'intent_updated' as const,
        sessionId: sessionTarget.sessionId,
        updatedAt: candidateState.updatedAt,
        metadata: result.metadata,
        version: result.version,
      };
      if (qualifiedSelection) {
        return { ...updated, selection: { ...qualifiedSelection, updatedAt: updated.updatedAt } };
      }
      return {
        ...updated,
        selection: requestedSelection,
        ...(candidateState.reversal ? { reversal: candidateState.reversal } : {}),
      };
    },
    resolveAndInvokeActiveOwnerAfterConflict: async () => {
      const refreshedTarget = await resolveSessionTransportContext({
        reason: 'session-control',
        credentials: params.credentials,
        idOrPrefix: sessionTarget.sessionId,
        ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
        ...(params.serverFeaturesSnapshot ? { serverFeaturesSnapshot: params.serverFeaturesSnapshot } : {}),
      });
      if (!refreshedTarget.ok || refreshedTarget.rawSession.active !== true) {
        return {
          ok: false as const,
          status: 'owner_unavailable' as const,
          sessionId: sessionTarget.sessionId,
          activeSelection: null,
          requestedSelection,
          reason: 'session_model_transition_owner_unproven',
          failureCause: MODEL_TRANSITION_OWNER_UNAVAILABLE_CAUSE,
        };
      }
      const refreshedMetadata = tryDecryptSessionOwnerMetadataView({
        credentials: params.credentials, rawSession: refreshedTarget.rawSession,
        accountEncryptionMode: refreshedTarget.accountEncryptionCurrentness.mode,
      });
      const refreshedRequest = resolveRequestedSelection({
        sessionTarget: refreshedTarget,
        metadata: refreshedMetadata,
        modelId,
        modelSelection: params.modelSelection,
        hasExplicitProviderConnectionId,
        explicitProviderConnectionId,
      });
      if (!refreshedRequest) {
        return {
          ok: false as const,
          status: 'owner_unavailable' as const,
          sessionId: sessionTarget.sessionId,
          activeSelection: null,
          requestedSelection,
          reason: 'session_model_transition_owner_metadata_unavailable',
          failureCause: MODEL_TRANSITION_OWNER_UNAVAILABLE_CAUSE,
        };
      }
      return await invokeActiveModelTransition({
        credentials: params.credentials,
        sessionTarget: refreshedTarget,
        selection: refreshedRequest.selection,
        connectedAccountBinding: params.connectedAccountBinding,
        currentSelection: refreshedRequest.currentSelection,
        metadata: refreshedMetadata,
        applyTiming: params.applyTiming,
        captureBefore: params.captureBefore,
        expected: params.expected,
        callerInputConstraints: params.callerInputConstraints,
        externalAction: params.externalAction,
        resolveAuthorizationHeaders: params.resolveAuthorizationHeaders,
      });
    },
  });
}
