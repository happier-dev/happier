import type { SessionQuestionDelegationFactsV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { SessionAwarenessProjectionV1, SessionStatusResult } from '@happier-dev/protocol';
import type { AutomationRunCause } from '@happier-dev/protocol/automations/run-cause';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { findSessionStatusPendingRequestIndex, listPendingRequests, projectSessionStatusPendingRequestsV1, readSharedMetadataActionConfirmationState, type PendingRequestFacts } from '@happier-dev/session-core/pending';
import { resolvePendingRequestAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';
import { fetchSessionStatusById } from '@/session/transport/http/sessionStatusHttp';
import { PrimaryTurnStatusV1Schema, projectSessionSummaryV1 } from '@happier-dev/protocol/sessions/control/contract';
import { projectCliSessionAwarenessFromPresentationV1 } from '@/cli/output/session/sessionAwareness';
import type { StoredCredentials } from '@/persistence';
import { summarizeSessionRowWithMetadata, type SessionSummary } from '@/cli/output/session/sessionSummary';
import { decryptSessionPayload, readSessionMetadataViews } from '@/session/transport/encryption/sessionEncryptionContext';
import { ConnectedServiceBindingsV2IngressSchema, projectConnectedServiceBindingsForChild } from '@happier-dev/protocol/connect/connected-service-bindings';
import {
  readLatestAgentStateSummaryViaSocket,
  summarizeAgentState,
  type AgentStateSummary,
} from '@/session/transport/socket/sessionSocketAgentState';

import { resolveSessionTransportContext } from './resolveSessionTransportContext';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readSessionReadiness, type SessionReadinessInventoryReader, type SessionReadinessCredentialReader,
  type SessionReadinessTeamProviderResourcesReader } from './readSessionReadiness';
import type { SessionStatusPendingRequestLookup } from '@happier-dev/protocol/sessions/control/contract';
import type { SessionReadinessV1 } from '@happier-dev/protocol/sessions/control/sessionReadinessV1';
import type { QualifiedConnectedAccountPurposeV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeIdentity';
import type { QualifiedConnectedAccountPurposeTeamResourceSelectionV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { SessionEffectiveAccessV1Schema, readSessionAccessProjectionRoleV1, sessionAccessProjectionRoleFromLevelV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { projectSessionObservedControlsV1, readSessionOwnAutomaticFixRoundsV1, readSessionOwnLeveledSettingV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { ensureSessionDisplayProjectionAfterOwnerRead } from '@/session/metadata/updateSessionMetadataWithRetry';
import type { SessionAcceptedWorkspaceV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { resolveAgentExecutionTargetFromSessionMetadata, resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SessionModelSelectionResolutionError } from '@happier-dev/protocol/providers/model-selection';
import { resolveSessionModelSelectionFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { evaluateAgentSessionCompactionAvailability, readPublishedAgentSessionRollbackModes } from '@happier-dev/agents/session/controls/sessionCapabilities';

export type GetSessionStatusResult =
  | Readonly<{ ok: true; session: SessionSummary; agentState: AgentStateSummary | null; awareness: SessionAwarenessProjectionV1; readiness?: SessionReadinessV1;
      observedControls?: SessionStatusResult['observedControls'];
      connectedServices?: SessionStatusResult['connectedServices'];
      acceptedWorkspace?: SessionAcceptedWorkspaceV2;
      acceptedProject?: SessionStatusResult['acceptedProject'];
      projectContextSource?: SessionStatusResult['projectContextSource'];
      agentTarget?: SessionStatusResult['agentTarget'];
      modelSelection?: SessionStatusResult['modelSelection'];
      compaction: NonNullable<SessionStatusResult['compaction']>;
      rollbackModes?: SessionStatusResult['rollbackModes'];
      triggeringPendingRequest?: NonNullable<SessionStatusResult['pendingRequests']>[number];
      selectedPendingQuestionCreatedAt?: number;
      triggeringQuestion?: SessionQuestionDelegationFactsV1;
      requestPresentationEmpty?: true;
      pendingRequests: SessionStatusResult['pendingRequests'] }>
  | Readonly<{ ok: false; code: 'session_not_found' | 'session_id_ambiguous' | 'session_lookup_timeout' | 'unsupported' | 'encryption_material_unavailable'; candidates?: string[] }>;

function readSessionAgentState(params: Readonly<{
  sessionTarget: Extract<Awaited<ReturnType<typeof resolveSessionTransportContext>>, { ok: true }>;
}>): unknown | null {
  const agentStateCiphertext =
    typeof params.sessionTarget.rawSession.agentState === 'string'
      ? String(params.sessionTarget.rawSession.agentState).trim()
      : '';
  if (!agentStateCiphertext) {
    return null;
  }

  try {
    const decrypted =
      params.sessionTarget.mode === 'plain'
        ? JSON.parse(agentStateCiphertext)
        : decryptSessionPayload({
            ctx: params.sessionTarget.ctx,
            ciphertextBase64: agentStateCiphertext,
          });
    return decrypted;
  } catch {
    return null;
  }
}

function resolveLiveStatusWaitMs(): number {
  const liveWaitRaw = String(sessionProcessEnvironment().HAPPIER_SESSION_STATUS_LIVE_WAIT_MS ?? '').trim();
  const liveWaitParsed = liveWaitRaw ? Number.parseInt(liveWaitRaw, 10) : NaN;
  return Number.isFinite(liveWaitParsed) && liveWaitParsed > 0 ? Math.min(30_000, liveWaitParsed) : 3_000;
}

/** A stored choice for another Agent, or one that can't be read, is no choice; status still answers. */
function readChosenModel(metadata: unknown, agentTargetKey: string) {
  try {
    return resolveSessionModelSelectionFromMetadata(metadata, agentTargetKey);
  } catch (error) {
    if (error instanceof SessionModelSelectionResolutionError) return null;
    throw error;
  }
}

/** An already admitted exact Status without content custody. No credentials or private readers are available here. */
export async function getKeylessSessionStatus(params: Pick<
  Extract<Parameters<typeof fetchSessionStatusById>[0], { keyless: true }>,
  'sessionId' | 'serverUrl' | 'signal' | 'resolveAuthorizationHeaders'
>) {
  const row = await fetchSessionStatusById({ ...params, keyless: true });
  if (!row) return { ok: false as const, code: 'session_not_found' as const };
  const latestTurnStatus = PrimaryTurnStatusV1Schema.safeParse(row.latestTurnStatus);
  return {
    ok: true as const,
    session: projectSessionSummaryV1({
      row: { ...row, latestTurnStatus: latestTurnStatus.success ? latestTurnStatus.data : null },
      metadata: null,
      encryption: null,
    }),
    agentState: null,
    pendingRequests: null,
  } satisfies SessionStatusResult & { ok: true };
}

export async function getSessionStatus(params: Readonly<{
  credentials: StoredCredentials;
  idOrPrefix: string;
  /** Host-admitted routing tuple; fresh status reads cannot select a different Session. */
  expectedSessionAddress?: Parameters<typeof resolveSessionTransportContext>[0]['expectedSessionAddress'];
  workflowAutomationCause?: AutomationRunCause;
  pendingRequest?: SessionStatusPendingRequestLookup;
  includePendingRequestPresentation?: boolean;
  live: boolean;
  readiness?: boolean;
  includeAcceptedWorkspace?: boolean;
  captureReviewSessionStartSettings?: ActionExecutorContext['captureReviewSessionStartSettings'];
  captureSessionAutomaticFixRounds?: ActionExecutorContext['captureSessionAutomaticFixRounds'];
  /** The signed start already supplied this exact Session’s Project context. */
  acceptedWorkspaceFromSessionStart?: true;
  readAcceptedWorkspaceContext?: (metadata: unknown, sessionId: string) => Promise<Readonly<{
    acceptedWorkspace?: SessionAcceptedWorkspaceV2; acceptedProject?: SessionStatusResult['acceptedProject']; projectContextSource: NonNullable<SessionStatusResult['projectContextSource']>;
  }>>;
  operation?: 'conversation' | 'credential';
  credentialPurpose?: QualifiedConnectedAccountPurposeV1;
  credentialTeamSelection?: QualifiedConnectedAccountPurposeTeamResourceSelectionV1;
  readReadinessInventory?: SessionReadinessInventoryReader;
  readReadinessCredential?: SessionReadinessCredentialReader;
  readReadinessTeamProviderResources?: SessionReadinessTeamProviderResourcesReader;
  serverHttpBaseUrl?: string;
  signal?: AbortSignal;
  authorization?: ExternalActionExecutionAuthorizationV1;
  resolveAuthorizationHeaders?: Parameters<typeof resolveSessionTransportContext>[0]['resolveAuthorizationHeaders'];
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
  /** The key of this Session that the caller proved, for a read without the Account's keys. */
  exactSessionMaterial?: Parameters<typeof resolveSessionTransportContext>[0]['exactSessionMaterial'];
}>): Promise<GetSessionStatusResult> {
  const sessionTarget = await resolveSessionTransportContext({
    reason: 'session-query',
    usage: 'owner-read',
    credentials: params.credentials,
    idOrPrefix: params.idOrPrefix,
    ...(params.expectedSessionAddress ? { expectedSessionAddress: params.expectedSessionAddress } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    ...(params.serverFeaturesSnapshot ? { serverFeaturesSnapshot: params.serverFeaturesSnapshot } : {}),
    ...(params.exactSessionMaterial ? { exactSessionMaterial: params.exactSessionMaterial } : {}),
  });
  if (!sessionTarget.ok) {
    return {
      ok: false,
      code: sessionTarget.code,
      ...(sessionTarget.candidates ? { candidates: sessionTarget.candidates } : {}),
    };
  }

  // Signed/custom/runtime readers cannot borrow the host Account's write
  // authority. Direct owner status reads reuse their captured full tuple.
  if (!params.authorization && !params.resolveAuthorizationHeaders) {
    await ensureSessionDisplayProjectionAfterOwnerRead({
      credentials: params.credentials, sessionId: sessionTarget.sessionId,
      accountEncryptionCurrentness: sessionTarget.accountEncryptionCurrentness,
      rawSession: sessionTarget.rawSession,
      ...(params.signal ? { signal: params.signal } : {}),
    });
  }

  const snapshotAgentState = readSessionAgentState({ sessionTarget });
  // Explicit: the socket callback below supplies a still-unvalidated `unknown` value, and the
  // awareness normalizer is the owner that parses it. Inferring this from the snapshot branch
  // would narrow `value` to the decoded snapshot's shape and reject the live evidence.
  let agentStateEvidence: Readonly<{ value: unknown; observedAtMs: number }> | undefined =
    snapshotAgentState === null ? undefined : {
      value: snapshotAgentState,
      observedAtMs: sessionTarget.rawSession.pendingRequestObservedAt ?? sessionTarget.rawSession.updatedAt,
    };
  let agentStateSummary = snapshotAgentState === null ? null : summarizeAgentState(snapshotAgentState);

  // External Actions retain their admitted HTTP projection. The ordinary live
  // socket uses the host token and cannot stand in for requester authority.
  if (params.live && !params.authorization) {
    try {
      const liveSummary = await readLatestAgentStateSummaryViaSocket({
        token: params.credentials.token,
        sessionId: sessionTarget.sessionId,
        ctx: sessionTarget.ctx,
        sessionEncryptionMode: sessionTarget.mode,
        timeoutMs: resolveLiveStatusWaitMs(),
        onAgentStateObserved: (value, observedAtMs) => {
          agentStateEvidence = { value, observedAtMs };
        },
      });
      if (liveSummary) {
        agentStateSummary = liveSummary;
      }
    } catch {
      // Best-effort only; fall back to snapshot state.
    }
  }

  const openedAgentState = AgentStateSchema.safeParse(agentStateEvidence?.value);
  const { presentation, ownerMetadata } = sessionTarget.presentation
    ? { presentation: sessionTarget.presentation, ownerMetadata: sessionTarget.historyView?.ownerMetadata ?? null }
    // A scoped caller brings the exact Session key instead of opening it with Account custody.
    : readSessionMetadataViews({
        credentials: params.credentials,
        accountEncryptionMode: sessionTarget.accountEncryptionCurrentness.mode,
        recipientEnvelopeReadiness: sessionTarget.accountEncryptionCurrentness.recipientEnvelopeReadiness,
        rawSession: sessionTarget.rawSession,
        ...(params.exactSessionMaterial && sessionTarget.ctx ? { ctx: sessionTarget.ctx } : {}),
      });
  const effectiveAccess = SessionEffectiveAccessV1Schema.safeParse(sessionTarget.rawSession.effectiveAccess);
  const accessRole = effectiveAccess.success
    ? sessionAccessProjectionRoleFromLevelV1(effectiveAccess.data.level)
    : readSessionAccessProjectionRoleV1(sessionTarget.rawSession);
  const permissionRelationship = effectiveAccess.success
    ? accessRole === 'owner' ? 'owner' as const : 'sharedApprover' as const
    : null;
  const pendingFacts: PendingRequestFacts = {
    sessionId: sessionTarget.sessionId,
    active: sessionTarget.rawSession.active,
    archivedAt: sessionTarget.rawSession.archivedAt,
    latestTurnId: sessionTarget.rawSession.latestTurnId,
    latestTurnStatus: sessionTarget.rawSession.latestTurnStatus,
    agentState: openedAgentState.success ? openedAgentState.data : null,
    permissionRelationship,
    actionConfirmations: readSharedMetadataActionConfirmationState(presentation.metadata, sessionTarget.rawSession.metadataLayoutVersion),
    presentationCompletedRequests: null,
    projected: null,
  };
  let openRequests = openedAgentState.success ? listPendingRequests(pendingFacts) : null;
  const olderPendingQuestionTurnIds = [...new Set(openRequests?.flatMap(request =>
    request.turnId && request.turnId !== pendingFacts.latestTurnId
      && resolvePendingRequestAttentionReasonV1(request) === 'user_action_required'
      ? [request.turnId]
      : []) ?? [])];
  if (olderPendingQuestionTurnIds.length > 0) {
    const sessionTurns = await fetchSessionTurnsProjection({
      token: params.credentials.token,
      sessionId: sessionTarget.sessionId,
      turnIds: olderPendingQuestionTurnIds,
      ...(params.signal ? { signal: params.signal } : {}),
      ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    });
    openRequests = listPendingRequests({ ...pendingFacts, sessionTurns });
  }
  const pendingRequests = openRequests === null ? null : projectSessionStatusPendingRequestsV1(openRequests, params.includePendingRequestPresentation);
  const cause = params.workflowAutomationCause;
  const workflowRequest = cause?.kind === 'trigger' && cause.triggerKind === 'sessionLifecycle'
    && cause.evidence.event === 'userActionRequired' && cause.evidence.sourceSessionId === sessionTarget.sessionId
    ? { requestId: cause.evidence.requestId, turnId: cause.evidence.sourceTurnId,
        requestCreatedAt: cause.occurredAt, requestKind: cause.evidence.requestKind }
    : undefined;
  // Approval can look up a question independently of the Workflow's trigger.
  const questionLookup = params.pendingRequest?.readQuestionCreatedAt ? params.pendingRequest : undefined;
  const selector = questionLookup ?? workflowRequest ?? params.pendingRequest;
  const requestIndex = selector && openRequests
    ? findSessionStatusPendingRequestIndex(openRequests, selector, questionLookup ? 'user_action' : workflowRequest?.requestKind) : -1;
  const triggeringPendingRequest = pendingRequests?.[requestIndex];
  const selectedPendingQuestionCreatedAt = questionLookup ? openRequests?.[requestIndex]?.createdAt ?? null : null;
  const triggeringQuestion = workflowRequest && !questionLookup ? openRequests?.[requestIndex] : undefined;

  const connectedServices = ConnectedServiceBindingsV2IngressSchema.safeParse(ownerMetadata?.connectedServices);
  const observedControls = accessRole === 'owner' ? projectSessionObservedControlsV1(ownerMetadata) : undefined;
  const agentTarget = resolveAgentExecutionTargetFromSessionMetadata(ownerMetadata);
  const modelSelection = accessRole === 'owner' && agentTarget ? readChosenModel(ownerMetadata, buildBackendTargetKeyV2(agentTarget)) : null;
  // A readable shared Session does not admit the viewing Account's private checkout census.
  const explicitAccess = sessionTarget.rawSession.effectiveAccess !== undefined || sessionTarget.rawSession.share !== undefined;
  params.signal?.throwIfAborted();
  const awareness = projectCliSessionAwarenessFromPresentationV1({
    row: sessionTarget.rawSession,
    nowMs: Date.now(),
    ...(agentStateEvidence ? { agentState: agentStateEvidence } : {}),
  }, presentation);
  const hasSessionStartWorkspace = params.acceptedWorkspaceFromSessionStart === true
    && params.exactSessionMaterial?.sessionId === sessionTarget.sessionId;
  const workspaceContextPromise = params.includeAcceptedWorkspace === true && (ownerMetadata || hasSessionStartWorkspace) && explicitAccess
    && accessRole === 'owner'
    && params.readAcceptedWorkspaceContext
    ? params.readAcceptedWorkspaceContext(ownerMetadata, sessionTarget.sessionId)
    : Promise.resolve(undefined);
  const readinessPromise = params.readiness === true
    ? readSessionReadiness({
        credentials: params.credentials, session: sessionTarget.rawSession, metadata: ownerMetadata, awareness,
        ...(params.operation ? { operation: params.operation } : {}), ...(params.credentialPurpose ? { credentialPurpose: params.credentialPurpose } : {}),
        ...(params.credentialTeamSelection ? { credentialTeamSelection: params.credentialTeamSelection } : {}),
        ...(params.readReadinessInventory ? { readInventory: params.readReadinessInventory } : {}),
        ...(params.readReadinessCredential ? { readCredential: params.readReadinessCredential } : {}),
        ...(params.readReadinessTeamProviderResources ? { readTeamProviderResources: params.readReadinessTeamProviderResources } : {}),
        ...(params.serverHttpBaseUrl ? { serverHttpBaseUrl: params.serverHttpBaseUrl } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
        ...(params.authorization ? { authorization: params.authorization } : {}),
      })
    : Promise.resolve(undefined);
  const [workspaceContext, readiness] = await Promise.all([workspaceContextPromise, readinessPromise]);
  params.signal?.throwIfAborted();
  const rollbackModes = readPublishedAgentSessionRollbackModes(ownerMetadata);
  if (explicitAccess && accessRole === 'owner') {
    params.captureReviewSessionStartSettings?.(readSessionOwnLeveledSettingV1(ownerMetadata, 'automaticFixRounds'));
    if (ownerMetadata !== null) params.captureSessionAutomaticFixRounds?.(readSessionOwnAutomaticFixRoundsV1(ownerMetadata));
  } else if (explicitAccess && accessRole) {
    // Somebody else's Session: the ordinary rounds, without the owner's private choice.
    params.captureSessionAutomaticFixRounds?.(readSessionOwnAutomaticFixRoundsV1(null));
  }

  return {
    ok: true,
    ...(observedControls ? { observedControls } : {}),
    compaction: evaluateAgentSessionCompactionAvailability({
      agentId: resolveAgentIdFromSessionMetadata(ownerMetadata) ?? '', metadata: ownerMetadata,
    }),
    ...(rollbackModes ? { rollbackModes } : {}),
    ...(agentTarget ? { agentTarget } : {}),
    ...(modelSelection ? { modelSelection } : {}),
    ...(workspaceContext ?? (params.includeAcceptedWorkspace === true ? { projectContextSource: { kind: 'unavailable' as const } } : {})),
    ...(connectedServices.success ? { connectedServices: projectConnectedServiceBindingsForChild(connectedServices.data) } : {}),
    session: summarizeSessionRowWithMetadata({
      credentials: params.credentials,
      row: sessionTarget.rawSession,
      metadata: presentation.metadata,
    }),
    agentState: agentStateSummary,
    pendingRequests,
    ...(params.includePendingRequestPresentation && openRequests === null && sessionTarget.rawSession.agentState === null
      ? { requestPresentationEmpty: true as const } : {}),
    ...(triggeringPendingRequest ? { triggeringPendingRequest } : {}),
    ...(selectedPendingQuestionCreatedAt !== null ? { selectedPendingQuestionCreatedAt } : {}),
    ...(triggeringQuestion?.questionV1 ? { triggeringQuestion: {
      ...(triggeringQuestion.questionKind ? { questionKind: triggeringQuestion.questionKind } : {}),
      lasting: triggeringQuestion.questionV1.lasting,
    } } : {}),
    awareness,
    ...(readiness !== undefined ? { readiness } : {}),
  };
}
