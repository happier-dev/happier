import { projectSessionRuntimeIssueForRecipientV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { compareSessionFollowFrontierProgressV1, isSessionFollowFrontierEqualV1, isSessionFollowTurnEqualV1, isSessionFollowConsumptionWithinCurrentV1, type SessionFollowFrontierV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import { deriveSessionFollowWakeEventLocalIdV1, normalizeSessionFollowWakeObservationsV1,
    type SessionFollowAcknowledgeRequestV1, type SessionFollowObserveInactiveResponseV1,
    type SessionFollowObservePendingRequestV1, type SessionFollowObservePendingResponseV1,
    type SessionFollowPendingObservationV1, type SessionFollowSessionPendingObservationV1,
    type SessionFollowObserveSourceRoutesRequestV1, type SessionFollowObserveSourceRoutesResponseV1,
    type SessionFollowObserveAccountSourceRoutesResponseV1,
    SessionFollowRunOccurrenceRoutesResponseV1Schema, type SessionFollowRunOccurrenceRoutesRequestV1,
    type SessionFollowRunOccurrenceRoutesResponseV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { FollowPolicyV1Schema, isFollowPolicyEqualV1, serializeFollowPolicyV1, resolveFollowDeliveryV1, FOLLOW_EVENT_KINDS_V1, type FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import type { SessionPendingEnqueueByMachineRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { isDeepStrictEqual } from 'node:util';
import { AutonomousExchangeStateV1Schema, createAutonomousExchangeStateV1,
    readAutonomousExchangeAdmissionV1 } from '@happier-dev/protocol/sessions/messages/autonomousExchangeV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { isPlainMachineDataKeyMarker } from '@happier-dev/protocol/machines/machineStoredContent';
import { type FollowSourceRelationV1, type ListSessionFollowSourcesQuery, type SessionFollowSourceV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourcesApi';
import type { FollowSourceRefV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { type SessionFollowSourceProjectionRequestV1, type SessionFollowSourceProjectionResponseV1, SessionFollowSourceProjectionResponseV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceProjectionV1';
import { MachineSessionFollowSourceGrantV1Schema, machineSecretGrantSubjectKey,
    type MachineSessionFollowSourceGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { isGuestSessionSourceRelationV1, type SessionFollowGuestSourceKeyRecipientResponseV1,
    type SessionFollowSourceKeyPrepareResponseV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceKeyPreparationV1';
import { verifyGuestSessionInstallationRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { SessionMessageRoleSchema } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { deriveSessionFollowOriginalOccurrenceKeyV1, deriveSessionFollowInputLocalIdV1, isRunFollowOriginalV1, resolveExecutionRunFollowOccurrenceV1, resolveSessionFollowTurnEventV1, type SessionFollowInputV1, type RunFollowOriginalV1, type RunFollowOccurrenceV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import type { ExecutionRunOutputRefV1 } from '@happier-dev/protocol/reviews/reviewNarration';
import type { VerifiedEphemeralSessionRunnerPrincipal } from "@happier-dev/protocol/ephemeralRunner/principal";

import {
    resolveEffectiveSessionAccess,
    resolveSessionAccessForSessionsInTx,
} from "@/app/session/access/sessionAccess";
import { backgroundDeliveryAuthentication, type SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import {
    assertSessionFollowSourceReadInTx,
    assertSessionFollowSourceReadsInTx,
    evaluateCurrentSessionContextPairInTx,
    mayInjectSessionContextInTx,
    mayInjectSessionContextForSourcesInTx,
    resolveSessionFollowRuntimePrincipalAuthenticationInTx,
    type SessionFollowRuntimePrincipalV1,
} from "@/app/session/access/sessionContextInjection";
import { AccountStatus, getDbProviderFromEnv } from "@/storage/prisma";
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { storageSql } from '@/storage/storageSql';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { decodeStoredSessionMessage, decodeStoredSessionMessages } from '@/storage/sessionMessageContent';
import { isApiTokenGrantRestrictedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { acquireSessionAccountCursorLocksInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { captureReadSnapshot } from "@/storage/captureReadSnapshot";
import {
    readCurrentSourceSessionFollowFrontier,
    readStoredSessionFollowFrontier,
    SESSION_FOLLOW_SOURCE_FRONTIER_SELECT,
    type SessionFollowSourceFrontierRow,
    writeSessionFollowFrontierColumns,
} from "@/app/session/relations/sessionEdgeFrontier";
import { isExternalShareableSessionTurnVisible, projectSessionTranscriptPublicationPreview,
    SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT } from '@/app/session/sessionTranscriptPublicationPolicy';
import { isSessionMetadataPrivacyUpgradeRequiredError, projectSessionMetadataForRecipient,
    readSessionMetadataOwnerAccountMode, requiresSessionMetadataOwnerAccountMode } from '@/app/session/metadata/sessionMetadataRecipientProjection';
import {
    hasCanonicalFollowProviderInputAcceptanceInTx,
    hasCanonicalFollowWakeEventAcceptanceInTx,
} from "./providerInputAcceptance";
import { projectSessionMessageAccountActors } from "@/app/session/messages/projectSessionMessageAccountActors";
import { verifyCurrentMaterializedRunnerPrincipalInTx } from "@/app/ephemeralRunner/materializedRunnerPrincipalCurrentness";
import { resolveCurrentSessionRecipientAccountIdsBySessionInTx } from "@/app/session/access/sessionRecipients";
import { readSessionPendingReviewRunCountsInTx } from '@/app/session/awareness/sessionManagerProjection';
import { parseStoredSessionRuntimeIssue, parseStoredSessionTurnTranscriptAnchors } from '@/app/session/turns/parseSessionTurnState';
import { createDeliveryMuteReaderInTx, isDeliveryMutedInTx } from './sessionDeliveryMuteService';
import { markWorkflowFollowReceiversChangedInTx } from './changes';
import { sessionFollowSourceParentFilters, sourceForSessionFollowEdgeV1, sourceKeyForSessionFollowSourceV1 } from './sessionFollowSourceIdentity';
import { readUnsafeSessionFollowAccessEdgesInTx, type SessionFollowAccessEdge } from './sessionFollowAccessEdges';
import { discussionContextStorageAdapter } from '@/app/discussions/access';
import { mayInjectResourceContextInTx } from '@/app/session/access/sessionContextInjection';
import { resolveReadableWorkflowRunAccountsInTx } from '@/app/workflows/workflowRunAccess';
import { isPublicSessionShareActive } from '@/app/share/publicSessionSharePublication';
import { canReadFollowSourceInTx, canReadFollowSourcesInTx, readExecutionRunFollowMachineAdmissionInTx } from './followSourceAdmission';
import { readActiveMachineAdmissionInTx, readMachineIdsMadeForOneRunInTx, resolveEffectiveMachineAccessForMachinesInTx, resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { projectMachineInstallationRecipient } from '@/app/machines/installationProof';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { isExecutionRunFollowFrontierWitnessCurrentInTx, type ExecutionRunFollowFrontierWitness } from './executionRunFollowSource';
import { pageFollowListV1, readFollowListCursorV1, parseFollowListRequestV1, type FollowListRequestV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowListV1';
import { openSessionFollowListCursor, sealSessionFollowListCursor } from './sessionFollowListCursor';
import { readCurrentCommittedSessionInputMachineTargetForSessionInTx, readCurrentCommittedSessionInputMachineTargetInTx,
    readStoredSessionInputAdmissionReceipt, readStoredSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import type { RestrictedMachineSessionPlacement } from '@/app/api/utils/apiTokenRouteAdmission';
import { isSessionFollowInputDeliveryAllowed, readAdmittedSessionFollowInputInTx, readSessionFollowOriginalOccurrenceFrontiersInTx, resolveSessionFollowInputSelectedDelivery, sessionFollowInputFrontiers, settleSessionFollowInputReasonsInTx, type SessionFollowInputRelation } from './sessionFollowRuleProgress';
import { readAutonomousExchangeRootReceiptForAccount, readAutonomousExchangeSourceRoot, readInputlessTurnExchangeRootInTx, readReceiverAutonomousExchangeRootInTx,
    readOwnWorkAskedByColleagueInTx, AUTONOMOUS_EXCHANGE_SOURCE_INPUT_SELECT, type AutonomousExchangeRoot } from '@/app/session/messages/readAutonomousExchangeSourceRoot';
import { observeDiscussionFollowSourcesInTx } from './discussionFollowSource';
import { observeAccountDiscussionFollowOccurrenceInTx, type DiscussionFollowOccurrenceUnavailableCode } from './discussionFollowSource';
import { SessionFollowRunOccurrenceRoutesRequestV1Schema, type SessionFollowSourceOccurrenceRoutesRequestV1,
    type SessionFollowSourceOccurrenceRoutesResponseV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { retireCancelledTurnFollowPendingInputsInTx, withdrawUnroutedSessionFollowPendingInputsInTx } from '@/app/session/pending/pendingMessageService';
import { readExactCurrentPublisherAuthorityInTx } from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';
import { readStalledSessionFollowRulesInTx, acknowledgeStalledSessionFollowRulesInTx } from './sessionFollowStalledRule';
import { isSessionFollowStalledOccurrenceCurrentV1, type SessionFollowStalledOccurrenceV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceOccurrenceV1';
import type { SessionFollowSelectedDeliveryV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { SESSION_FOLLOW_ZERO_FRONTIER_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import { readSessionFollowRouteDestinationsInTx } from './sessionFollowRouteAdmission';
import { readSessionFinishedTurnInTx, SESSION_FINISHED_TURN_SELECT } from '@/app/session/awareness/sessionManagerProjection';
import { projectSessionFollowDefaultRelationshipsV1, type SessionFollowCurrentAccountFactsV1, type SessionFollowTerminalAckFactsV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { resolveSessionFollowFactsInTx } from '@/app/session/personal/followFacts';
import { readOtherPersonalFollowerCensusInTx, readSessionPersonalFollowerCensusInTx, readAccountRunFollowDeliveryInTx } from './accountFollowService';
import type { SessionFollowActionOutputV1 } from '@happier-dev/protocol/sessions/follow/actions';
import { resolveWorkflowRunFollowEventV1 } from '@happier-dev/protocol/workflows/composeWorkflowRunWorkerUpdateV1';
import { workflowInvocationAttentionWhere } from '@/app/workflows/workflowRunAttention';
import { workflowRunFailureUnseen } from '@/app/workflows/workflowRunAttention';
import type { Fastify } from '@/app/api/types';
import { loadOtherFollowSourceProjectionStateInTx, projectOtherFollowSourceInTx, readAdmittedExecutionRunFollowProjectionInTx, hasPendingRunFollowOccurrenceInTx,
    readExecutionRunFollowProjectionFrontiers, type SessionFollowProjectionEdge } from './sessionFollowSourceProjection';
import { readStoredPolicy } from './storedSessionFollowPolicy';
export { attachDiscussionFollowSourceInTx, detachDiscussionFollowSourceInTx,
    admitDiscussionFollowAddressingInTx, acknowledgeDiscussionFollowInputInTx } from './discussionFollowSource';
import {
    invalidateSessionRelationProjectionsInTx as invalidateSessionFollowDestinationsInTx,
} from "@/app/session/relations/sessionRelationChanges";

/**
 * The canonical `SessionFollowEdge` owner.
 *
 * Every HTTP route, generated Action, and internal Session-socket operation
 * delegates here, so authorization, seeding, dormancy and the acknowledgment
 * compare-and-set have exactly one implementation. This module stores no
 * content, no delivery Account, and no runtime state.
 */

const SESSION_SELECT = {
    ...SESSION_FOLLOW_SOURCE_FRONTIER_SELECT,
    id: true,
    archivedAt: true,
    publisherGeneration: true,
    lastActiveAt: true,
} as const;

const EDGE_SELECT = {
    sourceKey: true,
    sourceSessionId: true,
    sourceDiscussionId: true,
    sourceExecutionRunSessionId: true,
    sourceExecutionRunMachineId: true,
    sourceExecutionRunId: true,
    sourceWorkflowRunId: true,
    destinationSessionId: true,
    relation: true,
    attachedAt: true,
    deliveredTranscriptSeq: true,
    deliveredReadyEventSeq: true,
    deliveredAgentStateVersion: true,
    deliveredTurnId: true,
    deliveredTurnStatus: true,
    deliveredWorkflowRunRevision: true,
    deliveredExecutionRunTerminalEventId: true,
    policyJson: true,
    setByAnotherPerson: true,
} as const;

type OtherFollowSource = Extract<FollowSourceRefV1, { kind: 'discussion' | 'execution_run' | 'workflow_run' }>;

async function canReadOtherFollowSourceInTx(tx: Tx, input: Readonly<{
    accountId: string; source: OtherFollowSource; authentication: SessionAccessAuthentication;
}>): Promise<boolean> {
    return canReadFollowSourceInTx(tx, input);
}

async function mayInjectOtherFollowSourceInTx(tx: Tx, input: Readonly<{
    accountId: string; source: OtherFollowSource; destinationSessionId: string; authentication: SessionAccessAuthentication;
}>): Promise<boolean> {
    if (input.source.kind === 'discussion') {
        const participant = await tx.discussionParticipant.findUnique({ where: { discussionId_sessionId: {
            discussionId: input.source.discussionId, sessionId: input.destinationSessionId,
        } }, select: { removedAt: true } });
        if (!participant || participant.removedAt !== null) return false;
        return (await mayInjectResourceContextInTx(tx, { configuringAccountId: input.accountId,
            authentication: input.authentication,
            source: { kind: 'resource', resourceId: input.source.discussionId, adapter: discussionContextStorageAdapter },
            destination: { kind: 'session', sessionId: input.destinationSessionId },
        })).ok;
    }
    if (input.source.kind === 'execution_run' && 'sessionId' in input.source) {
        return (await mayInjectResourceContextInTx(tx, { configuringAccountId: input.accountId,
            authentication: input.authentication,
            source: { kind: 'session', sessionId: input.source.sessionId },
            destination: { kind: 'session', sessionId: input.destinationSessionId },
        })).ok;
    }
    const destination = await tx.session.findUnique({ where: { id: input.destinationSessionId },
        select: { id: true, accountId: true, publicShare: { select: { expiresAt: true } } } });
    if (!destination || isPublicSessionShareActive(destination.publicShare)) return false;
    const audience = await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, { sessionIds: [destination.id] });
    const accounts = new Set([destination.accountId, ...(audience.get(destination.id) ?? [])]);
    if (input.source.kind === 'execution_run') {
        const machineId = input.source.machineId;
        const access = await resolveEffectiveMachineAccessForMachinesInTx(tx, {
            machineIds: [machineId], accountIds: [...accounts], rpcMethod: SESSION_RPC_METHODS.EXECUTION_RUN_FOLLOW_FRONTIER,
        });
        return [...accounts].every(accountId => access.get(machineId)?.get(accountId) != null);
    }
    const workflowRunId = input.source.runId;
    const row = await tx.automationRun.findUnique({
        where: { id: workflowRunId },
        select: { id: true, accountId: true, sourceArtifactId: true, visibleTeamId: true, workflowCustodyState: true },
    });
    if (!row) return false;
    const readableByRunId = await resolveReadableWorkflowRunAccountsInTx(tx, [row], new Map([[row.id, accounts]]));
    const readable = readableByRunId.get(row.id);
    return readable !== undefined && readable.size === accounts.size;
}

type SessionFollowSourceRunnerInput = Readonly<{
    principal: SessionFollowRuntimePrincipalV1;
    destinationSessionId: string;
    request: SessionFollowSourceProjectionRequestV1;
    guestRuntime?: RestrictedMachineSessionPlacement;
}>;

async function admitSessionFollowSourceForRunnerInTx(
    tx: Tx,
    input: SessionFollowSourceRunnerInput,
) {
    if (input.principal.kind === 'ephemeral_session_runner' && input.principal.sessionId !== input.destinationSessionId) return null;
    if (input.request.sourceSessionId === input.destinationSessionId) return null;
    if (input.principal.kind === 'ephemeral_session_runner' && !await verifyCurrentMaterializedRunnerPrincipalInTx(tx, input.principal)) return null;
    const accountId = input.principal.kind === 'destination_runtime'
        ? input.principal.destinationRuntimeAccountId : input.principal.accountId;
    const { guestRuntime } = input;
    if (guestRuntime && (!isGuestSessionSourceRelationV1(input.request.relation) || guestRuntime.accountId !== accountId)) return null;
    const readMuted = createDeliveryMuteReaderInTx(tx, { accountId,
        receiver: { kind: 'session', sessionId: input.destinationSessionId } });
    const custody = input.request.localInputId ? await readAdmittedSessionFollowInputInTx(tx, {
        principal: input.principal, accountId, sourceSessionId: input.request.sourceSessionId,
        destinationSessionId: input.destinationSessionId, localInputId: input.request.localInputId, readMuted,
    }) : null;
    if (input.request.localInputId && !custody) return null;
    if (custody && !custody.nativeAccepted && custody.effectiveDelivery === null) return null;
    const rule = input.request.relation === 'rule' ? (await readStalledSessionFollowRulesInTx(tx, {
        accountId, destinationSessionId: input.destinationSessionId, sourceSessionId: input.request.sourceSessionId, readMuted,
    }))[0] ?? null : null;
    // Custody already binds a Manager reason to its recorded attachment.
    const guestOriginalEdges = guestRuntime && custody
        ? custody.relations.filter(relation => isGuestSessionSourceRelationV1(relation.relation)) : [];
    const edge = custody || input.request.relation === 'rule' ? null : readSessionEdge(await tx.sessionFollowEdge.findUnique({
        where: { destinationSessionId_sourceSessionId_relation: {
            destinationSessionId: input.destinationSessionId,
            sourceSessionId: input.request.sourceSessionId,
            relation: input.request.relation ?? 'follower',
        } },
        select: { ...EDGE_SELECT, guestSourceKey: guestRuntime !== undefined },
    }));
    if (!input.request.localInputId && !edge && !rule) return null;
    if (edge?.relation === 'manager' && edge.attachedAt.getTime() !== input.request.attachedAt) return null;
    const sourceRead = await assertSessionFollowSourceReadInTx(tx, {
        principal: input.principal,
        sourceSessionId: input.request.sourceSessionId,
        edge: { sourceSessionId: input.request.sourceSessionId, destinationSessionId: input.destinationSessionId },
    });
    if (!sourceRead.ok) return null;
    const destination = await loadSession(tx, input.destinationSessionId, { placement: guestRuntime !== undefined });
    if (!destination || destination.accountId !== accountId || destination.archivedAt !== null) return null;
    if (guestRuntime) {
        const target = readStoredSessionMachineBinding(destination);
        if (!target || target.machineId !== guestRuntime.machineId || target.homeId !== guestRuntime.homeId
            || target.installationId !== guestRuntime.installationId) return null;
    }
    const accountActive = await isActingAccountActive(tx, accountId);
    if (!accountActive) return null;
    const authentication = await resolveSessionFollowRuntimePrincipalAuthenticationInTx(tx, input.principal);
    const canSubmit = await canSubmitDestinationInput(tx, accountId, input.destinationSessionId, authentication);
    if (!canSubmit) return null;
    const muted = await readMuted({
        senderSessionId: input.request.sourceSessionId,
        source: { kind: 'session', sessionId: input.request.sourceSessionId },
    });
    if (muted !== false) return null;
    const source = decodeSessionStoredContent(await tx.session.findUnique({
        where: { id: input.request.sourceSessionId },
        select: withSessionContentSelect({
            ...SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT,
            id: true, encryptionMode: true, runtimeMachineTarget: true, metadata: true, metadataVersion: true,
            metadataLayoutVersion: true, ownerMetadata: true,
            archivedAt: true, active: true,
            thinking: true, thinkingAt: true, latestTurnStatus: true, latestTurnStatusObservedAt: true,
            latestTurnId: true, lastRuntimeIssue: true,
            agentStateVersion: true, agentState: true, pendingPermissionRequestCount: true, pendingUserActionRequestCount: true,
            pendingRequestObservedAt: true, pendingCount: true, pendingBlockedCount: true,
            runtimeActivityState: true, runtimeActivityActiveCount: true,
        }),
    }));
    if (!source || source.archivedAt !== null || (source.encryptionMode !== "plain" && source.encryptionMode !== "e2ee")) return null;
    // A warm guest cannot use cached key material through an edge which no longer has a carrier for this installation.
    let guestSourceKey: MachineSessionFollowSourceGrantV1 | undefined;
    if (guestRuntime) {
        const guestEdges = edge ? [edge] : guestOriginalEdges;
        if (!guestEdges.length || source.accountId !== accountId) return null;
        if (source.encryptionMode === 'e2ee') {
            let stored: MachineSessionFollowSourceGrantV1 | undefined;
            for (const guestEdge of guestEdges) {
                if (!isGuestSessionSourceRelationV1(guestEdge.relation)) continue;
                stored = readCurrentGuestSourceKey('guestSourceKey' in guestEdge ? guestEdge.guestSourceKey : undefined, {
                    destinationSessionId: input.destinationSessionId, sourceSessionId: source.id,
                    ...guestRuntime, relation: guestEdge.relation, attachedAt: guestEdge.attachedAt.getTime(),
                });
                if (stored) break;
            }
            if (!stored) return null;
            if (input.request.includeGuestSourceKey === true) guestSourceKey = stored;
        }
    }
    const publication = projectSessionTranscriptPublicationPreview(source, source);
    // The Runner reports the observation it is hydrating, but those sequence
    // numbers are never read authority. Bound the lower bound by the exact
    // transaction-loaded edge frontier so a stale or malicious caller cannot
    // replay already-delivered history, and reject an upper bound beyond the
    // source frontier this same transaction can currently observe. A cursor
    // above the frontier is a continuation inside the same pending range: a
    // wake scans past a full nonhuman page for protected human ingress (09D
    // §6.3), which delivery and ACK never skip.
    if (
        input.request.afterTranscriptSeq < (custody ? sessionFollowInputFrontiers(custody.delivery).expected.transcriptSeq
            : rule ? rule.observation.delivered.transcriptSeq : edge!.deliveredTranscriptSeq)
        || input.request.observedTranscriptSeq > publication.seq
        || custody && input.request.observedTranscriptSeq > sessionFollowInputFrontiers(custody.delivery).observed.transcriptSeq
        || rule && input.request.observedTranscriptSeq > rule.observation.observed.transcriptSeq
    ) return null;
    return { source, custody, accountId, publication, guestSourceKey };
}

export async function projectSessionFollowSourceForRunnerInTx(
    tx: Tx, input: SessionFollowSourceRunnerInput,
): Promise<SessionFollowSourceProjectionResponseV1 | null> {
    const admission = await admitSessionFollowSourceForRunnerInTx(tx, input);
    if (!admission) return null;
    const { source, custody, publication, accountId } = admission;
    const { hasLiveFacts } = publication;
    let metadataProjection: ReturnType<typeof projectSessionMetadataForRecipient>;
    try {
        const ownerAccountMode = requiresSessionMetadataOwnerAccountMode({ session: source })
            ? await readSessionMetadataOwnerAccountMode(tx, source.accountId)
            : undefined;
        metadataProjection = projectSessionMetadataForRecipient({
            session: source,
            recipient: source.accountId === accountId
                ? ownerAccountMode
                    ? { type: 'owner', accountId, accountMode: ownerAccountMode }
                    : { type: 'legacy_owner', accountId }
                : { type: 'shared', accountId, ownerAccountMode },
        });
    } catch (error) {
        if (isSessionMetadataPrivacyUpgradeRequiredError(error)) return null;
        throw error;
    }
    const pendingReviewRuns = hasLiveFacts ? await readSessionPendingReviewRunCountsInTx(tx, [source.id]) : null;
    const sourceTurn = custody && 'sourceTurn' in custody.delivery.original ? custody.delivery.original.sourceTurn : null;
    const turn = sourceTurn ? await tx.sessionTurn.findUnique({ where: { sessionId_turnId: {
        sessionId: source.id, turnId: sourceTurn.id,
    } }, select: { turnId: true, status: true, startedAt: true, updatedAt: true, terminalAt: true,
        transcriptAnchorsJson: true, lastRuntimeIssueJson: true } }) : null;
    if (sourceTurn && (!turn || turn.status !== sourceTurn.status || !isExternalShareableSessionTurnVisible({ row: turn, publication: source }))) return null;
    const finalAssistantMessageSeq = turn ? parseStoredSessionTurnTranscriptAnchors(turn.transcriptAnchorsJson)?.finalAssistantMessageSeq : null;
    const messageSelect = { seq: true, localId: true, content: true, contentBytes: true, messageRole: true, createdAt: true,
        inputAdmissionReceipt: true, authorAccountId: true } as const;
    const terminalMessage = sourceTurn && finalAssistantMessageSeq != null
        ? decodeStoredSessionMessage(await tx.sessionMessage.findFirst({ where: {
            sessionId: source.id, seq: finalAssistantMessageSeq,
        }, select: { ...messageSelect, id: true, sidechainId: true } })) : null;
    if (terminalMessage) {
        const content = SessionStoredMessageContentSchema.safeParse(terminalMessage.content);
        if (!content.success || (source.encryptionMode === 'plain') !== (content.data.t === 'plain')) return null;
    }
    const fetched = sourceTurn ? terminalMessage && terminalMessage.sidechainId === null && terminalMessage.messageRole === 'agent'
        ? [terminalMessage] : [] : decodeStoredSessionMessages(await tx.sessionMessage.findMany({
        where: {
            sessionId: source.id,
            seq: { gt: input.request.afterTranscriptSeq, lte: input.request.observedTranscriptSeq },
        },
        select: messageSelect,
        orderBy: { seq: 'asc' },
        take: input.request.limit + 1,
    }));
    const hasMore = !sourceTurn && fetched.length > input.request.limit;
    const page = fetched.slice(0, input.request.limit);
    const accountActors = await projectSessionMessageAccountActors(tx, page);
    return SessionFollowSourceProjectionResponseV1Schema.parse({
        v: 1,
        source: {
            id: source.id,
            encryptionMode: source.encryptionMode,
            metadata: metadataProjection.metadata,
            metadataLayoutVersion: metadataProjection.metadataLayoutVersion,
            archivedAt: null,
            createdAt: source.createdAt.getTime(), updatedAt: publication.updatedAt,
            active: hasLiveFacts && source.active, activeAt: publication.activeAt,
            thinking: hasLiveFacts && source.thinking, thinkingAt: hasLiveFacts ? source.thinkingAt?.getTime() ?? null : null,
            latestTurnStatus: hasLiveFacts ? source.latestTurnStatus : null,
            latestTurnId: hasLiveFacts ? source.latestTurnId : null,
            lastRuntimeIssue: hasLiveFacts ? projectSessionRuntimeIssueForRecipientV1(
                parseStoredSessionRuntimeIssue(turn ? turn.lastRuntimeIssueJson : source.lastRuntimeIssue), source.accountId === accountId,
            ) : null,
            latestTurnStatusObservedAt: !hasLiveFacts || source.latestTurnStatusObservedAt === null ? null : Number(source.latestTurnStatusObservedAt),
            latestReadyEventSeq: publication.latestReadyEventSeq ?? null,
            latestReadyEventAt: publication.latestReadyEventAt?.getTime() ?? null,
            meaningfulActivityAt: hasLiveFacts ? source.meaningfulActivityAt?.getTime() ?? null : publication.meaningfulActivityAt,
            agentStateVersion: hasLiveFacts ? metadataProjection.agentStateVersion : 0,
            agentState: hasLiveFacts ? metadataProjection.agentState : null,
            ...(hasLiveFacts ? {
                pendingReviewRuns: pendingReviewRuns?.get(source.id) ?? 0,
                pendingPermissionRequestCount: source.pendingPermissionRequestCount,
                pendingUserActionRequestCount: source.pendingUserActionRequestCount,
                pendingRequestObservedAt: source.pendingRequestObservedAt?.getTime() ?? null,
                pendingCount: source.pendingCount, pendingBlockedCount: source.pendingBlockedCount,
                runtimeActivityState: source.runtimeActivityState,
                runtimeActivityActiveCount: source.runtimeActivityActiveCount,
            } : {}),
        },
        messages: page.map((message, index) => ({
            ...(sourceTurn && terminalMessage ? { id: terminalMessage.id } : {}),
            seq: message.seq,
            localId: message.localId,
            content: message.content,
            ...(() => {
                const role = SessionMessageRoleSchema.safeParse(message.messageRole);
                return role.success ? { messageRole: role.data } : {};
            })(),
            createdAt: message.createdAt.getTime(),
            accountActor: accountActors[index] ?? null,
        })),
        hasMore,
        ...(turn?.terminalAt == null ? {} : { terminalTurnFinishedAt: Number(turn.terminalAt) }),
        ...(admission.guestSourceKey ? { guestSourceKey: admission.guestSourceKey } : {}),
    });
}

export async function projectSessionFollowSourceForRunner(input: SessionFollowSourceRunnerInput): Promise<SessionFollowSourceProjectionResponseV1 | null> {
    return await captureReadSnapshot<SessionFollowSourceProjectionResponseV1 | null>(
        tx => projectSessionFollowSourceForRunnerInTx(tx, input));
}

export type SessionFollowSourceFailure =
    | "invalid_parameters"
    | "session_not_found"
    | "account_inactive"
    | "session_archived"
    | "session_follow_same_session"
    | "session_follow_source_forbidden"
    | "session_follow_source_unavailable";

export type SessionFollowSourceResult<T> =
    | Readonly<{ ok: true; value: T }>
    | Readonly<{ ok: false; error: SessionFollowSourceFailure }>;

export type SessionFollowSourceKeyPreparationAdmission = Readonly<{
    destinationRuntimeAccountId: string;
    destinationSessionId: string;
    sourceSessionId: string;
    machineId: string;
}>;

type SessionRow = SessionFollowSourceFrontierRow & Readonly<{
    id: string;
    archivedAt: Date | null;
    publisherGeneration: bigint;
    lastActiveAt: Date;
}>;

type EdgeRow = Readonly<{
    sourceSessionId: string;
    destinationSessionId: string;
    deliveredTranscriptSeq: number;
    deliveredReadyEventSeq: number;
    deliveredAgentStateVersion: number;
    deliveredTurnId: string | null;
    deliveredTurnStatus: string | null;
    policy: FollowPolicyV1;
    policyJson: string;
    relation: 'follower' | 'manager';
    attachedAt: Date;
}>;

/** Session-only adapters never reinterpret a Discussion FK as a Session id. */
function readSessionEdge<T extends { sourceKey: string; sourceSessionId: string | null; sourceDiscussionId: string | null;
    sourceExecutionRunSessionId: string | null; sourceExecutionRunMachineId?: string | null; sourceExecutionRunId: string | null; sourceWorkflowRunId: string | null;
    relation: string; policyJson: string }>(edge: T | null):
    (T & { sourceSessionId: string; relation: 'follower' | 'manager'; policy: FollowPolicyV1 }) | null {
    if (!edge || edge.sourceSessionId === null || (edge.relation !== 'follower' && edge.relation !== 'manager')) return null;
    const source = sourceForSessionFollowEdgeV1(edge);
    if (source?.kind !== 'session' || source.sessionId !== edge.sourceSessionId) return null;
    const policy = readStoredPolicy(edge.policyJson);
    return policy ? { ...edge, sourceSessionId: edge.sourceSessionId, relation: edge.relation, policy } : null;
}

function projectSource(edge: EdgeRow, source: SessionRow | null, dormant: boolean): SessionFollowSourceV1 {
    return {
        sourceSessionId: edge.sourceSessionId,
        destinationSessionId: edge.destinationSessionId,
        policy: edge.policy,
        deliveryState: dormant ? "paused_archived" : "eligible",
        hasPendingUpdates: source !== null && compareSessionFollowFrontierProgressV1(
            readStoredSessionFollowFrontier(edge),
            readCurrentSourceSessionFollowFrontier(source),
        ) === "ahead",
    };
}

async function loadSession(tx: Tx, sessionId: string, extra?: Readonly<{
    placement?: boolean; mode?: boolean; start?: RestrictedMachineSessionPlacement['start'];
}>) {
    return await tx.session.findUnique({ where: { id: sessionId, AND: extra?.start },
        select: { ...withSessionContentSelect(SESSION_SELECT), runtimeMachineTarget: extra?.placement === true,
            encryptionMode: extra?.mode === true } }).then(decodeSessionStoredContent);
}

async function loadSessionsById(tx: Tx, sessionIds: readonly string[]): Promise<Map<string, SessionRow>> {
    const unique = [...new Set(sessionIds)];
    const byId = new Map<string, SessionRow>();
    if (unique.length === 0) return byId;
    for (const ids of portableQueryChunks({ values: unique, bindingsPerValue: 1 })) {
        const rows = await tx.session.findMany({
            where: { id: { in: [...ids] } },
            select: withSessionContentSelect(SESSION_SELECT),
        }).then(decodeSessionStoredContent);
        for (const row of rows) byId.set(row.id, row);
    }
    return byId;
}

async function resolveReadableSessionIdsInTx(
    tx: Tx,
    accountId: string,
    sessionIds: readonly string[],
    authentication: SessionAccessAuthentication,
): Promise<Set<string>> {
    const unique = [...new Set(sessionIds)];
    const readable = new Set<string>();
    if (unique.length === 0) return readable;
    if (authentication.sessionRuntimePrincipal) {
        for (const sessionId of unique) {
            if (await canReadSession(tx, accountId, sessionId, authentication)) readable.add(sessionId);
        }
        return readable;
    }
    const accesses = await resolveSessionAccessForSessionsInTx(tx, {
        sessionIds: unique,
        accountIds: [accountId],
        authentication,
    });
    for (const [sessionId, perAccount] of accesses) {
        if (perAccount.get(accountId)?.capabilities.readTranscript === true) readable.add(sessionId);
    }
    return readable;
}

async function isActingAccountActive(tx: Tx, accountId: string): Promise<boolean> {
    const account = await tx.account.findUnique({ where: { id: accountId }, select: { status: true } });
    return account?.status === AccountStatus.active;
}

async function canReadSession(tx: Tx, accountId: string, sessionId: string, authentication: SessionAccessAuthentication): Promise<boolean> {
    return (await resolveEffectiveSessionAccess(tx, { accountId, sessionId, authentication }))?.capabilities.readTranscript === true;
}

async function canSubmitDestinationInput(tx: Tx, accountId: string, sessionId: string, authentication: SessionAccessAuthentication): Promise<boolean> {
    return (await resolveEffectiveSessionAccess(tx, { accountId, sessionId, authentication }))?.capabilities.submitAgentInput === true;
}

/** Resolve the single content-free audience for every outgoing relation. */
export async function resolveSessionFollowSourceChangeRecipientsInTx(
    tx: Tx,
    input: Readonly<{ sourceSessionId: string }>,
): Promise<ReadonlyMap<string, readonly string[]>> {
    const edges = await tx.sessionFollowEdge.findMany({
        where: { sourceSessionId: input.sourceSessionId },
        orderBy: { destinationSessionId: "asc" },
        select: { destinationSessionId: true },
    });
    const destinationSessionIds = [...new Set(edges.map((edge) => edge.destinationSessionId))];
    return resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, {
        sessionIds: destinationSessionIds,
    });
}

type ObserveSourceRoutesInput<Request extends SessionFollowObserveSourceRoutesRequestV1 = SessionFollowObserveSourceRoutesRequestV1> = Readonly<{
    accountId: string;
    sourceSessionId: string;
    authentication: SessionAccessAuthentication;
    request: Request;
}>;
type AccountSourceRoutesRequest = Extract<SessionFollowObserveSourceRoutesRequestV1, { receiver: { kind: 'account' } }>;

/** Current source occurrence admission. Membership grants no input authority. */
export function observeSessionFollowSourceRoutes(
    input: ObserveSourceRoutesInput<Exclude<SessionFollowObserveSourceRoutesRequestV1, AccountSourceRoutesRequest>>,
): Promise<SessionFollowObserveSourceRoutesResponseV1>;
export function observeSessionFollowSourceRoutes(
    input: ObserveSourceRoutesInput<AccountSourceRoutesRequest>,
): Promise<SessionFollowObserveAccountSourceRoutesResponseV1>;
export function observeSessionFollowSourceRoutes(
    input: ObserveSourceRoutesInput,
): Promise<SessionFollowObserveSourceRoutesResponseV1 | SessionFollowObserveAccountSourceRoutesResponseV1>;
export async function observeSessionFollowSourceRoutes(
    input: ObserveSourceRoutesInput,
): Promise<SessionFollowObserveSourceRoutesResponseV1 | SessionFollowObserveAccountSourceRoutesResponseV1> {
    return inReadSnapshot<SessionFollowObserveSourceRoutesResponseV1 | SessionFollowObserveAccountSourceRoutesResponseV1>(async tx => {
        const denied = { ok: false, v: 1, error: 'forbidden' } as const;
        if (input.authentication.sessionRuntimePrincipal || !await isActingAccountActive(tx, input.accountId)) return denied;
        const source = await tx.session.findUnique({ where: { id: input.sourceSessionId },
            select: withSessionContentSelect({ ...SESSION_SELECT, encryptionMode: true, responsibleAccountId: true }) }).then(decodeSessionStoredContent);
        const request = input.request;
        if (!source || source.archivedAt !== null) return denied;
        if ('receiver' in request) {
            if (input.authentication.apiTokenGrant && isApiTokenGrantRestrictedV1(input.authentication.apiTokenGrant)
                || !await canReadSession(tx, input.accountId, source.id, input.authentication)) return denied;
            // One snapshot fences the source's access and metadata for every original.
            // Stop at the first invalid original so a caller can only consume this prefix.
            const originals: Array<{ originalCreatedAt: number }> = [];
            for (const occurrence of request.originals) {
                const original = await readSessionFollowOriginalOccurrenceFrontiersInTx(tx, {
                    source, publication: source, occurrence, delivered: SESSION_FOLLOW_ZERO_FRONTIER_V1,
                });
                if (!original) break;
                originals.push({ originalCreatedAt: original.originalCreatedAt });
            }
            if (originals.length === 0) return denied;
            if (request.production === 'recovery') return { ok: false, v: 1, error: 'recovery_unverified' } as const;
            if (source.accountId === input.accountId) return { ok: false, v: 1, error: 'other_evaluator' } as const;
            return { ok: true, v: 1, sourceSessionId: source.id, originals,
                receiverEvaluation: { ownerAccountId: source.accountId, production: 'source' } } as const;
        }
        const publisher = request.sourcePublisher;
        let recoveryDestinationId: string | undefined;
        if (publisher) {
            if (!await isSessionFollowSourcePublisherCurrentInTx(tx, { accountId: input.accountId, source, publisher })) return denied;
        } else {
            // Receiver recovery uses its current Account authority, not a fabricated foreign publisher proof.
            const destinationSessionId = request.destinationSessionId;
            if (!destinationSessionId) return denied;
            const destination = await loadSession(tx, destinationSessionId);
            if (!destination || destination.accountId !== input.accountId || destination.archivedAt !== null
                || !(await mayInjectSessionContextInTx(tx, { configuringAccountId: input.accountId,
                    sourceSessionId: source.id, destinationSessionId: destination.id,
                    authentication: input.authentication })).ok) return denied;
            recoveryDestinationId = destination.id;
        }
        const original = await readSessionFollowOriginalOccurrenceFrontiersInTx(tx, {
            source, publication: source, occurrence: request, delivered: SESSION_FOLLOW_ZERO_FRONTIER_V1,
        });
        if (!original) return denied;
        const edges = await readAdmittedSessionFollowSourceEdgesInTx(tx, { accountId: input.accountId,
            authentication: input.authentication, sourceSessionId: source.id,
            destinationSessionId: request.destinationSessionId, recoveryDestinationId });
        // A raw successful Turn must wait for Home's settled marker. An
        // admitted Manager can keep that report in Pending while it is away.
        if (request.sourceTurn?.status === 'completed' && edges.some(edge => edge.relation === 'manager')
            && !await isSettledManagedSessionTurnInTx(tx, source.id, request.sourceTurn.id)) return denied;
        const routes: SessionFollowSessionPendingObservationV1[] = [];
        for (const edge of edges) {
            // Routes are demand for the Pending owner's final decision. A muted
            // original must reach that owner to settle as suppressed, not replay
            // when the receiver later removes its mute.
            const delivered = readStoredSessionFollowFrontier(edge);
            const observed = { ...delivered, ...(request.sourceTurn ? { turn: request.sourceTurn } : request.sourceMessage
                ? { transcriptSeq: original.observed.transcriptSeq }
                : { agentStateVersion: original.observed.agentStateVersion }) };
            if (compareSessionFollowFrontierProgressV1(delivered, observed) !== 'ahead') continue;
            routes.push({ sourceSessionId: source.id, destinationSessionId: edge.destinationSessionId,
                relation: edge.relation, ...(edge.relation === 'manager' ? { attachedAt: edge.attachedAt.getTime() } : {}),
                policy: edge.policy, delivered, observed });
        }
        const currentAccountFacts = await readSessionFollowCurrentAccountFactsInTx(tx, { accountId: input.accountId,
            authentication: input.authentication, source });
        if (!currentAccountFacts) return denied;
        const pendingRequest = request.sourceRequests?.requests[0];
        const handler = pendingRequest?.currentHandler;
        let representedQuestionHandlerSessionId: string | undefined;
        if (request.sourceRequests?.requests.length === 1 && handler?.kind === 'session'
            && (!request.destinationSessionId || request.destinationSessionId === handler.sessionId)) {
            const original = { sourceSessionId: source.id, sourceRequests: request.sourceRequests };
            // Current source/route admission above stays exact. Existing input
            // custody, unlike its old carrier version, survives bookkeeping.
            const custody = await readAdmittedSessionFollowInputInTx(tx, {
                accountId: input.accountId, destinationSessionId: handler.sessionId, sourceSessionId: source.id,
                localInputId: deriveSessionFollowInputLocalIdV1({ destinationSessionId: handler.sessionId, original }),
                authority: { kind: 'account', authentication: input.authentication },
            });
            if (custody && deriveSessionFollowOriginalOccurrenceKeyV1(custody.delivery.original)
                === deriveSessionFollowOriginalOccurrenceKeyV1(original)) representedQuestionHandlerSessionId = handler.sessionId;
        }
        return { ok: true, v: 1, sourceSessionId: source.id, routes, originalCreatedAt: original.originalCreatedAt,
            ...(representedQuestionHandlerSessionId ? { representedQuestionHandlerSessionId } : {}),
            currentAccountFacts };
    });
}

/** A lead hears "finished" once the turn and every Run it started are over; each Run's end offers the turn again. */
async function isSettledManagedSessionTurnInTx(tx: Tx, sourceSessionId: string, turnId: string) {
    const session = await tx.session.findUnique({ where: { id: sourceSessionId }, select: SESSION_FINISHED_TURN_SELECT });
    return session?.latestTurnId === turnId && await readSessionFinishedTurnInTx(tx, session, Date.now()) === turnId
        && !(await readSessionPendingReviewRunCountsInTx(tx, [sourceSessionId])).get(sourceSessionId);
}

/**
 * The source-publisher route read's answer for a terminal original, computed for the Session's own
 * admitted publisher right after its write commits (`followFacts` on the transcript observation).
 * Same Account, publisher, access and destination checks as the route; null when any refuses, so
 * the caller falls back to the route read. Facts are about the writer's own Account only.
 */
export async function readSessionFollowTerminalAckFacts(input: Readonly<{
    accountId: string; sessionId: string; machineId: string;
    authentication: SessionAccessAuthentication; originalCreatedAt: number;
}>): Promise<SessionFollowTerminalAckFactsV1 | null> {
    return inReadSnapshot(async tx => {
        if (input.authentication.sessionRuntimePrincipal || !await isActingAccountActive(tx, input.accountId)) return null;
        const source = await tx.session.findUnique({ where: { id: input.sessionId },
            select: withSessionContentSelect({ ...SESSION_SELECT, responsibleAccountId: true }) }).then(decodeSessionStoredContent);
        // The write just fenced this publisher; its current registration generation is the one proven here.
        if (!source || source.archivedAt !== null || !await isSessionFollowSourcePublisherCurrentInTx(tx, {
            accountId: input.accountId, source,
            publisher: { machineId: input.machineId, publisherGeneration: source.publisherGeneration.toString() },
            // The publisher's own socket event: its registration already decided Machine access (R4).
            admittedWork: true,
        })) return null;
        const currentAccountFacts = await readSessionFollowCurrentAccountFactsInTx(tx, { accountId: input.accountId,
            authentication: input.authentication, source });
        if (!currentAccountFacts) return null;
        const edges = await readAdmittedSessionFollowSourceEdgesInTx(tx, { accountId: input.accountId,
            authentication: input.authentication, sourceSessionId: source.id });
        return { edges: edges.length > 0 ? 'present' : 'none', originalCreatedAt: input.originalCreatedAt, currentAccountFacts };
    });
}

/**
 * The source-publisher proof shared by the route read and the terminal-write ack. The HTTP route
 * names a client-supplied `machineId`, so it keeps the Machine-access check that binds it;
 * `admittedWork` is only for the publisher's own socket event, whose `machineId` is server-held.
 */
async function isSessionFollowSourcePublisherCurrentInTx(tx: Tx, input: Readonly<{
    accountId: string; source: Readonly<{ id: string; accountId: string; publisherGeneration: bigint }>;
    publisher: Readonly<{ machineId: string; publisherGeneration: string }>;
    admittedWork?: true;
}>): Promise<boolean> {
    const { source } = input;
    return source.accountId === input.accountId
        && source.publisherGeneration.toString() === input.publisher.publisherGeneration
        && await readExactCurrentPublisherAuthorityInTx(tx, {
            accountId: input.accountId, sessionId: source.id, machineId: input.publisher.machineId,
            // A committed original can wait behind source traversal while
            // this same publisher heartbeats. Validate its registration,
            // not the notification's superseded liveness timestamp.
            publisherGeneration: source.publisherGeneration,
        }, input.accountId, source.id, undefined, input.admittedWork ? { admittedWork: true } : undefined) !== null;
}

/** Ordinary follower/manager edges of one source whose destination the caller may route to. */
async function readAdmittedSessionFollowSourceEdgesInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication: SessionAccessAuthentication; sourceSessionId: string;
    destinationSessionId?: string; recoveryDestinationId?: string;
}>) {
    const rows = await tx.sessionFollowEdge.findMany({
        where: { sourceSessionId: input.sourceSessionId, relation: { in: ['follower', 'manager'] },
            ...(input.destinationSessionId ? { destinationSessionId: input.destinationSessionId } : {}) },
        select: EDGE_SELECT, orderBy: [{ destinationSessionId: 'asc' }, { relation: 'asc' }],
    });
    if (rows.length === 0) return [];
    // All edges in this snapshot share one source and caller. The existing
    // set-oriented owner retains every destination's custody and audience
    // checks without re-reading the same source once per relation.
    const destinations = input.recoveryDestinationId ? new Set([input.recoveryDestinationId]) : await readSessionFollowRouteDestinationsInTx(tx, {
        accountId: input.accountId, authentication: input.authentication, sourceSessionId: input.sourceSessionId,
        destinationSessionIds: rows.map(edge => edge.destinationSessionId),
    });
    return rows.flatMap(row => {
        const edge = readSessionEdge(row);
        return edge && destinations.has(edge.destinationSessionId) ? [edge] : [];
    });
}

/** The caller's own follow-relevant facts about one source; null without transcript access. Never another Account's. */
async function readSessionFollowCurrentAccountFactsInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication: SessionAccessAuthentication;
    source: Readonly<{ id: string; responsibleAccountId: string | null }>;
}>): Promise<SessionFollowCurrentAccountFactsV1 | null> {
    const access = await resolveEffectiveSessionAccess(tx, { accountId: input.accountId, sessionId: input.source.id,
        authentication: input.authentication });
    if (!access?.capabilities.readTranscript) return null;
    const follow = await resolveSessionFollowFactsInTx(tx, { accountId: input.accountId, sessionId: input.source.id });
    return { defaultRelationships: projectSessionFollowDefaultRelationshipsV1({
        responsibleForMe: input.source.responsibleAccountId === input.accountId, relationshipKinds: access.relationshipKinds,
    }), personalFollowSuppressed: follow.follows === false && follow.notificationLevel === 'none',
    hasPersistentFollow: follow.notificationLevel !== null };
}

/** Durable destination invalidation and socket hints share the commit boundary. */
export async function invalidateSessionFollowDestinationsForSourceChangeInTx(
    tx: Tx,
    input: Readonly<{
        sourceSessionId: string;
        recipientsBySession: ReadonlyMap<string, readonly string[]>;
        startedTurn?: Readonly<{ id: string; accountId: string }>;
    }>,
): Promise<void> {
    const { sourceSessionId, recipientsBySession, startedTurn } = input;
    await invalidateSessionFollowDestinationsInTx(tx, recipientsBySession.keys(), recipientsBySession);
    if (startedTurn && recipientsBySession.size > 0) {
        await retireCancelledTurnFollowPendingInputsInTx(tx, {
            sourceSessionId, destinationSessionIds: [...recipientsBySession.keys()],
            startedTurnId: startedTurn.id, changedByAccountId: startedTurn.accountId,
        });
    }
}

/** Run source changes invalidate configured receivers; their daemon reads the original owner. */
export async function invalidateRunFollowDestinationsInTx(tx: Tx, source: RunFollowOriginalV1['source']): Promise<void> {
    const edges = await tx.sessionFollowEdge.findMany({ where: { sourceKey: sourceKeyForSessionFollowSourceV1(source), relation: 'follower' },
        select: { destinationSessionId: true } });
    await invalidateSessionFollowDestinationsInTx(tx, edges.map(edge => edge.destinationSessionId));
}

/** Invalidates surviving destinations before the database cascades source-edge deletion. */
export async function invalidateSessionFollowDestinationsForSessionDeleteInTx(
    tx: Tx,
    input: Readonly<{ sessionId: string }>,
): Promise<void> {
    const edges = await tx.sessionFollowEdge.findMany({
        where: { OR: sessionFollowSourceParentFilters(input.sessionId) },
        select: { destinationSessionId: true },
    });
    await invalidateSessionFollowDestinationsInTx(
        tx,
        edges.map(({ destinationSessionId }) => destinationSessionId),
    );
}

/**
 * Lists the destination's authored sources, filtered to the sources this
 * Account may currently read. An unreadable source is omitted rather than
 * disclosed, and the projection is content-free: display titles live in
 * end-to-end encrypted Session metadata that the Home cannot read.
 */
export async function listSessionFollowSources(input: Readonly<{
    app?: Pick<Fastify, 'forwardRpcForUser'>;
    accountId: string;
    destinationSessionId: string;
    authentication: SessionAccessAuthentication;
    projection?: ListSessionFollowSourcesQuery['projection'];
}> & FollowListRequestV1): Promise<SessionFollowSourceResult<Readonly<{ sources: readonly FollowSourceRelationV1[]; continuation?: string }>>> {
    let selection: FollowListRequestV1, scope: string, after: string | undefined;
    try {
        selection = parseFollowListRequestV1({ cursor: input.cursor, limit: input.limit, source: input.source, sourceKinds: input.sourceKinds });
        scope = JSON.stringify([input.accountId, 'following', input.destinationSessionId, ...(selection.source ? [selection.source] : []),
            ...(selection.sourceKinds ? [{ sourceKinds: selection.sourceKinds }] : [])]);
        selection = { ...selection, cursor: openSessionFollowListCursor(scope, selection.cursor) };
        after = readFollowListCursorV1(scope, selection.cursor);
    } catch { return { ok: false, error: 'invalid_parameters' }; }
    const source = selection.source;
    if (source?.kind === 'rule') return { ok: false, error: 'invalid_parameters' };
    const sourceWhere = !source ? {} : source.kind === 'session'
        ? { OR: sessionFollowSourceParentFilters(source.sessionId) }
        : { sourceKey: sourceKeyForSessionFollowSourceV1(source) };
    const kindsWhere = selection.sourceKinds === undefined ? {} : { OR: selection.sourceKinds.map(kind => kind === 'session'
        ? { sourceSessionId: { not: null } } : { sourceKey: { startsWith: `${kind}:` } }) };
    const runEdges = new Map<string, SessionFollowProjectionEdge>();
    return await captureReadSnapshot<SessionFollowSourceResult<Readonly<{ sources: readonly FollowSourceRelationV1[]; continuation?: string }>>>({ capture: async (tx) => {
        if (!await isActingAccountActive(tx, input.accountId)) return { ok: false, error: "account_inactive" };
        const destination = await loadSession(tx, input.destinationSessionId);
        if (!destination || !await canReadSession(tx, input.accountId, input.destinationSessionId, input.authentication)) {
            return { ok: false, error: "session_not_found" };
        }
        const edges = await tx.sessionFollowEdge.findMany({
            where: { destinationSessionId: input.destinationSessionId, relation: 'follower',
                AND: [sourceWhere, kindsWhere, ...(after === undefined ? [] : [{ sourceKey: { gt: after } }])] },
            select: EDGE_SELECT,
            orderBy: { sourceKey: "asc" },
            ...(selection.limit === undefined ? {} : { take: selection.limit + 1 }),
        });
        const page = pageFollowListV1({ scope, rows: edges, key: row => row.sourceKey, cursor: selection.cursor, limit: selection.limit });
        const pageSessionEdges = page.rows.map(row => ({ row, edge: readSessionEdge(row) }));
        const candidateSourceSessionIds = pageSessionEdges.flatMap(({ edge }) => edge ? [edge.sourceSessionId] : []);
        const readableSourceIds = await resolveReadableSessionIdsInTx(tx, input.accountId, candidateSourceSessionIds, input.authentication);
        const sourceSessionsById = await loadSessionsById(tx, [...readableSourceIds]);
        const otherSourcesByKey = new Map<string, OtherFollowSource>();
        for (const { row, edge } of pageSessionEdges) {
            if (edge) continue;
            const source = sourceForSessionFollowEdgeV1(row);
            if (source && source.kind !== 'session') otherSourcesByKey.set(row.sourceKey, source);
        }
        const readableOtherSourceKeys = otherSourcesByKey.size > 0
            ? await canReadFollowSourcesInTx(tx, {
                accountId: input.accountId,
                sources: [...otherSourcesByKey.values()],
                authentication: input.authentication,
            })
            : new Set<string>();
        const admittedOtherSources: OtherFollowSource[] = [];
        for (const source of otherSourcesByKey.values()) {
            if (readableOtherSourceKeys.has(sourceKeyForSessionFollowSourceV1(source))) {
                admittedOtherSources.push(source);
            }
        }
        const preloadedOtherSources = admittedOtherSources.length > 0
            ? await loadOtherFollowSourceProjectionStateInTx(tx, admittedOtherSources)
            : undefined;
        const visible: FollowSourceRelationV1[] = [];
        for (const { row, edge } of pageSessionEdges) {
            if (edge) {
                if (!readableSourceIds.has(edge.sourceSessionId)) continue;
                const source = sourceSessionsById.get(edge.sourceSessionId) ?? null;
                const dormant = destination.archivedAt !== null || source === null || source.archivedAt !== null;
                visible.push(projectSource(edge, source, dormant));
            } else {
                const source = otherSourcesByKey.get(row.sourceKey);
                if (!source || !readableOtherSourceKeys.has(sourceKeyForSessionFollowSourceV1(source))) continue;
                const projected = await projectOtherFollowSourceInTx(tx, row, destination.archivedAt !== null, undefined, preloadedOtherSources);
                if (projected) {
                    visible.push(projected);
                    if (source.kind === 'execution_run') runEdges.set(row.sourceKey, row);
                }
            }
        }
        return { ok: true, value: { sources: visible, ...(page.continuation
            ? { continuation: sealSessionFollowListCursor(scope, page.continuation) } : {}) } };
    }, materialize: async captured => {
        if (!captured.ok || input.projection === 'recovery') return captured;
        const runFrontiers = await readExecutionRunFollowProjectionFrontiers({ ...input, sources: captured.value.sources });
        if (!runEdges.size) return captured;
        return inReadSnapshot(async tx => {
            const sources: FollowSourceRelationV1[] = [];
            for (const source of captured.value.sources) {
                if (!('source' in source) || source.source.kind !== 'execution_run') {
                    sources.push(source);
                    continue;
                }
                const edge = runEdges.get(sourceKeyForSessionFollowSourceV1(source.source));
                sources.push(edge ? { ...source, ...await readAdmittedExecutionRunFollowProjectionInTx(tx, edge, runFrontiers.get(edge.sourceKey)) } : source);
            }
            return { ...captured, value: { ...captured.value, sources } };
        });
    } });
}

/** Reverse inspection is source-authorized; private people remain an anonymous census. */
export async function listSessionFollowers(input: Readonly<{
    accountId: string; sourceSessionId: string; authentication: SessionAccessAuthentication;
    cursor?: string; limit?: number;
}>): Promise<SessionFollowSourceResult<SessionFollowActionOutputV1['follow.list']>> {
    const admitSource = async (tx: Tx) => {
        if (!await isActingAccountActive(tx, input.accountId)) return 'account_inactive' as const;
        return await canReadSession(tx, input.accountId, input.sourceSessionId, input.authentication) ? null : 'session_not_found' as const;
    };
    return captureReadSnapshot<SessionFollowSourceResult<SessionFollowActionOutputV1['follow.list']>>(async tx => {
        const error = await admitSource(tx);
        if (error) return { ok: false, error };
        const source = await loadSession(tx, input.sourceSessionId);
        if (!source) return { ok: false, error: 'session_not_found' };
        const rows = await tx.sessionFollowEdge.findMany({ where: { sourceSessionId: input.sourceSessionId,
            relation: { in: ['follower', 'manager'] } }, select: EDGE_SELECT,
            orderBy: [{ destinationSessionId: 'asc' }, { relation: 'asc' }] });
        const parsedEdges = rows.map(row => readSessionEdge(row)).filter((edge): edge is NonNullable<typeof edge> => edge !== null);
        const readableDestinationIds = await resolveReadableSessionIdsInTx(
            tx,
            input.accountId,
            parsedEdges.map(edge => edge.destinationSessionId),
            input.authentication,
        );
        const destinationsById = await loadSessionsById(tx, [...readableDestinationIds]);
        const sources: SessionFollowSourceV1[] = [];
        for (const edge of parsedEdges) {
            if (!readableDestinationIds.has(edge.destinationSessionId)) continue;
            const destination = destinationsById.get(edge.destinationSessionId);
            if (destination) sources.push({ ...projectSource(edge, source, source.archivedAt !== null || destination.archivedAt !== null), relation: edge.relation });
        }
        const census = await readSessionPersonalFollowerCensusInTx(tx, { accountId: input.accountId, sessionId: input.sourceSessionId });
        try {
            const page = pageFollowListV1({ scope: JSON.stringify([input.accountId, 'followers', input.sourceSessionId]),
                rows: sources, key: row => JSON.stringify([row.destinationSessionId, row.relation]),
                cursor: input.cursor, limit: input.limit });
            return { ok: true, value: { sources: page.rows, rules: [],
                coverage: page.continuation ? 'partial' : 'complete',
                ...(page.continuation ? { continuation: page.continuation } : {}),
                ...census } };
        } catch { return { ok: false, error: 'invalid_parameters' }; }
    });
}

/** Reverse inspection for one exact non-Session source, with anonymous personal census. */
export async function listOtherSessionFollowers(input: Readonly<{
    app?: Pick<Fastify, 'forwardRpcForUser'>;
    accountId: string; source: OtherFollowSource; authentication: SessionAccessAuthentication;
    cursor?: string; limit?: number;
}>): Promise<SessionFollowSourceResult<SessionFollowActionOutputV1['follow.list']>> {
    const admit = async (tx: Tx) => {
        if (!await isActingAccountActive(tx, input.accountId)) return 'account_inactive' as const;
        return await canReadOtherFollowSourceInTx(tx, input) ? null : 'session_not_found' as const;
    };
    const runEdges = new Map<string, SessionFollowProjectionEdge>();
    return captureReadSnapshot<SessionFollowSourceResult<SessionFollowActionOutputV1['follow.list']>>({ capture: async tx => {
        const error = await admit(tx);
        if (error) return { ok: false as const, error };
        const sourceKey = sourceKeyForSessionFollowSourceV1(input.source);
        const rows = await tx.sessionFollowEdge.findMany({ where: { sourceKey, relation: 'follower' },
            select: EDGE_SELECT, orderBy: { destinationSessionId: 'asc' } });
        const expectedSourceJson = JSON.stringify(input.source);
        for (const row of rows) {
            if (JSON.stringify(sourceForSessionFollowEdgeV1(row)) !== expectedSourceJson)
                throw new Error('Follow Run source digest collision');
        }
        const readableDestinationIds = await resolveReadableSessionIdsInTx(
            tx,
            input.accountId,
            rows.map(row => row.destinationSessionId),
            input.authentication,
        );
        const destinationsById = await loadSessionsById(tx, [...readableDestinationIds]);
        const preloadedOtherSources = destinationsById.size > 0
            ? await loadOtherFollowSourceProjectionStateInTx(tx, [input.source])
            : undefined;
        const sources: FollowSourceRelationV1[] = [];
        for (const row of rows) {
            if (!readableDestinationIds.has(row.destinationSessionId)) continue;
            const destination = destinationsById.get(row.destinationSessionId);
            if (!destination) continue;
            const projected = await projectOtherFollowSourceInTx(tx, row, destination.archivedAt !== null, undefined, preloadedOtherSources);
            if (projected) {
                sources.push(projected);
                if (input.source.kind === 'execution_run') runEdges.set(row.destinationSessionId, row);
            }
        }
        return { ok: true as const, value: { sources, rules: [], coverage: 'complete' as const,
            ...await readOtherPersonalFollowerCensusInTx(tx, { accountId: input.accountId, source: input.source }) } };
    }, materialize: async captured => {
        if (!captured.ok) return captured;
        const runFrontiers = await readExecutionRunFollowProjectionFrontiers({ ...input, sources: captured.value.sources });
        const sources = runEdges.size ? await inReadSnapshot(async tx => {
            const projected: FollowSourceRelationV1[] = [];
            for (const row of captured.value.sources) {
                if (!('source' in row) || row.source.kind !== 'execution_run') {
                    projected.push(row);
                    continue;
                }
                const edge = runEdges.get(row.destinationSessionId);
                projected.push(edge ? { ...row, ...await readAdmittedExecutionRunFollowProjectionInTx(tx, edge, runFrontiers.get(edge.sourceKey)) } : row);
            }
            return projected;
        }) : captured.value.sources;
        try {
            const page = pageFollowListV1({ scope: JSON.stringify([input.accountId, 'followers',
                    sourceKeyForSessionFollowSourceV1(input.source)]), rows: sources,
                key: row => JSON.stringify([row.destinationSessionId, row.relation ?? 'follower']),
                cursor: input.cursor, limit: input.limit });
            return { ok: true as const, value: { sources: page.rows, rules: [],
                coverage: page.continuation ? 'partial' as const : 'complete' as const,
                peopleCount: captured.value.peopleCount, follows: captured.value.follows,
                ...(page.continuation ? { continuation: page.continuation } : {}) } };
        } catch { return { ok: false as const, error: 'invalid_parameters' as const }; }
    } });
}

/**
 * Creates or confirms one source relation for a destination Session.
 *
 * Creation seeds every delivered component from the source's current frontier
 * inside the same transaction, so enabling Follow never emits historical
 * context. Key readiness and daemon reachability are deliberately not
 * preconditions: a valid authorized edge is persisted and waits.
 */
export async function setSessionFollowSource(input: Readonly<{
    accountId: string;
    destinationSessionId: string;
    sourceSessionId: string;
    policy: FollowPolicyV1;
    authentication: SessionAccessAuthentication;
}>): Promise<SessionFollowSourceResult<Readonly<{ changed: boolean; source: SessionFollowSourceV1 }>>> {
    const parsedPolicy = FollowPolicyV1Schema.safeParse(input.policy);
    if (!parsedPolicy.success) return { ok: false, error: 'invalid_parameters' };
    if (input.sourceSessionId === input.destinationSessionId) {
        return { ok: false, error: "session_follow_same_session" };
    }
    return await inTx(async (tx) => {
        await acquireSessionAccountCursorLocksInTx(tx, [input.sourceSessionId, input.destinationSessionId], [input.accountId]);
        if (!await isActingAccountActive(tx, input.accountId)) return { ok: false, error: "account_inactive" };

        const destination = await loadSession(tx, input.destinationSessionId);
        if (!destination || !await canReadSession(tx, input.accountId, input.destinationSessionId, input.authentication)) {
            return { ok: false, error: "session_not_found" };
        }
        const source = await loadSession(tx, input.sourceSessionId);
        if (!source || !await canReadSession(tx, input.accountId, input.sourceSessionId, input.authentication)) {
            return { ok: false, error: "session_not_found" };
        }
        if (!await canSubmitDestinationInput(tx, input.accountId, input.destinationSessionId, input.authentication)) {
            return { ok: false, error: "session_follow_source_forbidden" };
        }
        if (destination.archivedAt !== null || source.archivedAt !== null) {
            return { ok: false, error: "session_archived" };
        }

        const decision = await mayInjectSessionContextInTx(tx, {
            configuringAccountId: input.accountId,
            sourceSessionId: input.sourceSessionId,
            destinationSessionId: input.destinationSessionId,
            authentication: input.authentication,
        });
        if (!decision.ok) return { ok: false, error: "session_follow_source_forbidden" };

        const existing = readSessionEdge(await tx.sessionFollowEdge.findUnique({
            where: {
                destinationSessionId_sourceSessionId_relation: {
                    destinationSessionId: input.destinationSessionId,
                    sourceSessionId: input.sourceSessionId,
                    relation: 'follower',
                },
            },
            select: EDGE_SELECT,
        }));

        const policy = parsedPolicy.data;
        const policyJson = serializeFollowPolicyV1(policy);
        if (existing) {
            if (isFollowPolicyEqualV1(existing.policy, policy)) {
                return { ok: true, value: { changed: false, source: projectSource(existing, source, false) } };
            }
            const updated = readSessionEdge(await tx.sessionFollowEdge.update({
                where: { destinationSessionId_sourceSessionId_relation: {
                    destinationSessionId: input.destinationSessionId,
                    sourceSessionId: input.sourceSessionId,
                    relation: 'follower',
                } },
                data: { policyJson, setByAnotherPerson: input.accountId !== destination.accountId },
                select: EDGE_SELECT,
            }));
            if (!updated) throw new Error('Session Follow update lost its Session source identity');
            await invalidateSessionFollowDestinationsInTx(tx, [input.destinationSessionId]);
            return { ok: true, value: { changed: true, source: projectSource(updated, source, false) } };
        }

        // Keep the resource idempotent under two concurrent first writers. The
        // preceding read preserves the ordinary `changed: false` response for
        // retries, while the upsert closes the unique-key race without a
        // catch-after-failed-transaction path (which PostgreSQL cannot use).
        const created = readSessionEdge(await tx.sessionFollowEdge.upsert({
            where: {
                destinationSessionId_sourceSessionId_relation: {
                    destinationSessionId: input.destinationSessionId,
                    sourceSessionId: input.sourceSessionId,
                    relation: 'follower',
                },
            },
            create: {
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: input.sourceSessionId }),
                destinationSessionId: input.destinationSessionId,
                sourceSessionId: input.sourceSessionId,
                relation: 'follower',
                // The edge identity must distinguish a quick Unfollow and Follow, including on SQLite.
                attachedAt: new Date(),
                policyJson,
                setByAnotherPerson: input.accountId !== destination.accountId,
                ...writeSessionFollowFrontierColumns(readCurrentSourceSessionFollowFrontier(source)),
            },
            update: {},
            select: EDGE_SELECT,
        }));
        if (!created) throw new Error('Session Follow creation lost its Session source identity');
        await invalidateSessionFollowDestinationsInTx(tx, [input.destinationSessionId]);
        return { ok: true, value: { changed: true, source: projectSource(created, source, false) } };
    });
}

/**
 * Removes one source relation. Removal is idempotent, requires only the
 * existing destination mutation authorization, and never grants source read;
 * following again later creates a fresh edge seeded to the then-current
 * frontier, so no historical content is disclosed by re-enabling.
 */
export async function removeSessionFollowSource(input: Readonly<{
    accountId: string;
    destinationSessionId: string;
    sourceSessionId: string;
    authentication: SessionAccessAuthentication;
}>): Promise<SessionFollowSourceResult<Readonly<{ changed: boolean }>>> {
    if (input.sourceSessionId === input.destinationSessionId) {
        return { ok: false, error: "session_follow_same_session" };
    }
    return await inTx(async (tx) => {
        await acquireSessionAccountCursorLocksInTx(tx, [input.sourceSessionId, input.destinationSessionId], [input.accountId]);
        if (!await isActingAccountActive(tx, input.accountId)) return { ok: false, error: "account_inactive" };
        const destination = await loadSession(tx, input.destinationSessionId);
        if (!destination || !await canReadSession(tx, input.accountId, input.destinationSessionId, input.authentication)) {
            return { ok: false, error: "session_not_found" };
        }
        if (!await canSubmitDestinationInput(tx, input.accountId, input.destinationSessionId, input.authentication)) {
            return { ok: false, error: "session_follow_source_forbidden" };
        }
        const removed = await tx.sessionFollowEdge.deleteMany({
            where: {
                destinationSessionId: input.destinationSessionId,
                sourceSessionId: input.sourceSessionId,
                relation: 'follower',
            },
        });
        if (removed.count > 0) {
            await withdrawUnroutedSessionFollowPendingInputsInTx(tx, {
                destinationSessionId: input.destinationSessionId,
                destinationAccountId: destination.accountId,
                sourceSessionId: input.sourceSessionId,
                changedByAccountId: input.accountId,
            });
            await invalidateSessionFollowDestinationsInTx(tx, [input.destinationSessionId]);
        }
        return { ok: true, value: { changed: removed.count > 0 } };
    });
}

/**
 * Content-free server admission for the encrypted exact-Machine source-key
 * carrier. The DEK never enters this service: it validates only the current
 * caller, current context relation, pairwise audience policy, ephemeral destination
 * Machine, and exact AccessKey binding used to select the receiver room.
 */
type SessionFollowSourceKeyPreparerInput = Readonly<{
    accountId: string;
    sourceSessionId: string;
    destinationSessionId: string;
    authentication: SessionAccessAuthentication;
    localInputId?: string;
}>;

type GuestPreparationFacts = Readonly<{
    destination: Parameters<typeof readStoredSessionMachineBinding>[0];
    sourceMode: string;
    attachedAt: number;
    stored: unknown;
}>;

async function prepareSessionFollowSourceKeyPreparerInTx(
    tx: Tx,
    input: SessionFollowSourceKeyPreparerInput & Readonly<{ guest?: { operation: 'read' | 'write'; relation: 'follower' | 'manager' } }>,
): Promise<SessionFollowSourceResult<Readonly<{ destinationRuntimeAccountId: string; guestEdge?: GuestPreparationFacts }>>> {
    if (!await isActingAccountActive(tx, input.accountId)) return { ok: false, error: "account_inactive" };
    const source = await loadSession(tx, input.sourceSessionId, { mode: input.guest !== undefined });
    if (!source) return { ok: false, error: "session_not_found" };
    const destination = await loadSession(tx, input.destinationSessionId, { placement: input.guest !== undefined });
    if (!destination) return { ok: false, error: "session_not_found" };
    if (input.guest && (source.accountId !== input.accountId || destination.accountId !== input.accountId)) {
        return { ok: false, error: 'session_follow_source_forbidden' };
    }
    const edge = input.localInputId !== undefined ? null : readSessionEdge(await tx.sessionFollowEdge.findFirst({
        where: {
            destinationSessionId: input.destinationSessionId,
            sourceSessionId: input.sourceSessionId,
            relation: input.guest?.relation ?? { in: ['follower', 'manager'] },
        },
        select: { ...EDGE_SELECT, guestSourceKey: input.guest?.operation === 'read' },
    }));
    const admittedInput = input.localInputId === undefined ? null : await readAdmittedSessionFollowInputInTx(tx, {
        accountId: input.accountId, sourceSessionId: input.sourceSessionId,
        destinationSessionId: input.destinationSessionId, localInputId: input.localInputId,
        authority: { kind: 'account', authentication: input.authentication },
    });
    const rule = !input.guest && !edge && !admittedInput && input.localInputId === undefined
        ? (await readStalledSessionFollowRulesInTx(tx, { accountId: input.accountId,
            destinationSessionId: input.destinationSessionId, sourceSessionId: input.sourceSessionId }))[0] : null;
    if (!source || !destination || (!edge && !admittedInput && !rule)
        || admittedInput && !admittedInput.nativeAccepted && admittedInput.effectiveDelivery === null) {
        return { ok: false, error: "session_not_found" };
    }
    if (source.archivedAt !== null || destination.archivedAt !== null) {
        return { ok: false, error: "session_archived" };
    }
    // Unaccepted custody already checked fresh source/pair access above.
    // Accepted custody is state-only: a new key acquisition still admits
    // current source access here, without reauthorizing its completed ACK.
    if (admittedInput && !admittedInput.nativeAccepted) return { ok: true, value: { destinationRuntimeAccountId: destination.accountId } };
    const decision = await mayInjectSessionContextInTx(tx, {
        configuringAccountId: input.accountId,
        sourceSessionId: input.sourceSessionId,
        destinationSessionId: input.destinationSessionId,
        authentication: input.authentication,
    });
    if (!decision.ok) {
        return { ok: false, error: "session_follow_source_forbidden" };
    }
    return { ok: true, value: { destinationRuntimeAccountId: decision.destinationRuntimeAccountId,
        ...(input.guest && edge ? { guestEdge: { destination, sourceMode: source.encryptionMode,
            attachedAt: edge.attachedAt.getTime(), stored: edge.guestSourceKey } } : {}) } };
}

/** Resolves the authorized destination room; exact Runner authority is still required at dispatch. */
/** Non-Session refs use this same edge owner; raw Run fields are checked beside digest keys. */
export async function setOtherSessionFollowSource(input: Readonly<{
    accountId: string; destinationSessionId: string; source: OtherFollowSource;
    policy: FollowPolicyV1; authentication: SessionAccessAuthentication;
    executionRunFrontier?: ExecutionRunFollowFrontierWitness;
}>): Promise<SessionFollowSourceResult<Readonly<{ changed: boolean; source: FollowSourceRelationV1 }>>> {
    const parsed = FollowPolicyV1Schema.safeParse(input.policy);
    if (!parsed.success) return { ok: false, error: 'invalid_parameters' };
    return inTx(async tx => {
        const sessionIds = input.source.kind === 'execution_run' && 'sessionId' in input.source
            ? [input.source.sessionId, input.destinationSessionId] : [input.destinationSessionId];
        await acquireSessionAccountCursorLocksInTx(tx, sessionIds, [input.accountId]);
        if (!await isActingAccountActive(tx, input.accountId)) return { ok: false, error: 'account_inactive' };
        const destination = await loadSession(tx, input.destinationSessionId);
        if (!destination || !await canReadSession(tx, input.accountId, destination.id, input.authentication))
            return { ok: false, error: 'session_not_found' };
        if (!await canReadOtherFollowSourceInTx(tx, input)) return { ok: false, error: 'session_not_found' };
        if (!await canSubmitDestinationInput(tx, input.accountId, destination.id, input.authentication)
            || !await mayInjectOtherFollowSourceInTx(tx, input))
            return { ok: false, error: 'session_follow_source_forbidden' };
        if (destination.archivedAt !== null) return { ok: false, error: 'session_archived' };
        if (input.source.kind === 'discussion') {
            const discussion = await tx.discussion.findUnique({ where: { id: input.source.discussionId },
                select: { archivedAt: true } });
            if (!discussion) return { ok: false, error: 'session_not_found' };
            if (discussion.archivedAt !== null) return { ok: false, error: 'session_archived' };
        }
        if (input.source.kind === 'execution_run' && 'sessionId' in input.source) {
            const parent = await loadSession(tx, input.source.sessionId);
            if (!parent) return { ok: false, error: 'session_not_found' };
            if (parent.archivedAt !== null) return { ok: false, error: 'session_archived' };
        }
        const sourceKey = sourceKeyForSessionFollowSourceV1(input.source);
        const key = { destinationSessionId: destination.id, sourceKey, relation: 'follower' };
        const existing = await tx.sessionFollowEdge.findUnique({ where: { destinationSessionId_sourceKey_relation: key }, select: EDGE_SELECT });
        if (existing && JSON.stringify(sourceForSessionFollowEdgeV1(existing)) !== JSON.stringify(input.source))
            throw new Error('Follow Run source digest collision');
        if (!existing && input.source.kind === 'execution_run') {
            const frontier = input.executionRunFrontier;
            if (!frontier || JSON.stringify(frontier.source) !== JSON.stringify(input.source)
                || !await isExecutionRunFollowFrontierWitnessCurrentInTx(tx, frontier))
                return { ok: false, error: 'session_follow_source_unavailable' };
        }
        const policyJson = serializeFollowPolicyV1(parsed.data);
        const setByAnotherPerson = input.accountId !== destination.accountId;
        if (existing) {
            const projection = await projectOtherFollowSourceInTx(tx, existing, false, input.executionRunFrontier);
            if (!projection) return { ok: false, error: 'session_follow_source_unavailable' };
            if (isFollowPolicyEqualV1(projection.policy, parsed.data))
                return { ok: true, value: { changed: false, source: projection } };
            const updated = await tx.sessionFollowEdge.update({ where: { destinationSessionId_sourceKey_relation: key },
                data: { policyJson, setByAnotherPerson }, select: EDGE_SELECT });
            await invalidateSessionFollowDestinationsInTx(tx, [destination.id]);
            const source = await projectOtherFollowSourceInTx(tx, updated, false, input.executionRunFrontier);
            if (!source) throw new Error('Follow source update lost exact identity');
            return { ok: true, value: { changed: true, source } };
        }
        const raw = input.source.kind === 'discussion' ? { sourceDiscussionId: input.source.discussionId }
            : input.source.kind === 'workflow_run' ? { sourceWorkflowRunId: input.source.runId }
            : { ...('sessionId' in input.source ? { sourceExecutionRunSessionId: input.source.sessionId }
                : { sourceExecutionRunMachineId: input.source.machineId }), sourceExecutionRunId: input.source.runId };
        const baseline = input.source.kind === 'discussion'
            ? { deliveredTranscriptSeq: (await tx.discussion.findUniqueOrThrow({ where: { id: input.source.discussionId },
                select: { messageSeq: true } })).messageSeq }
            : input.source.kind === 'workflow_run'
                ? { deliveredWorkflowRunRevision: (await tx.automationRun.findUniqueOrThrow({ where: { id: input.source.runId },
                    select: { revision: true } })).revision }
                : { deliveredExecutionRunTerminalEventId: input.executionRunFrontier?.terminalEventId ?? null };
        const created = await tx.sessionFollowEdge.upsert({ where: { destinationSessionId_sourceKey_relation: key },
            create: { ...key, ...raw, ...baseline, policyJson, setByAnotherPerson }, update: {}, select: EDGE_SELECT });
        if (JSON.stringify(sourceForSessionFollowEdgeV1(created)) !== JSON.stringify(input.source))
            throw new Error('Follow Run source digest collision');
        await invalidateSessionFollowDestinationsInTx(tx, [destination.id]);
        if (input.source.kind === 'workflow_run') await markWorkflowFollowReceiversChangedInTx(tx, [destination.accountId]);
        const source = await projectOtherFollowSourceInTx(tx, created, false, input.executionRunFrontier);
        if (!source) throw new Error('Follow source create lost exact identity');
        return { ok: true, value: { changed: true, source } };
    });
}

export async function removeOtherSessionFollowSource(input: Readonly<{
    accountId: string; destinationSessionId: string; source: OtherFollowSource;
    authentication: SessionAccessAuthentication;
}>): Promise<SessionFollowSourceResult<Readonly<{ changed: boolean }>>> {
    return inTx(async tx => {
        await acquireSessionAccountCursorLocksInTx(tx, [input.destinationSessionId], [input.accountId]);
        if (!await isActingAccountActive(tx, input.accountId)) return { ok: false, error: 'account_inactive' };
        const destination = await loadSession(tx, input.destinationSessionId);
        if (!destination || !await canReadSession(tx, input.accountId, destination.id, input.authentication))
            return { ok: false, error: 'session_not_found' };
        if (!await canSubmitDestinationInput(tx, input.accountId, destination.id, input.authentication))
            return { ok: false, error: 'session_follow_source_forbidden' };
        const key = { destinationSessionId: destination.id, sourceKey: sourceKeyForSessionFollowSourceV1(input.source), relation: 'follower' };
        const existing = await tx.sessionFollowEdge.findUnique({ where: { destinationSessionId_sourceKey_relation: key }, select: EDGE_SELECT });
        if (existing && JSON.stringify(sourceForSessionFollowEdgeV1(existing)) !== JSON.stringify(input.source))
            throw new Error('Follow Run source digest collision');
        if (!existing) return { ok: true, value: { changed: false } };
        await tx.sessionFollowEdge.delete({ where: { destinationSessionId_sourceKey_relation: key } });
        await invalidateSessionFollowDestinationsInTx(tx, [destination.id]);
        if (input.source.kind === 'workflow_run') await markWorkflowFollowReceiversChangedInTx(tx, [destination.accountId]);
        return { ok: true, value: { changed: true } };
    });
}

export async function authorizeSessionFollowSourceKeyPreparer(
    input: SessionFollowSourceKeyPreparerInput,
): Promise<SessionFollowSourceResult<Readonly<{ destinationRuntimeAccountId: string }>>> {
    if (input.sourceSessionId === input.destinationSessionId) {
        return { ok: false, error: "session_follow_same_session" };
    }
    return await inReadSnapshot(async (tx) => await prepareSessionFollowSourceKeyPreparerInTx(tx, input));
}

type GuestSourceKeyPreparer = Omit<SessionFollowSourceKeyPreparerInput, 'localInputId'> & Readonly<{ relation: 'follower' | 'manager' }>;

type GuestSourceKeyEdge = Readonly<{
    destinationSessionId: string;
    sourceSessionId: string;
    machineId: string;
    installationId: string;
    relation: GuestSourceKeyPreparer['relation'];
    attachedAt: number;
}>;

function guestSourceKeyMatchesEdge(grant: MachineSessionFollowSourceGrantV1, edge: GuestSourceKeyEdge): boolean {
    return machineSecretGrantSubjectKey(grant) === machineSecretGrantSubjectKey({
        v: 1, kind: 'session', sessionId: edge.destinationSessionId, machineId: edge.machineId, installationId: edge.installationId,
        credential: { kind: 'followSource', sourceSessionId: edge.sourceSessionId, relation: edge.relation, attachedAt: edge.attachedAt },
    });
}

function readCurrentGuestSourceKey(value: unknown, edge: GuestSourceKeyEdge): MachineSessionFollowSourceGrantV1 | undefined {
    const stored = MachineSessionFollowSourceGrantV1Schema.safeParse(value);
    return stored.success && guestSourceKeyMatchesEdge(stored.data, edge) ? stored.data : undefined;
}

async function admitSessionFollowGuestSourceKeyInTx(tx: Tx, input: GuestSourceKeyPreparer, operation: 'read' | 'write') {
    if (input.sourceSessionId === input.destinationSessionId) return { ok: false, error: 'session_follow_same_session' } as const;
    const prepared = await prepareSessionFollowSourceKeyPreparerInTx(tx, { ...input, guest: { operation, relation: input.relation } });
    if (!prepared.ok) return prepared;
    const edge = prepared.value.guestEdge;
    if (!edge) return { ok: false, error: 'session_follow_source_unavailable' } as const;

    const placement = readStoredSessionMachineBinding(edge.destination);
    if (!placement) return { ok: false, error: 'session_follow_source_unavailable' } as const;
    const machineAdmission = await resolveMachineAdmissionInTx(tx, { actorAccountId: input.accountId, machineId: placement.machineId });
    if (machineAdmission.kind !== 'admitted') return { ok: false, error: 'session_follow_source_unavailable' } as const;
    const target = await readCurrentCommittedSessionInputMachineTargetForSessionInTx(tx, edge.destination, { admitted: machineAdmission });
    if (!target || (await readMachineIdsMadeForOneRunInTx(tx, [target.machineId])).has(target.machineId)) {
        return { ok: false, error: 'session_follow_source_unavailable' } as const;
    }
    const machine = await tx.machine.findUnique({ where: { id: target.machineId },
        select: { kind: true, installationId: true, installationPublicKey: operation === 'read', accessClass: operation === 'read',
            installationXWingPublicKey: operation === 'read', installationXWingKeySignature: operation === 'read',
            installationBinding: operation === 'read' } });
    if (machine?.kind !== 'persistent' || machine.installationId !== target.installationId) {
        return { ok: false, error: 'session_follow_source_unavailable' } as const;
    }
    const custodianAccountId = machineAdmission.custodianAccountId;
    if (custodianAccountId === input.accountId) return { ok: true, value: { v: 1, outcome: 'not_needed' } } as const;
    if (edge.sourceMode !== 'e2ee') return { ok: false, error: 'session_follow_source_unavailable' } as const;

    return { ok: true, value: { outcome: 'recipient', target, custodianAccountId, machine,
        attachedAt: edge.attachedAt, stored: edge.stored } } as const;
}

export async function readSessionFollowGuestSourceKeyRecipient(input: GuestSourceKeyPreparer):
    Promise<SessionFollowSourceResult<SessionFollowGuestSourceKeyRecipientResponseV1>> {
    return await inReadSnapshot(async tx => {
        const admitted = await admitSessionFollowGuestSourceKeyInTx(tx, input, 'read');
        if (!admitted.ok) return admitted;
        if (admitted.value.outcome === 'not_needed') return { ok: true, value: admitted.value };
        const { target, custodianAccountId, machine, attachedAt, stored } = admitted.value;
        if (readCurrentGuestSourceKey(stored, { ...input, ...target, attachedAt })) {
            return { ok: true, value: { v: 1, outcome: 'installed' } };
        }
        const keys = projectMachineInstallationRecipient(machine);
        if (!keys || !machine.installationPublicKey) return { ok: false, error: 'session_follow_source_unavailable' };
        const currentCustodian = (await readCurrentAccountResourceRecipientsInTx(tx, [custodianAccountId])).get(custodianAccountId);
        const installationRecipient = { installationId: target.installationId,
            installationPublicKey: Buffer.from(machine.installationPublicKey).toString('base64url'), accessClass: machine.accessClass,
            ...keys, ...(currentCustodian ? { custodianRecipient: {
                signedXWingRecipient: currentCustodian.signedXWingRecipient,
                recipientEd25519Pk: currentCustodian.recipientEd25519Pk,
            } } : {}) };
        if (!await verifyGuestSessionInstallationRecipientV1({
            binding: { accountId: input.accountId, custodianAccountId, serverIdentityId: target.homeId,
                machineId: target.machineId, installationId: target.installationId },
            installation: installationRecipient,
        })) return { ok: false, error: 'session_follow_source_unavailable' };

        return { ok: true, value: { v: 1, outcome: 'recipient', homeId: target.homeId, requesterAccountId: input.accountId,
            custodianAccountId, machineId: target.machineId, installationId: target.installationId, attachedAt, installationRecipient } };
    });
}

export async function installSessionFollowGuestSourceKey(input: GuestSourceKeyPreparer & Readonly<{ write: MachineSessionFollowSourceGrantV1 }>):
    Promise<SessionFollowSourceResult<SessionFollowSourceKeyPrepareResponseV1>> {
    return await inTx(async tx => {
        await acquireSessionAccountCursorLocksInTx(tx, [input.sourceSessionId, input.destinationSessionId], [input.accountId]);
        const admission = await admitSessionFollowGuestSourceKeyInTx(tx, input, 'write');
        if (!admission.ok) return admission;
        if (admission.value.outcome !== 'recipient' || !guestSourceKeyMatchesEdge(input.write, {
            ...input, ...admission.value.target, attachedAt: admission.value.attachedAt,
        })) return { ok: false, error: 'session_follow_source_unavailable' };
        const written = await tx.sessionFollowEdge.updateMany({
            where: { destinationSessionId: input.destinationSessionId, sourceSessionId: input.sourceSessionId,
                relation: input.relation },
            data: { guestSourceKey: input.write },
        });
        if (written.count !== 1) return { ok: false, error: 'session_follow_source_unavailable' };
        await invalidateSessionFollowDestinationsInTx(tx, [input.destinationSessionId]);
        return { ok: true, value: { v: 1, outcome: 'installed' } };
    });
}

export async function authorizeSessionFollowSourceKeyPreparation(input: Readonly<{
    accountId: string;
    sourceSessionId: string;
    destinationSessionId: string;
    principal: VerifiedEphemeralSessionRunnerPrincipal;
    authentication: SessionAccessAuthentication;
    localInputId?: string;
}>): Promise<SessionFollowSourceResult<SessionFollowSourceKeyPreparationAdmission>> {
    if (input.sourceSessionId === input.destinationSessionId) {
        return { ok: false, error: "session_follow_same_session" };
    }
    return await inReadSnapshot(async (tx) => {
        const prepared = await prepareSessionFollowSourceKeyPreparerInTx(tx, input);
        if (
            !prepared.ok
            || input.accountId !== prepared.value.destinationRuntimeAccountId
            || input.principal.accountId !== prepared.value.destinationRuntimeAccountId
            || input.principal.sessionId !== input.destinationSessionId
            || !await verifyCurrentMaterializedRunnerPrincipalInTx(tx, input.principal)
        ) return prepared.ok ? { ok: false, error: "session_follow_source_forbidden" } : prepared;

        const binding = await tx.accessKey.findUnique({
                where: { accountId_machineId_sessionId: {
                    accountId: prepared.value.destinationRuntimeAccountId,
                    machineId: input.principal.machineId,
                    sessionId: input.destinationSessionId,
                } },
                select: {
                    machine: { select: {
                        accountId: true,
                        dataEncryptionKey: true,
                        kind: true,
                        revokedAt: true,
                        replacedByMachineId: true,
                        runnerContentKeyBinding: true,
                    } },
                },
            });
        if (
            !binding
            || binding.machine.accountId !== prepared.value.destinationRuntimeAccountId
            || binding.machine.dataEncryptionKey === null
            || isPlainMachineDataKeyMarker(binding.machine.dataEncryptionKey)
            || binding.machine.kind !== "ephemeral_session_runner"
            || binding.machine.revokedAt !== null
            || binding.machine.replacedByMachineId !== null
            || binding.machine.runnerContentKeyBinding === null
        ) {
            return { ok: false, error: "session_follow_source_forbidden" };
        }
        return { ok: true, value: {
            destinationRuntimeAccountId: prepared.value.destinationRuntimeAccountId,
            destinationSessionId: input.destinationSessionId,
            sourceSessionId: input.sourceSessionId,
            machineId: input.principal.machineId,
        } };
    });
}

/**
 * One pending observation for a destination Session. It is content-free: the
 * daemon receives source identities and frontiers, then fetches and decrypts
 * source material under its own authority.
 */
export type PendingSessionFollowObservationV1 = SessionFollowPendingObservationV1;

export type SessionFollowObservationResultV1 = Readonly<{
    currentSourceSessionIds: readonly string[];
    observations: readonly PendingSessionFollowObservationV1[];
    wakeAdmission?: FollowWakeAdmissionDecision;
}>;

type FollowWakeAdmissionDecision = NonNullable<Extract<SessionFollowObservePendingResponseV1, { ok: true }>['wakeAdmission']>;

function unavailableWake(phase: string) {
    return { status: 'held', code: 'session_input_target_unavailable',
        failureCause: projectActionFailureCauseV1(undefined, phase) } as const satisfies FollowWakeAdmissionDecision;
}

/** Potential interrupt eligibility only; actual source event selection is the hydrated executor's job. */
function policyAllowsFollowWake(policy: FollowPolicyV1): boolean {
    return FOLLOW_EVENT_KINDS_V1.some(kind => kind === 'needs_you'
        ? (['decision', 'approval', 'blocked'] as const).some(type =>
            resolveFollowDeliveryV1({ policies: [policy], event: { kind, type } }).session.wake)
        : resolveFollowDeliveryV1({ policies: [policy], event: { kind } }).session.wake);
}

/** Read-only final pre-effect check over the exact normalized Follow batch. */
async function readFollowWakeAdmissionInTx(tx: Tx, input: Readonly<{
    destinationSessionId: string;
    destinationAccountId: string;
    publisherGeneration: bigint;
    pending: readonly SessionFollowSessionPendingObservationV1[];
    wakeAdmission: NonNullable<SessionFollowObservePendingRequestV1['wakeAdmission']>;
}>): Promise<FollowWakeAdmissionDecision> {
    let observations: ReturnType<typeof normalizeSessionFollowWakeObservationsV1>;
    try {
        observations = normalizeSessionFollowWakeObservationsV1(input.wakeAdmission.observations);
        if (deriveSessionFollowWakeEventLocalIdV1({
            destinationSessionId: input.destinationSessionId,
            publisherGeneration: input.publisherGeneration.toString(), observations,
        }) !== input.wakeAdmission.eventLocalId) return unavailableWake('session.follow.event_identity');
    } catch {
        return unavailableWake('session.follow.observation_normalization');
    }
    for (const observation of observations) {
        const pending = input.pending.find(row => row.sourceSessionId === observation.sourceSessionId
            && row.relation === (observation.relation ?? 'follower'));
        if (!pending || pending.attachedAt !== observation.attachedAt
            || (pending.relation === 'rule' ? observation.relation !== 'rule'
                || pending.effectiveDelivery !== observation.effectiveDelivery
                || !isDeepStrictEqual(pending.presence, observation.presence)
                : observation.relation === 'rule' || !isFollowPolicyEqualV1(pending.policy, observation.policy))
            || !isSessionFollowFrontierEqualV1(pending.delivered, observation.expected)
            || !isSessionFollowConsumptionWithinCurrentV1({ expected: observation.expected,
                observed: pending.observed, consumed: observation.consumed, current: pending.observed })) {
            return unavailableWake('session.follow.observation_membership');
        }
    }

    const sources = new Map<string, { accountId: string; latestTurnId: string | null }>();
    const sourceIds = [...new Set(observations.map(observation => observation.sourceSessionId))];
    for (const ids of portableQueryChunks({ values: sourceIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.session.findMany({ where: { id: { in: [...ids] } },
            select: { id: true, accountId: true, latestTurnId: true } });
        for (const row of rows) sources.set(row.id, row);
    }

    let commonRoot: AutonomousExchangeRoot | null = null;
    let receiverRoot: AutonomousExchangeRoot | null | undefined;
    let needsReceiverRoot = false;
    // Another person's work joins the receiver's own exchange. False when a root found earlier contradicts it.
    const joinReceiverExchange = async (): Promise<boolean> => {
        if (receiverRoot === undefined) {
            receiverRoot = await readReceiverAutonomousExchangeRootInTx(tx, {
                accountId: input.destinationAccountId, sessionId: input.destinationSessionId,
            });
        }
        if (!receiverRoot) {
            // The first protected incoming Pending input becomes the
            // receiver-local root at admission, not during observation.
            needsReceiverRoot = true;
            return true;
        }
        if (commonRoot && (commonRoot.sessionId !== receiverRoot.sessionId || commonRoot.localId !== receiverRoot.localId)) return false;
        commonRoot = receiverRoot;
        return true;
    };
    for (const observation of observations) {
        const source = sources.get(observation.sourceSessionId);
        if (!source) return unavailableWake('session.follow.source_session');
        if (source.accountId !== input.destinationAccountId) {
            if (!await joinReceiverExchange()) return unavailableWake('session.follow.receiver_root_conflict');
            continue;
        }
        const changedInputs = observation.consumed.transcriptSeq > observation.expected.transcriptSeq
            ? await tx.sessionMessage.findMany({ where: { sessionId: observation.sourceSessionId, targetExecutionRunId: null,
                seq: { gt: observation.expected.transcriptSeq, lte: observation.consumed.transcriptSeq },
                acceptedTurnId: { not: null } }, select: AUTONOMOUS_EXCHANGE_SOURCE_INPUT_SELECT, orderBy: { seq: 'asc' } })
            : [];
        // Agent-state and ready-event changes may not append an accepted input;
        // the current source Turn then supplies its already-bound original row.
        const sourceInputs = changedInputs.length > 0 ? changedInputs : source.latestTurnId
            ? await tx.sessionMessage.findMany({ where: { sessionId: observation.sourceSessionId, targetExecutionRunId: null,
                acceptedTurnId: source.latestTurnId }, select: AUTONOMOUS_EXCHANGE_SOURCE_INPUT_SELECT, orderBy: { seq: 'asc' } })
            : [];
        const inputlessTurnRoot = sourceInputs.length === 0 && source.latestTurnId ? await readInputlessTurnExchangeRootInTx(tx, {
            accountId: input.destinationAccountId, sourceSessionId: observation.sourceSessionId,
            turnInitiator: (await tx.sessionTurn.findUnique({ where: { sessionId_turnId: {
                sessionId: observation.sourceSessionId, turnId: source.latestTurnId } }, select: { initiator: true } }))?.initiator,
            receiverSessionId: input.destinationSessionId,
        }) : null;
        const resolved = inputlessTurnRoot ? { status: 'found' as const, root: inputlessTurnRoot } : await readAutonomousExchangeSourceRoot({ tx, sourceSessionId: observation.sourceSessionId,
            actorAccountId: input.destinationAccountId, sourceInputs });
        if (resolved.status === 'colleague') {
            if (!await joinReceiverExchange()) return unavailableWake('session.follow.receiver_root_conflict');
            continue;
        }
        if (resolved.status !== 'found') return unavailableWake('session.follow.source_root');
        if (commonRoot && (commonRoot.sessionId !== resolved.root.sessionId
            || commonRoot.localId !== resolved.root.localId)) return unavailableWake('session.follow.source_root_conflict');
        commonRoot = resolved.root;
    }
    const choice = input.wakeAdmission.autonomousCheckIn;
    if (!commonRoot) return needsReceiverRoot && choice
        ? { status: 'allowed', originatingDiscussion: null } : unavailableWake('session.follow.receiver_choice_or_root');
    const original = await tx.sessionMessage.findUnique({ where: { sessionId_localId: {
        sessionId: commonRoot.sessionId, localId: commonRoot.localId } },
        select: { inputAdmissionReceipt: true, autonomousExchangeState: true, session: { select: { accountId: true } } } });
    const receipt = original?.session.accountId === input.destinationAccountId
        ? readAutonomousExchangeRootReceiptForAccount(original.inputAdmissionReceipt, input.destinationAccountId, commonRoot.sessionId) : null;
    if (!original || !receipt) return unavailableWake('session.follow.root_custody');
    // Only the exact validated exchange root decides which Discussion's
    // preference the owner client reads, including later inherited Follow wakes.
    const originatingDiscussion = receipt.issuer === 'authenticatedMachine' && receipt.discussionAddressing
        ? { serverId: receipt.admittedTarget!.homeId, discussionId: receipt.discussionAddressing.discussionId } : null;
    if (!choice) return { ...unavailableWake('session.follow.check_in_choice'), originatingDiscussion };
    const state = createStoredReadSchema(AutonomousExchangeStateV1Schema).safeParse(original.autonomousExchangeState);
    if (!state.success && original.autonomousExchangeState !== null) return unavailableWake('session.follow.root_state');
    if (state.success && state.data.stopped) return { status: 'held', code: 'session_input_cancelled', originatingDiscussion };
    const current = state.success ? { ...state.data, afterTurns: choice.afterTurns }
        : createAutonomousExchangeStateV1(choice.afterTurns);
    return readAutonomousExchangeAdmissionV1(current) === 'check_in'
        ? { status: 'held', code: 'autonomous_check_in', originatingDiscussion }
        : { status: 'allowed', originatingDiscussion };
}

/**
 * Returns authoritative current admitted source membership alongside the
 * subset whose frontier has advanced. Both projections are produced by the
 * same Lane 04 runtime source-read assertion pass, so pending delivery is never
 * misused as lifecycle membership. Archived, removed, or denied edges are
 * absent from both projections.
 */
export async function observePendingSessionFollowForDestinationInTx(tx: Tx, input: Readonly<{
    principal: SessionFollowRuntimePrincipalV1;
    destinationSessionId: string;
    includeManager?: boolean;
    inputLocalIds?: readonly string[];
    wakeAdmission?: SessionFollowObservePendingRequestV1['wakeAdmission'];
}>): Promise<SessionFollowObservationResultV1> {
    if (
        input.principal.kind === "ephemeral_session_runner"
        && !await verifyCurrentMaterializedRunnerPrincipalInTx(tx, input.principal)
    ) return { currentSourceSessionIds: [], observations: [] };
    const destinationRuntimeAccountId = input.principal.kind === "destination_runtime"
        ? input.principal.destinationRuntimeAccountId
        : input.principal.accountId;
    const authentication = await resolveSessionFollowRuntimePrincipalAuthenticationInTx(tx, input.principal);
    const destination = await loadSession(tx, input.destinationSessionId);
    if (!destination || destination.archivedAt !== null) return { currentSourceSessionIds: [], observations: [] };
    // Only the verified destination runtime observes its own edges; custody is
    // re-derived from the transaction, never trusted from the request.
    if (destination.accountId !== destinationRuntimeAccountId) return { currentSourceSessionIds: [], observations: [] };
    if (!await isActingAccountActive(tx, destinationRuntimeAccountId)) return { currentSourceSessionIds: [], observations: [] };
    if (!await canSubmitDestinationInput(tx, destinationRuntimeAccountId, destination.id, authentication)) return { currentSourceSessionIds: [], observations: [] };
    const result = await observePendingSessionFollowEdgesInTx(tx, {
        destinationSessionId: destination.id,
        destinationRuntimeAccountId,
        includeManager: input.includeManager,
        admitSources: sourceSessionIds => assertSessionFollowSourceReadsInTx(tx, {
            principal: input.principal, sourceSessionIds, destinationSessionId: destination.id,
        }),
    });
    const admittedObservations: Extract<SessionFollowPendingObservationV1, { kind: 'admitted_input' | 'admitted_run_input' }>[] = [];
    for (const localInputId of new Set(input.inputLocalIds ?? [])) {
        const custody = await readAdmittedSessionFollowInputInTx(tx, { principal: input.principal,
            accountId: destinationRuntimeAccountId, destinationSessionId: destination.id, localInputId });
        if (!custody) continue;
        if ('source' in custody.delivery.original) {
            admittedObservations.push({ kind: 'admitted_run_input', localInputId,
                destinationSessionId: destination.id, delivery: custody.delivery,
                effectiveDelivery: custody.effectiveDelivery });
            continue;
        }
        const frontiers = sessionFollowInputFrontiers(custody.delivery);
        admittedObservations.push({ kind: 'admitted_input' as const, localInputId,
            sourceSessionId: custody.delivery.original.sourceSessionId, destinationSessionId: destination.id,
            delivered: frontiers.expected, observed: frontiers.observed, delivery: custody.delivery,
            effectiveDelivery: custody.effectiveDelivery });
    }
    const combined = { ...result, currentSourceSessionIds: [...new Set([...result.currentSourceSessionIds,
        ...admittedObservations.flatMap(row => 'sourceSessionId' in row ? [row.sourceSessionId] : [])])], observations: [...result.observations, ...admittedObservations] };
    if (!input.wakeAdmission) return combined;
    // Observation finishes admitted work; a wake starts a new Turn, so it needs the destination's
    // committed Machine placement to be admitted now, as every other Follow wake path requires.
    const placement = await readCurrentCommittedSessionInputMachineTargetInTx(tx, destination.id);
    if (!placement || placement.accountId !== destinationRuntimeAccountId) {
        return { ...combined, wakeAdmission: unavailableWake('session.follow.runtime_placement') };
    }
    return { ...combined, wakeAdmission: await readFollowWakeAdmissionInTx(tx, {
        destinationSessionId: destination.id, destinationAccountId: destinationRuntimeAccountId,
        publisherGeneration: destination.publisherGeneration,
        pending: result.observations.filter((observation): observation is SessionFollowSessionPendingObservationV1 => 'sourceSessionId' in observation && !('kind' in observation)), wakeAdmission: input.wakeAdmission,
    }) };
}

/** Exact retained input placement admits observation only, never a runtime principal. */
export async function observePendingSessionFollowForInactiveDestinationInTx(tx: Tx, input: Readonly<{
    accountId: string;
    destinationSessionId: string;
    machineId: string;
    installationId: string;
    authentication: SessionAccessAuthentication;
    scopedStart?: RestrictedMachineSessionPlacement;
}>): Promise<SessionFollowObserveInactiveResponseV1> {
    const denied = { ok: false, v: 1, error: 'forbidden' } as const;
    const { scopedStart } = input;
    if (scopedStart && (scopedStart.accountId !== input.accountId || scopedStart.machineId !== input.machineId
        || scopedStart.installationId !== input.installationId)) return denied;
    const destination = await loadSession(tx, input.destinationSessionId, { placement: true, start: scopedStart?.start });
    if (!destination || destination.accountId !== input.accountId || destination.archivedAt !== null
        || !await isActingAccountActive(tx, input.accountId)
        || !await canSubmitDestinationInput(tx, input.accountId, destination.id, input.authentication)) return denied;
    const active = scopedStart
        ? await readActiveMachineAdmissionInTx(tx, { actorAccountId: input.accountId, machineId: input.machineId })
        : undefined;
    if (scopedStart && !active) return denied;
    const target = await readCurrentCommittedSessionInputMachineTargetForSessionInTx(tx, destination,
        active ? { admitted: { kind: 'admitted', ...active } } : undefined);
    if (!target || target.accountId !== input.accountId || target.machineId !== input.machineId
        || target.installationId !== input.installationId || scopedStart && target.homeId !== scopedStart.homeId) return denied;
    const observation = await observePendingSessionFollowEdgesInTx(tx, {
        destinationSessionId: destination.id,
        destinationRuntimeAccountId: input.accountId,
        includeManager: true,
        edgesOnly: scopedStart !== undefined,
        admitSources: sourceSessionIds => mayInjectSessionContextForSourcesInTx(tx, {
            configuringAccountId: input.accountId, sourceSessionIds,
            destinationSessionId: destination.id, authentication: input.authentication,
        }),
    });
    return { ok: true, v: 1, sessionId: destination.id, target,
        currentSourceSessionIds: [...observation.currentSourceSessionIds], observations: [...observation.observations] };
}

/** Current target, source reads and pairwise audience policy share one coherent snapshot. */
export async function observePendingSessionFollowForInactiveDestination(
    input: Parameters<typeof observePendingSessionFollowForInactiveDestinationInTx>[1],
): Promise<SessionFollowObserveInactiveResponseV1> {
    return inReadSnapshot(tx => observePendingSessionFollowForInactiveDestinationInTx(tx, input));
}

async function observePendingSessionFollowEdgesInTx(tx: Tx, input: Readonly<{
    destinationSessionId: string;
    destinationRuntimeAccountId: string;
    includeManager?: boolean;
    edgesOnly?: boolean;
    admitSources: (sourceSessionIds: readonly string[]) => Promise<ReadonlyMap<string, Readonly<{ ok: boolean }>>>;
}>): Promise<SessionFollowObservationResultV1> {
    const readDeliveryMuted = createDeliveryMuteReaderInTx(tx, {
        accountId: input.destinationRuntimeAccountId,
        receiver: { kind: 'session', sessionId: input.destinationSessionId },
    });
    const rows = await tx.sessionFollowEdge.findMany({
        where: { destinationSessionId: input.destinationSessionId,
            sourceSessionId: { not: null },
            relation: { in: input.includeManager ? ['follower', 'manager'] : ['follower'] } },
        select: EDGE_SELECT,
        orderBy: { sourceSessionId: "asc" },
    });

    const edges = rows.flatMap(row => { const edge = readSessionEdge(row); return edge ? [edge] : []; });
    const ruleSelections = input.edgesOnly ? [] : await readStalledSessionFollowRulesInTx(tx, {
        accountId: input.destinationRuntimeAccountId, destinationSessionId: input.destinationSessionId, readMuted: readDeliveryMuted,
    });
    const sources = new Map<string, SessionRow>();
    const sourceIds = [...new Set(edges.map(edge => edge.sourceSessionId))];
    for (const ids of portableQueryChunks({ values: sourceIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        for (const source of await tx.session.findMany({ where: { id: { in: [...ids] } }, select: withSessionContentSelect(SESSION_SELECT) }).then(decodeSessionStoredContent)) {
            if (source.archivedAt === null) sources.set(source.id, source);
        }
    }
    const admissions = await input.admitSources([...new Set([...sources.keys(),
        ...ruleSelections.map(entry => entry.observation.sourceSessionId)])]);

    const pending: SessionFollowSessionPendingObservationV1[] = [];
    const currentSourceSessionIds: string[] = [];
    for (const edge of edges) {
        const source = sources.get(edge.sourceSessionId);
        if (!source || admissions.get(edge.sourceSessionId)?.ok !== true) continue;
        currentSourceSessionIds.push(edge.sourceSessionId);
        // Observation demands settlement of this original. Keep muted work
        // reachable by the same dispatcher; source hydration and Pending still
        // refuse effects, and Pending retains its suppressed outcome.
        const muted = await readDeliveryMuted({ senderSessionId: edge.sourceSessionId,
            source: { kind: 'session', sessionId: edge.sourceSessionId },
        });
        if (muted === null) continue;
        const delivered = readStoredSessionFollowFrontier(edge);
        const current = readCurrentSourceSessionFollowFrontier(source);
        // Muted originals still traverse to their suppressed Pending outcome.
        // Turn-only context has no Pending to settle and must not wake a host.
        const observed = muted && (current.turn?.status === 'stalled' || current.turn?.status === 'waiting')
            ? { ...current, turn: delivered.turn } : current;
        if (compareSessionFollowFrontierProgressV1(delivered, observed) !== "ahead") continue;
        pending.push({
            sourceSessionId: edge.sourceSessionId,
            destinationSessionId: edge.destinationSessionId,
            delivered,
            observed,
            policy: edge.policy,
            relation: edge.relation,
            ...(edge.relation === 'manager' ? { attachedAt: edge.attachedAt.getTime() } : {}),
            ...(edge.setByAnotherPerson ? { setByAnotherPerson: true as const } : {}),
        });
    }
    for (const { observation } of ruleSelections) {
        if (admissions.get(observation.sourceSessionId)?.ok !== true) continue;
        currentSourceSessionIds.push(observation.sourceSessionId);
        pending.push(observation);
    }
    const reports = pending.filter(observation => !observation.setByAnotherPerson).map(observation => ({ observation,
        sourceSessionId: observation.sourceSessionId, turnId: observation.observed.turn?.id,
        reported: { afterSeq: observation.delivered.transcriptSeq, throughSeq: observation.observed.transcriptSeq } }));
    const askedByColleague = new Set([...await readOwnWorkAskedByColleagueInTx(tx, {
        accountId: input.destinationRuntimeAccountId, reports })].map(report => report.observation));
    return { currentSourceSessionIds: [...new Set(currentSourceSessionIds)], observations: [
        ...pending.map(observation => askedByColleague.has(observation) ? { ...observation, setByAnotherPerson: true as const } : observation),
        ...await observeDiscussionFollowSourcesInTx(tx, input, readDeliveryMuted),
    ] };
}

/** Content-free refusal facts observed at the existing checks, never re-derived by HTTP. */
export type RunFollowOccurrenceUnavailableCode = 'frontier_unavailable' | 'frontier_not_current'
    | 'occurrence_absent' | 'original_mismatch' | 'workflow_state_unavailable' | DiscussionFollowOccurrenceUnavailableCode;

/** The exact retained Run original is shared by Session routing and Account settlement. */
export async function readRunFollowOccurrenceInTx(tx: Tx, input: Readonly<{
    source: RunFollowOriginalV1['source']; original?: RunFollowOriginalV1;
    outputRef?: ExecutionRunOutputRefV1;
    executionRunFrontier?: ExecutionRunFollowFrontierWitness;
    onUnavailable?: (code: RunFollowOccurrenceUnavailableCode) => void;
}>): Promise<RunFollowOccurrenceV1 | null> {
    const { source } = input;
    const requested = input.original;
    const unavailable = (code: RunFollowOccurrenceUnavailableCode) => { input.onUnavailable?.(code); return null; };
    if (source.kind === 'execution_run') {
        const frontier = input.executionRunFrontier;
        if (!frontier || !isDeepStrictEqual(frontier.source, source)) return unavailable('frontier_unavailable');
        if (!await isExecutionRunFollowFrontierWitnessCurrentInTx(tx, frontier)) return unavailable('frontier_not_current');
        const outputRef = requested && 'output' in requested ? requested.output.outputRef : input.outputRef;
        const occurrence = resolveExecutionRunFollowOccurrenceV1({ ...frontier, ...source }, outputRef);
        if (!occurrence) {
            // Resolver null also covers incomplete evidence. Only a known
            // running/no-attention frontier or an explicitly pending output
            // proves a healthy empty range, never a missing original identity.
            const empty = outputRef ? frontier.outputs?.some(output => isDeepStrictEqual(output.outputRef, outputRef)
                && (output.state === 'pending' || output.state === 'writing'))
                : frontier.status === 'running' && frontier.attention === undefined;
            return unavailable(empty ? 'occurrence_absent' : 'frontier_unavailable');
        }
        return !requested || isDeepStrictEqual(requested, occurrence.original) ? occurrence : unavailable('original_mismatch');
    }
    const run = await tx.automationRun.findUnique({
        where: { id: source.runId },
        select: {
            accountId: true,
            revision: true,
            state: true,
            workflowCustodyState: true,
            finishedAt: true,
            attentionSeenFailureAt: true,
            workflowInvocations: {
                where: workflowInvocationAttentionWhere(),
                select: { id: true },
                take: 1,
            },
        },
    });
    if (!run || run.revision < 1 || run.workflowCustodyState === null) return unavailable('workflow_state_unavailable');
    if (requested && (!('revision' in requested) || run.revision !== requested.revision)) return unavailable('original_mismatch');
    const original = { source, revision: run.revision };
    const terminal = run.state === 'running' ? null
        : resolveWorkflowRunFollowEventV1({ state: run.state, attentionRequired: false });
    if (terminal) return { original, event: terminal };
    const attentionRequired = run.state !== 'cancelled' && (
        workflowRunFailureUnseen(run, run.accountId)
        || run.workflowInvocations.length > 0
    );
    const event = resolveWorkflowRunFollowEventV1({ state: run.state, attentionRequired });
    return event ? { original, event } : unavailable('occurrence_absent');
}

/** The shared non-Session route read delegates facts to each existing source lifecycle. Null is a healthy empty range. */
export async function observeFollowSourceOccurrenceRoutes(input: Readonly<{
    accountId: string; request: SessionFollowSourceOccurrenceRoutesRequestV1;
    authentication: SessionAccessAuthentication; executionRunFrontier?: ExecutionRunFollowFrontierWitness;
    onUnavailable?: (code: RunFollowOccurrenceUnavailableCode) => void;
}>): Promise<SessionFollowSourceOccurrenceRoutesResponseV1 | null> {
    if ('source' in input.request && input.request.source.kind === 'discussion') {
        const request = input.request;
        const source = input.request.source;
        return await inReadSnapshot(async tx => {
            if (input.authentication.sessionRuntimePrincipal || !await isActingAccountActive(tx, input.accountId)
                || !await canReadFollowSourceInTx(tx, { ...input, source }))
                return { ok: false, v: 1, error: 'forbidden' };
            let readCode: DiscussionFollowOccurrenceUnavailableCode | undefined;
            const discussion = await observeAccountDiscussionFollowOccurrenceInTx(tx, { ...input,
                request: { v: 1, source, ...('messageId' in request ? { messageId: request.messageId } : {}) },
                onUnavailable: code => { readCode = code; input.onUnavailable?.(code); } });
            if (!discussion && readCode === 'occurrence_absent') return null;
            return discussion ? { ok: true, v: 1, discussion } : { ok: false, v: 1, error: 'source_unavailable' };
        });
    }
    return observeRunFollowOccurrenceRoutes({ ...input, request: SessionFollowRunOccurrenceRoutesRequestV1Schema.parse(input.request) });
}

/** Retained Run adapter under the shared non-Session route owner. */
export async function observeRunFollowOccurrenceRoutes(input: Readonly<{
    accountId: string; request: SessionFollowRunOccurrenceRoutesRequestV1;
    authentication: SessionAccessAuthentication;
    executionRunFrontier?: ExecutionRunFollowFrontierWitness;
    onUnavailable?: (code: RunFollowOccurrenceUnavailableCode) => void;
}>): Promise<SessionFollowRunOccurrenceRoutesResponseV1 | null> {
    return await inReadSnapshot(async tx => {
        const requested = 'original' in input.request ? input.request.original : null;
        const source = requested?.source ?? ('source' in input.request ? input.request.source : input.request.original.source);
        const denied = { ok: false, v: 1, error: 'forbidden' } as const;
        const unavailable = { ok: false, v: 1, error: 'source_unavailable' } as const;
        if (input.authentication.sessionRuntimePrincipal || !await isActingAccountActive(tx, input.accountId)
            || !await canReadFollowSourceInTx(tx, { ...input, source })) return denied;
        let readCode: RunFollowOccurrenceUnavailableCode | undefined;
        const occurrence = await readRunFollowOccurrenceInTx(tx, { source, ...(requested ? { original: requested } : {}),
            ...('outputRef' in input.request ? { outputRef: input.request.outputRef } : {}),
            executionRunFrontier: input.executionRunFrontier,
            onUnavailable: code => { readCode = code; input.onUnavailable?.(code); } });
        // Only a current, authorized source-range read can be empty. An exact
        // original still requires positive evidence; absence cannot admit it.
        if (!occurrence) return !requested && readCode === 'occurrence_absent' ? null : unavailable;
        const { original, event } = occurrence;
        // Ready-output convenience is personal custody on notifyOnce. It has
        // no Session-edge cursor and must never become a repeating wake route.
        const edges = 'output' in original ? [] : await tx.sessionFollowEdge.findMany({ where: {
            sourceKey: sourceKeyForSessionFollowSourceV1(source), relation: 'follower',
        }, select: EDGE_SELECT });
        const routes = [];
        for (const edge of edges) {
            if (!isDeepStrictEqual(sourceForSessionFollowEdgeV1(edge), source)) continue;
            if (!await hasPendingRunFollowOccurrenceInTx(tx, edge, original)) continue;
            const policy = readStoredPolicy(edge.policyJson);
            if (!policy || !resolveFollowDeliveryV1({ policies: [policy], event }).selected) continue;
            const destination = await loadSession(tx, edge.destinationSessionId);
            if (!destination || destination.archivedAt !== null || destination.accountId !== input.accountId
                || !await canSubmitDestinationInput(tx, input.accountId, destination.id, input.authentication)
                || !await mayInjectOtherFollowSourceInTx(tx, { ...input, source, destinationSessionId: destination.id })
                || await isDeliveryMutedInTx(tx, { accountId: input.accountId,
                    receiver: { kind: 'session', sessionId: destination.id }, candidate: { source,
                        ...(source.kind === 'execution_run' && 'sessionId' in source ? { senderSessionId: source.sessionId } : {}) } }) === null) continue;
            routes.push({ destinationSessionId: destination.id, relation: 'follower', attachedAt: edge.attachedAt.getTime(), policy,
                ...('revision' in original ? { expectedRevision: edge.deliveredWorkflowRunRevision ?? 0 }
                    : { expectedTerminalEventId: edge.deliveredExecutionRunTerminalEventId }) });
        }
        const personal = await readAccountRunFollowDeliveryInTx(tx, { ...input, ...occurrence });
        return SessionFollowRunOccurrenceRoutesResponseV1Schema.parse({ ok: true, v: 1, original, event, routes,
            ...(personal ? { personal: { policy: personal.policy, alreadyRepresented: personal.represented } } : {}) });
    });
}

export type SessionFollowAcknowledgeRejection =
    | "edge_not_found"
    | "session_archived"
    | "stale_publisher_generation"
    | "stale_expected_frontier"
    | "stale_terminal_turn"
    | "invalid_consumed_frontier"
    | "provider_acceptance_unverified"
    | "source_forbidden";

export type SessionFollowAcknowledgeResult =
    | Readonly<{ ok: true; delivered: SessionFollowFrontierV1 }>
    | Readonly<{ ok: false; rejection: SessionFollowAcknowledgeRejection }>;

/** Input admission retains current ordinary/manager reasons beside one public original. */
export async function admitSessionFollowRelationsForInputInTx(tx: Tx, input: Readonly<{
    accountId: string; destinationSessionId: string;
    delivery: NonNullable<SessionPendingEnqueueByMachineRequestV1['followDeliveryV1']>;
    relations: NonNullable<SessionPendingEnqueueByMachineRequestV1['followRelations']>;
    executionRunFrontier?: ExecutionRunFollowFrontierWitness;
    scopedSourceInstallation?: Pick<GuestSourceKeyEdge, 'machineId' | 'installationId'> & Readonly<{ homeId: string }>;
    /** Only an immutable server-built Pending/Message receipt supplies this fact. */
    admittedOriginal?: true;
    /** Pending validates all other fences before retaining a suppressed original. */
    settleSuppressedOriginal?: true;
    readMuted?: ReturnType<typeof createDeliveryMuteReaderInTx>;
} & ({ sourceMachineId: string; authentication?: never } | { sourceMachineId?: never; authentication: SessionAccessAuthentication })>): Promise<readonly SessionFollowInputRelation[] | null> {
    if (!('sourceSessionId' in input.delivery.original)) {
        return admitRunFollowRelationsForInputInTx(tx, input);
    }
    const pair = { destinationSessionId: input.destinationSessionId, sourceSessionId: input.delivery.original.sourceSessionId };
    const source = await tx.session.findUnique({ where: { id: pair.sourceSessionId },
        select: { id: true, accountId: true, archivedAt: true, seq: true, agentStateVersion: true, encryptionMode: true } });
    if ('sourceTurn' in input.delivery.original && (!('event' in input.delivery)
        || !isDeepStrictEqual(input.delivery.event, resolveSessionFollowTurnEventV1(input.delivery.original.sourceTurn)))) return null;
    if (!source || source.archivedAt !== null
        || !await readSessionFollowOriginalOccurrenceFrontiersInTx(tx, { source, publication: null, occurrence: input.delivery.original,
            delivered: { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 0, turn: null } })) return null;
    if (input.authentication) {
        // Also decides the pair itself, as the branch below does for a computer.
        if (input.authentication.sessionRuntimePrincipal || !(await mayInjectSessionContextInTx(tx, {
            configuringAccountId: input.accountId, authentication: input.authentication, ...pair,
        })).ok) return null;
    } else {
        if (!(await evaluateCurrentSessionContextPairInTx(tx, pair)).ok) return null;
        const sourceTarget = source.accountId === input.accountId
            ? await readCurrentCommittedSessionInputMachineTargetInTx(tx, source.id) : null;
        const matchedSourceTarget = sourceTarget?.accountId === input.accountId && sourceTarget.machineId === input.sourceMachineId;
        if (input.scopedSourceInstallation) {
            if (!matchedSourceTarget || sourceTarget.homeId !== input.scopedSourceInstallation.homeId
                || sourceTarget.installationId !== input.scopedSourceInstallation.installationId) return null;
        } else if (!matchedSourceTarget) {
            const receiverTarget = await readCurrentCommittedSessionInputMachineTargetInTx(tx, pair.destinationSessionId);
            if (!(receiverTarget?.accountId === input.accountId && receiverTarget.machineId === input.sourceMachineId)) return null;
        }
    }
    const readMuted = input.readMuted ?? createDeliveryMuteReaderInTx(tx, { accountId: input.accountId,
        receiver: { kind: 'session', sessionId: pair.destinationSessionId } });
    if (!input.settleSuppressedOriginal && await readMuted({ senderSessionId: source.id,
        source: { kind: 'session', sessionId: source.id } }) !== false) return null;
    if (input.relations.length === 0) return [];
    const edges = await tx.sessionFollowEdge.findMany({ where: {
        ...pair, relation: { in: [...new Set(input.relations.map(witness => witness.relation))] },
    } });
    const edgesByRelation = new Map(edges.map(edge => [edge.relation, edge]));
    const relations: SessionFollowInputRelation[] = [];
    for (const relation of input.relations) {
        const edge = edgesByRelation.get(relation.relation);
        if (!edge || relation.relation === 'manager' && edge.attachedAt.getTime() !== relation.attachedAt) return null;
        if (input.scopedSourceInstallation && !readCurrentGuestSourceKey(edge.guestSourceKey, {
            ...pair, ...input.scopedSourceInstallation, relation: relation.relation, attachedAt: edge.attachedAt.getTime(),
        })) return null;
        if (!input.admittedOriginal && relation.relation === 'manager' && 'sourceTurn' in input.delivery.original
            && input.delivery.original.sourceTurn.status === 'completed'
            && !await isSettledManagedSessionTurnInTx(tx, source.id, input.delivery.original.sourceTurn.id)) continue;
        if (!resolveSessionFollowInputSelectedDelivery(input.delivery, [edge], [])) continue;
        relations.push(edge);
    }
    return relations;
}

/** Run originals use the same relation, disclosure and Pending acceptance owners, never a parent transcript cursor. */
async function admitRunFollowRelationsForInputInTx(tx: Tx, input: Readonly<{
    accountId: string; destinationSessionId: string; delivery: SessionFollowInputV1;
    relations: NonNullable<SessionPendingEnqueueByMachineRequestV1['followRelations']>;
    executionRunFrontier?: ExecutionRunFollowFrontierWitness;
    admittedOriginal?: true;
    settleSuppressedOriginal?: true;
    readMuted?: ReturnType<typeof createDeliveryMuteReaderInTx>;
    sourceMachineId?: string; authentication?: SessionAccessAuthentication;
}>): Promise<readonly SessionFollowInputRelation[] | null> {
    const original = input.delivery.original;
    if (!isRunFollowOriginalV1(original) || !('event' in input.delivery)) return null;
    if ('output' in original) return null;
    const source = original.source;
    const authentication = input.authentication ?? backgroundDeliveryAuthentication();
    const machineAdmission = source.kind === 'execution_run' && 'machineId' in source
        ? await readExecutionRunFollowMachineAdmissionInTx(tx, { ...input, machineId: source.machineId, authentication }) : null;
    const sourceReadable = source.kind === 'execution_run' && 'machineId' in source ? machineAdmission !== null
        : await canReadFollowSourceInTx(tx, { ...input, source, authentication });
    if (authentication.sessionRuntimePrincipal || !sourceReadable
        || !await mayInjectOtherFollowSourceInTx(tx, { ...input, source, authentication })) return null;
    const destination = await tx.session.findUnique({ where: { id: input.destinationSessionId },
        select: { accountId: true, archivedAt: true } });
    if (!destination || destination.accountId !== input.accountId || destination.archivedAt !== null) return null;
    if (input.sourceMachineId) {
        const receiver = await readCurrentCommittedSessionInputMachineTargetInTx(tx, input.destinationSessionId);
        const producer = source.kind === 'execution_run' && 'sessionId' in source
            ? await readCurrentCommittedSessionInputMachineTargetInTx(tx, source.sessionId)
            : machineAdmission ? { accountId: machineAdmission.custodianAccountId, machineId: machineAdmission.machineId } : undefined;
        if (![receiver, producer].some(target => target?.accountId === input.accountId
            && target.machineId === input.sourceMachineId)) return null;
    }
    const readMuted = input.readMuted ?? createDeliveryMuteReaderInTx(tx, { accountId: input.accountId,
        receiver: { kind: 'session', sessionId: input.destinationSessionId } });
    if (!input.settleSuppressedOriginal && await readMuted({
            source, ...(source.kind === 'execution_run' && 'sessionId' in source ? { senderSessionId: source.sessionId } : {}),
        }) !== false) return null;
    const acceptedKey = deriveSessionFollowOriginalOccurrenceKeyV1(original);
    const accepted = acceptedKey ? await tx.sessionMessage.findFirst({ where: { sessionId: input.destinationSessionId,
        acceptedFollowOriginalKey: acceptedKey }, select: { localId: true, seq: true } }) : null;
    const nativeAccepted = accepted?.localId ? await hasCanonicalFollowProviderInputAcceptanceInTx(tx, {
        destinationSessionId: input.destinationSessionId, localInputId: accepted.localId,
        userMessageSeq: accepted.seq, requireProviderAccepted: true,
    }) : false;
    if (!nativeAccepted && !input.admittedOriginal) {
        const occurrence = await readRunFollowOccurrenceInTx(tx, { source, original,
            executionRunFrontier: input.executionRunFrontier });
        if (!occurrence || !isDeepStrictEqual(occurrence.event, input.delivery.event)) return null;
    }
    const relations: SessionFollowInputRelation[] = [];
    for (const reason of input.relations) {
        if (!('source' in reason) || !isDeepStrictEqual(reason.source, source)) return null;
        const edge = await tx.sessionFollowEdge.findUnique({ where: { destinationSessionId_sourceKey_relation: {
            destinationSessionId: input.destinationSessionId, sourceKey: sourceKeyForSessionFollowSourceV1(source), relation: 'follower',
        } } });
        if (!edge || edge.attachedAt.getTime() !== reason.attachedAt
            || !isDeepStrictEqual(sourceForSessionFollowEdgeV1(edge), source)) {
            if (input.admittedOriginal) continue;
            return null;
        }
        const policy = readStoredPolicy(edge.policyJson);
        if (!policy || !resolveFollowDeliveryV1({ policies: [policy], event: input.delivery.event }).selected) {
            if (input.admittedOriginal) continue;
            return null;
        }
        if (!input.admittedOriginal
            && !isSessionFollowInputDeliveryAllowed(input.delivery.delivery,
                resolveSessionFollowInputSelectedDelivery(input.delivery, [edge], []))) return null;
        if (!nativeAccepted && ('expectedRevision' in reason
            ? edge.deliveredWorkflowRunRevision !== reason.expectedRevision
            : edge.deliveredExecutionRunTerminalEventId !== reason.expectedTerminalEventId)) return null;
        relations.push(edge);
    }
    return relations.length || input.admittedOriginal ? relations : null;
}

/** Exact Pending→Message custody settles all admitted reasons without publishing private witnesses. */
export async function acknowledgeAdmittedSessionFollowInputInTx(tx: Tx, input: Readonly<{
    principal: SessionFollowRuntimePrincipalV1;
    request: Extract<SessionFollowAcknowledgeRequestV1, { localInputId: string }>;
}>): Promise<SessionFollowAcknowledgeResult> {
    const request = input.request;
    const accountId = input.principal.kind === 'destination_runtime'
        ? input.principal.destinationRuntimeAccountId : input.principal.accountId;
    const readCurrentCustody = async () => {
        const destination = await loadSession(tx, request.destinationSessionId);
        if (!destination || destination.accountId !== accountId || destination.archivedAt !== null) return { ok: false as const, rejection: 'source_forbidden' as const };
        if (destination.publisherGeneration.toString() !== request.expectedPublisherGeneration) return { ok: false as const, rejection: 'stale_publisher_generation' as const };
        const custody = await readAdmittedSessionFollowInputInTx(tx, { principal: input.principal, accountId,
            destinationSessionId: destination.id, ...('sourceSessionId' in request ? { sourceSessionId: request.sourceSessionId } : {}), localInputId: request.localInputId });
        if (!custody) return { ok: false as const, rejection: 'source_forbidden' as const };
        const represented = sessionFollowInputFrontiers(custody.delivery);
        if ('original' in request ? !isDeepStrictEqual(request.original, custody.delivery.original)
            : !isSessionFollowFrontierEqualV1(request.expected, represented.expected)
            || !isSessionFollowFrontierEqualV1(request.observed, represented.observed)
            || !isSessionFollowFrontierEqualV1(request.consumed, represented.observed)) return { ok: false as const, rejection: 'invalid_consumed_frontier' as const };
        if (request.acceptance.localInputId !== request.localInputId
            || !await hasCanonicalFollowProviderInputAcceptanceInTx(tx, { destinationSessionId: destination.id,
                localInputId: request.localInputId, userMessageSeq: request.acceptance.userMessageSeq,
                requireProviderAccepted: true })) return { ok: false as const, rejection: 'provider_acceptance_unverified' as const };
        return { ok: true as const, destination, custody, represented };
    };
    let admission = await readCurrentCustody();
    if (!admission.ok) return admission;
    if (admission.custody.admissions.length > 0 || 'sourceSessionId' in admission.custody.delivery.original
        && admission.custody.relations.length > 0) {
        // Accepted progress publishes the destination Session. Admit its complete
        // audience and resource before KV/edge writes or terminal Account locks.
        await acquireSessionAccountCursorLocksInTx(tx, [admission.destination.id], [accountId]);
        admission = await readCurrentCustody();
        if (!admission.ok) return admission;
    }
    const { custody, represented } = admission;
    const settled = await settleSessionFollowInputReasonsInTx(tx, { progresses: custody.admissions.map(row => row.progress),
        relations: custody.relations, observed: represented.observed, delivery: custody.delivery,
        ...('source' in custody ? { source: custody.source } : {}) });
    if (!settled) return { ok: false, rejection: 'stale_expected_frontier' };
    // Rule progress already publishes through its KV owner. Manager/explicit
    // progress must wake that same receiver recovery after an unconfirmed
    // middle admission, even if no new source notification will arrive.
    if ('sourceSessionId' in custody.delivery.original && settled.relationProgressAdvanced)
        await invalidateSessionFollowDestinationsInTx(tx, [admission.destination.id]);
    return { ok: true, delivered: represented.observed };
}

/**
 * Advances one edge's delivered frontier after the canonical provider-input
 * outcome reported acceptance.
 *
 * This is consumption progress, not exactly-once delivery proof. The write is a
 * compare-and-set over the complete expected stored tuple and the
 * destination's exact publisher generation, so a reordered or
 * duplicated acknowledgment can never regress or overwrite newer progress. The
 * three numeric components must be monotone from the expected tuple and no
 * greater than either the exact observed tuple or the current canonical source
 * values. An original prefix may retain the already-delivered turn while its
 * terminal outcome remains pending. Turns are identities, so the observed
 * turn must still equal the current source turn before any progress commits.
 */
export async function acknowledgeSessionFollowFrontierInTx(tx: Tx, input: Readonly<{
    principal: SessionFollowRuntimePrincipalV1;
    destinationSessionId: string;
    sourceSessionId: string;
    relation?: 'follower' | 'manager' | 'rule';
    attachedAt?: number;
    expectedPublisherGeneration: bigint;
    policy?: FollowPolicyV1;
    effectiveDelivery?: SessionFollowSelectedDeliveryV1;
    presence?: SessionFollowStalledOccurrenceV1;
    expected: SessionFollowFrontierV1;
    observed: SessionFollowFrontierV1;
    consumed: SessionFollowFrontierV1;
    acceptance: SessionFollowAcknowledgeRequestV1['acceptance'];
}>): Promise<SessionFollowAcknowledgeResult> {
    if (
        input.principal.kind === "ephemeral_session_runner"
        && !await verifyCurrentMaterializedRunnerPrincipalInTx(tx, input.principal)
    ) return { ok: false, rejection: "source_forbidden" };
    const destinationRuntimeAccountId = input.principal.kind === "destination_runtime"
        ? input.principal.destinationRuntimeAccountId
        : input.principal.accountId;
    const authentication = await resolveSessionFollowRuntimePrincipalAuthenticationInTx(tx, input.principal);
    const acceptance = input.acceptance;
    if (!acceptance) {
        return { ok: false, rejection: "provider_acceptance_unverified" };
    }
    switch (acceptance.kind) {
        case "context_only_wake":
            if (typeof acceptance.eventLocalId !== "string" || acceptance.eventLocalId.trim().length === 0) {
                return { ok: false, rejection: "provider_acceptance_unverified" };
            }
            break;
        case "admitted_input":
            if (
                typeof acceptance.localInputId !== "string"
                || acceptance.localInputId.trim().length === 0
                || !(acceptance.userMessageSeq === null
                    || Number.isSafeInteger(acceptance.userMessageSeq) && acceptance.userMessageSeq >= 0)
            ) {
                return { ok: false, rejection: "provider_acceptance_unverified" };
            }
            break;
        default:
            return { ok: false, rejection: "provider_acceptance_unverified" };
    }
    const rule = input.relation === 'rule' ? (await readStalledSessionFollowRulesInTx(tx, {
        accountId: destinationRuntimeAccountId, destinationSessionId: input.destinationSessionId,
        sourceSessionId: input.sourceSessionId,
    }))[0] : null;
    const edge = input.relation === 'rule' ? null : readSessionEdge(await tx.sessionFollowEdge.findUnique({
        where: {
            destinationSessionId_sourceSessionId_relation: {
                destinationSessionId: input.destinationSessionId,
                sourceSessionId: input.sourceSessionId,
                relation: input.relation ?? 'follower',
            },
        },
        select: EDGE_SELECT,
    }));
    if (!edge && !rule) return { ok: false, rejection: "edge_not_found" };
    const policy = FollowPolicyV1Schema.safeParse(input.policy);
    if (edge ? !policy.success || !isFollowPolicyEqualV1(edge.policy, policy.data)
        : rule!.observation.effectiveDelivery !== input.effectiveDelivery || !isDeepStrictEqual(rule!.observation.presence, input.presence)) {
        return { ok: false, rejection: 'stale_expected_frontier' };
    }
    if (edge?.relation === 'manager' && edge.attachedAt.getTime() !== input.attachedAt) {
        return { ok: false, rejection: 'stale_expected_frontier' };
    }
    const stored = edge ? readStoredSessionFollowFrontier(edge) : rule!.observation.delivered;
    if (!isSessionFollowFrontierEqualV1(stored, input.expected)) {
        return { ok: false, rejection: "stale_expected_frontier" };
    }

    const destination = await loadSession(tx, input.destinationSessionId);
    const source = await loadSession(tx, input.sourceSessionId);
    if (!destination || !source) return { ok: false, rejection: "edge_not_found" };
    if (destination.accountId !== destinationRuntimeAccountId
        || !await isActingAccountActive(tx, destinationRuntimeAccountId)
        || !await canSubmitDestinationInput(
            tx,
            destinationRuntimeAccountId,
            destination.id,
            authentication,
        )
        || !(await assertSessionFollowSourceReadInTx(tx, {
            principal: input.principal,
            sourceSessionId: input.sourceSessionId,
            edge: { sourceSessionId: input.sourceSessionId, destinationSessionId: input.destinationSessionId },
        })).ok) return { ok: false, rejection: "source_forbidden" };
    if (destination.archivedAt !== null || source.archivedAt !== null) {
        return { ok: false, rejection: "session_archived" };
    }
    if (destination.publisherGeneration !== input.expectedPublisherGeneration) {
        return { ok: false, rejection: "stale_publisher_generation" };
    }

    let hasCanonicalAcceptance: boolean;
    if (acceptance.kind === "context_only_wake") {
        let expectedEventLocalId: string;
        try {
            expectedEventLocalId = deriveSessionFollowWakeEventLocalIdV1({
                destinationSessionId: destination.id,
                publisherGeneration: destination.publisherGeneration.toString(),
                observations: acceptance.observations,
            });
        } catch {
            return { ok: false, rejection: "provider_acceptance_unverified" };
        }
        const acceptedObservation = acceptance.observations.find(
            (observation) => observation.sourceSessionId === input.sourceSessionId
                && (observation.relation ?? 'follower') === (input.relation ?? 'follower'),
        );
        if (
            expectedEventLocalId !== acceptance.eventLocalId
            || !acceptedObservation
            || acceptedObservation.attachedAt !== input.attachedAt
            || (input.relation === 'rule' ? acceptedObservation.relation !== 'rule'
                || acceptedObservation.effectiveDelivery !== input.effectiveDelivery
                || !isDeepStrictEqual(acceptedObservation.presence, input.presence)
                : acceptedObservation.relation === 'rule' || !policy.success
                    || !isFollowPolicyEqualV1(acceptedObservation.policy, policy.data))
            || !isSessionFollowFrontierEqualV1(acceptedObservation.expected, input.expected)
            || !isSessionFollowFrontierEqualV1(acceptedObservation.consumed, input.consumed)
        ) {
            return { ok: false, rejection: "provider_acceptance_unverified" };
        }
        if (rule ? rule.observation.effectiveDelivery !== 'wake' : !policyAllowsFollowWake(edge!.policy)) {
            // A stronger route for this exact source may cover a quiet route.
            // Its ACK may have committed first: current attachment/policy and
            // the accepted represented prefix remain the proof, not its old cursor.
            let covered = false;
            for (const represented of acceptance.observations) {
                if (represented.sourceSessionId !== input.sourceSessionId) continue;
                if (represented.relation === 'rule') {
                    const stronger = (await readStalledSessionFollowRulesInTx(tx, { accountId: destinationRuntimeAccountId,
                        destinationSessionId: destination.id, sourceSessionId: input.sourceSessionId, includeRepresented: true }))[0];
                    if (stronger?.observation.effectiveDelivery === 'wake' && represented.effectiveDelivery === 'wake'
                        && isDeepStrictEqual(stronger.observation.presence, represented.presence)
                        && represented.consumed.transcriptSeq >= input.consumed.transcriptSeq
                        && represented.consumed.readyEventSeq >= input.consumed.readyEventSeq
                        && represented.consumed.agentStateVersion >= input.consumed.agentStateVersion
                        && isSessionFollowTurnEqualV1(represented.consumed.turn, input.consumed.turn)) {
                        covered = true;
                        break;
                    }
                    continue;
                }
                if (!policyAllowsFollowWake(represented.policy)) continue;
                const stronger = readSessionEdge(await tx.sessionFollowEdge.findUnique({
                    where: { destinationSessionId_sourceSessionId_relation: {
                        destinationSessionId: destination.id, sourceSessionId: input.sourceSessionId, relation: represented.relation,
                    } }, select: EDGE_SELECT,
                }));
                const current = readCurrentSourceSessionFollowFrontier(source);
                if (!stronger || !isFollowPolicyEqualV1(stronger.policy, represented.policy)
                    || (stronger.relation === 'manager' ? stronger.attachedAt.getTime() : undefined) !== represented.attachedAt
                    || represented.consumed.transcriptSeq < input.consumed.transcriptSeq
                    || represented.consumed.readyEventSeq < input.consumed.readyEventSeq
                    || represented.consumed.agentStateVersion < input.consumed.agentStateVersion
                    || !isSessionFollowConsumptionWithinCurrentV1({ expected: represented.expected,
                        observed: current, consumed: represented.consumed, current })) continue;
                covered = true;
                break;
            }
            if (!covered) {
                return { ok: false, rejection: "provider_acceptance_unverified" };
            }
        }
        hasCanonicalAcceptance = await hasCanonicalFollowWakeEventAcceptanceInTx(tx, {
            destinationSessionId: input.destinationSessionId,
            eventLocalId: acceptance.eventLocalId,
        });
    } else {
        hasCanonicalAcceptance = await hasCanonicalFollowProviderInputAcceptanceInTx(tx, {
            destinationSessionId: input.destinationSessionId,
            localInputId: acceptance.localInputId,
            userMessageSeq: acceptance.userMessageSeq,
        });
    }
    if (!hasCanonicalAcceptance) {
        return { ok: false, rejection: "provider_acceptance_unverified" };
    }

    const current = readCurrentSourceSessionFollowFrontier(source);
    if (!isSessionFollowConsumptionWithinCurrentV1({
        expected: input.expected,
        observed: input.observed,
        consumed: input.consumed,
        current,
    })) {
        return { ok: false, rejection: "invalid_consumed_frontier" };
    }
    if (!isSessionFollowTurnEqualV1(current.turn, input.observed.turn)) {
        return { ok: false, rejection: "stale_terminal_turn" };
    }

    if (rule) {
        if (!input.presence || !isSessionFollowStalledOccurrenceCurrentV1(input.presence, {
            ...source, activeAt: source.lastActiveAt.getTime(),
        })) return { ok: false, rejection: 'stale_terminal_turn' };
        await acknowledgeStalledSessionFollowRulesInTx(tx, rule.progress, input.consumed);
        return { ok: true, delivered: input.consumed };
    }

    const frontierWhere = writeSessionFollowFrontierColumns(input.expected);
    const written = await tx.sessionFollowEdge.updateMany({
        where: { destinationSessionId: input.destinationSessionId, sourceSessionId: input.sourceSessionId,
            relation: edge!.relation, policyJson: edge!.policyJson,
            ...(edge!.relation === 'manager' ? { attachedAt: edge!.attachedAt } : {}), ...frontierWhere },
        data: writeSessionFollowFrontierColumns(input.consumed),
    });
    if (written.count === 0) return { ok: false, rejection: "stale_expected_frontier" };
    return { ok: true, delivered: input.consumed };
}

/**
 * Reseed adapter consumed by the canonical Session archive/restore owner.
 *
 * Archiving either endpoint keeps the edge and makes it derived-dormant, so
 * this performs no write. When a Session becomes unarchived and its partner is
 * also unarchived, every delivered component is reseeded to the source's
 * then-current frontier in the same transaction, so updates accumulated while
 * archived are intentionally skipped rather than replayed.
 */
export async function reseedRestoredSessionFollowEdgesInTx(tx: Tx, input: Readonly<{
    sessionId: string;
    archived: boolean;
}>): Promise<number> {
    if (input.archived) return 0;
    const edges = await tx.sessionFollowEdge.findMany({
        where: {
            OR: [{ sourceSessionId: input.sessionId }, { destinationSessionId: input.sessionId }],
            relation: 'follower',
            sourceSessionId: { not: null },
        },
        select: { sourceSessionId: true, destinationSessionId: true },
    });

    if (edges.length === 0) return 0;
    const sessionIds = [...new Set(edges.flatMap(edge => edge.sourceSessionId === null
        ? [edge.destinationSessionId] : [edge.sourceSessionId, edge.destinationSessionId]))];
    const frontiers = new Map<string, ReturnType<typeof writeSessionFollowFrontierColumns>>();
    for (const ids of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const sessions = await tx.session.findMany({ where: { id: { in: [...ids] }, archivedAt: null },
            select: withSessionContentSelect({ id: true, ...SESSION_FOLLOW_SOURCE_FRONTIER_SELECT }) }).then(decodeSessionStoredContent);
        for (const session of sessions) {
            frontiers.set(session.id, writeSessionFollowFrontierColumns(readCurrentSourceSessionFollowFrontier(session)));
        }
    }
    const updates = edges.flatMap(({ sourceSessionId, destinationSessionId }) => {
        const frontier = sourceSessionId === null ? undefined : frontiers.get(sourceSessionId);
        return sourceSessionId !== null && frontier && frontiers.has(destinationSessionId)
            ? [{ sourceSessionId, destinationSessionId, frontier }] : [];
    });
    const { sql, identifier } = storageSql();
    const postgres = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres';
    const source = identifier('sourceSessionId');
    const destination = identifier('destinationSessionId');
    // Both endpoints are scoped to this restore. CASE preserves the canonical
    // per-source projection while writing different frontiers in one statement.
    for (const batch of portableQueryChunks({ values: updates, bindingsPerValue: 12 })) {
        const bySource = new Map(batch.map(update => [update.sourceSessionId, update.frontier]));
        const columnValue = (column: keyof typeof batch[number]['frontier'], pgType: 'integer' | '"SessionFollowDeliveredTurnStatus"' | 'text') => {
            const value = sql.sql`CASE ${source}
                ${sql.join([...bySource].map(([id, frontier]) => sql.sql`WHEN ${id} THEN ${frontier[column]}`), ' ')} END`;
            return postgres ? sql.sql`CAST(${value} AS ${sql.raw(pgType)})` : value;
        };
        await tx.$executeRaw(sql.sql`UPDATE ${identifier('SessionFollowEdge')} SET
            ${identifier('deliveredTranscriptSeq')} = ${columnValue('deliveredTranscriptSeq', 'integer')},
            ${identifier('deliveredReadyEventSeq')} = ${columnValue('deliveredReadyEventSeq', 'integer')},
            ${identifier('deliveredAgentStateVersion')} = ${columnValue('deliveredAgentStateVersion', 'integer')},
            ${identifier('deliveredTurnId')} = ${columnValue('deliveredTurnId', 'text')},
            ${identifier('deliveredTurnStatus')} = ${columnValue('deliveredTurnStatus', '"SessionFollowDeliveredTurnStatus"')}
            WHERE ${identifier('relation')} = 'follower' AND (${sql.join(batch.map(update =>
                sql.sql`(${source} = ${update.sourceSessionId} AND ${destination} = ${update.destinationSessionId})`), ' OR ')})`);
    }
    return updates.length;
}

/**
 * Re-evaluates each Follow edge touching a Session whose effective audience or
 * access just changed. The complete current pair decision catches source-access
 * loss by any destination audience member as well as destination broadening;
 * it preserves an edge when the final post-mutation pair remains safe.
 * Restoring access does not
 * recreate the edge: the user follows again explicitly, seeded to current, so
 * content accumulated while unauthorized is never silently disclosed.
 */
export async function removeUnsafeSessionFollowEdgesForAccessChangeInTx(tx: Tx, input: Readonly<{
    sessionId: string;
}>): Promise<number> {
    const { followers } = await readUnsafeSessionFollowAccessEdgesInTx(tx, [input.sessionId], 'follower');
    return removeUnsafeSessionFollowEdgesInTx(tx, followers);
}

export async function removeUnsafeSessionFollowEdgesInTx(tx: Tx, unsafeEdges: readonly SessionFollowAccessEdge[]): Promise<number> {
    if (unsafeEdges.length === 0) return 0;

    let removed = 0;
    const invalidatedDestinationSessionIds = new Set<string>();
    for (const chunk of portableQueryChunks({ values: unsafeEdges, bindingsPerValue: 2, fixedBindings: 1 })) {
        const deleted = await tx.sessionFollowEdge.deleteMany({
            where: {
                relation: 'follower',
                OR: chunk.map((edge) => ({
                    destinationSessionId: edge.destinationSessionId,
                    sourceSessionId: edge.sourceSessionId,
                })),
            },
        });
        removed += deleted.count;
        if (deleted.count > 0) {
            for (const edge of chunk) invalidatedDestinationSessionIds.add(edge.destinationSessionId);
        }
    }
    await invalidateSessionFollowDestinationsInTx(tx, invalidatedDestinationSessionIds);
    return removed;
}
