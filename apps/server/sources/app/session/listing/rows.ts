import { projectSessionRuntimeIssueForRecipientV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { isSessionTranscriptKeptOutsideHomeV1 } from "@happier-dev/protocol/sessions/external/operationV1";
import { isServerFeatureEnabledForHome, type HomeConfigSource } from "@/app/features/catalog/serverFeatureGate";
import type { Prisma } from "@prisma/client";
import { readRetainedCommittedSessionInputMachineTarget, readSessionPlacementLifecycleReason } from "@/app/session/messages/sessionInputAdmission";
import { getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';
import { SessionAwarenessOriginV1Schema } from '@happier-dev/protocol/sessions/awareness/projectionV1';
import { parseSessionRuntimeActivityProjectionFields } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import { projectLegacyViewerLastViewedSessionSeqV1, projectLegacyViewerUnreadSinceV1 } from '@happier-dev/protocol/sessions';
import { type V2SessionRecord, type V2SessionListRow as V2SessionListDescriptor } from '@happier-dev/protocol/sessions/control/contract';

import {
    createSessionRollbackEligibleTurnsSelect,
    readSessionTurnRollbackEligibleStarts,
} from "@/app/session/turns/sessionRollbackEligibilityProjection";
import {
    filterSessionTranscriptPublicationSequenceFacts,
    isSessionTranscriptShareable,
    projectSessionTranscriptPublicationPreview,
    resolveSessionTranscriptPublicationRecencyMs,
    SESSION_TRANSCRIPT_PUBLICATION_SELECT,
} from "@/app/session/sessionTranscriptPublicationPolicy";
import {
    projectSessionMetadataForRecipient,
    projectSessionMetadataDocumentDescriptorForRecipient,
    requiresSessionMetadataOwnerAccountMode,
    type SessionMetadataOwnerAccountMode,
    type SessionMetadataRecipientAuthority,
} from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { projectPendingActivationFailureDetailsForRecipient } from "@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1";
import { mapPendingActivationAuthorization, mapPendingActivationFailureDetails } from "@/app/session/pending/pendingActivationAuthorization";
import { projectViewerSessionDataKey } from "@/app/session/encryption/sessionDataKeyEnvelopePersistence";
import {
    QUIET_SESSION_PERSONAL_DISCUSSION_FACTS,
    type SessionPersonalDiscussionFacts,
} from "@/app/session/personal/discussionFacts";
import { createSessionPersonalProjectionSelect, createSessionProjectionWithoutViewerSelect, projectSessionViewer, type SessionPendingFromOthersFact } from "@/app/session/personal/projection";
import type { SessionRuleReadStates } from "@/app/session/personal/readState";
import type { SessionAutoFollowPreferencesV1 } from "@happier-dev/protocol/sessions/follow/accountFollow";
import type { AccountRecipientEnvelopeReadinessReadScope } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import {
    projectEffectiveSessionAccess,
    projectSessionEffectiveAccessV1,
    type EffectiveSessionAccess,
    type SessionAccessProjectionContext,
} from "@/app/session/access/sessionAccess";
import {
    ACCOUNT_DISPLAY_PROFILE_SELECT,
    projectAccountDisplayProfileV1,
} from "@/app/account/profile/accountDisplayProfile";
import { parseStoredSessionRuntimeIssue } from "@/app/session/turns/parseSessionTurnState";
export { parseStoredSessionRuntimeIssue } from "@/app/session/turns/parseSessionTurnState";

let resolvedSessionAwarenessOriginSchema: typeof SessionAwarenessOriginV1Schema | undefined;

function unwrapLazyZodSchema<TSchema extends object>(schema: TSchema): TSchema {
    void (schema as { _zod?: unknown })._zod;
    return getResolvedLazyDefinitionValue(schema);
}

export function parseStoredSessionLatestTurnStatus(value: string | null | undefined): V2SessionRecord["latestTurnStatus"] {
    switch (value) {
        case "in_progress":
        case "waiting":
        case "completed":
        case "cancelled":
        case "failed":
            return value;
        default:
            return null;
    }
}

/** Stored creation origin is shared by initial creation and current row projections. */
export function projectStoredSessionOrigin(row: Readonly<{
    originKind: string;
    originRunId: string | null;
    originDiscussionId?: string | null;
    originDiscussionParticipantSlotId?: string | null;
}>): V2SessionRecord["origin"] {
    const hasDiscussionParticipant = Boolean(row.originDiscussionId && row.originDiscussionParticipantSlotId);
    if (row.originKind === "none" && !row.originRunId && !hasDiscussionParticipant) {
        return { kind: "none" };
    }
    const schema = resolvedSessionAwarenessOriginSchema ??= unwrapLazyZodSchema(SessionAwarenessOriginV1Schema);
    const origin = schema.safeParse({
        kind: row.originKind,
        ...(row.originRunId ? { runId: row.originRunId } : {}),
        ...(hasDiscussionParticipant ? { discussionParticipant: {
            discussionId: row.originDiscussionId, participantSlotId: row.originDiscussionParticipantSlotId,
        } } : {}),
    });
    return origin.success ? origin.data : undefined;
}

function isTerminalTurnStatus(status: V2SessionRecord["latestTurnStatus"]): boolean {
    return status === "completed" || status === "cancelled" || status === "failed" || status === "waiting";
}

const V2_SESSION_LIST_ROW_BASE_SELECT = {
    id: true,
    originKind: true,
    originRunId: true,
    originDiscussionId: true,
    originDiscussionParticipantSlotId: true,
    workDepth: true,
    ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
    accountId: true,
    createdAt: true,
    updatedAt: true,
    meaningfulActivityAt: true,
    archivedAt: true,
    cloudCopyLeftAt: true,
    encryptionMode: true,
    metadata: true,
    metadataVersion: true,
    metadataLayoutVersion: true,
    projectKey: true,
    workspaceId: true,
    botPausedAt: true,
    projectKeyNone: true,
    ownerMetadata: true,
    displayProjectionV1: true,
    agentState: true,
    agentStateVersion: true,
    pendingPermissionRequestCount: true,
    pendingUserActionRequestCount: true,
    pendingRequestObservedAt: true,
    latestTurnId: true,
    latestTurnStatus: true,
    latestTurnStatusObservedAt: true,
    runtimeMachineTarget: true,
    lastRuntimeIssue: true,
    runtimeActivityState: true,
    runtimeActivityActiveCount: true,
    runtimeActivityScheduledWake: true,
    runtimeActivityObservedAt: true,
    runtimeActivityRevision: true,
    latestReadyEventSeq: true,
    latestReadyEventAt: true,
    turns: createSessionRollbackEligibleTurnsSelect(),
    thinking: true,
    thinkingAt: true,
    pendingCount: true,
    pendingBlockedCount: true,
    pendingVersion: true,
    pendingActivationRequestId: true,
    pendingActivationRequestedAt: true,
    pendingActivationStatus: true,
    pendingActivationFailureCode: true,
    pendingActivationManagedTarget: true,
    responsibleAccountId: true,
    responsibleAccount: { select: ACCOUNT_DISPLAY_PROFILE_SELECT },
    active: true,
    lastActiveAt: true,
} as const satisfies Prisma.SessionSelect;

const {
    turns: _ownerSelectTurns,
    ...V2_SESSION_OWNER_ROW_SELECT
} = V2_SESSION_LIST_ROW_BASE_SELECT;

const {
    metadata: _compactMetadata,
    ownerMetadata: _compactOwnerMetadata,
    agentState: _compactAgentState,
    ...V2_SESSION_LIST_SCALAR_SELECT
} = V2_SESSION_LIST_ROW_BASE_SELECT;

const {
    turns: _legacySelectTurns,
    runtimeMachineTarget: _legacySelectRuntimeMachineTarget,
    responsibleAccountId: _legacySelectResponsibleAccountId,
    responsibleAccount: _legacySelectResponsibleAccount,
    pendingActivationRequestId: _legacySelectPendingActivationRequestId,
    pendingActivationRequestedAt: _legacySelectPendingActivationRequestedAt,
    pendingActivationStatus: _legacySelectPendingActivationStatus,
    pendingActivationFailureCode: _legacySelectPendingActivationFailureCode,
    pendingActivationManagedTarget: _legacySelectPendingActivationManagedTarget,
    ...V2_SESSION_LIST_ROW_LEGACY_SELECT
} = V2_SESSION_LIST_ROW_BASE_SELECT;

export const SESSION_LIST_PROJECTION_FALLBACK_COLUMNS: readonly string[] =
    Object.keys(V2_SESSION_LIST_ROW_BASE_SELECT).filter(
        (column) => !(column in V2_SESSION_LIST_ROW_LEGACY_SELECT),
    );

const SESSION_LIST_PROJECTION_FALLBACK_COLUMN_SET = new Set(SESSION_LIST_PROJECTION_FALLBACK_COLUMNS);

type SessionListProjectionFallbackColumn = Exclude<
    keyof typeof V2_SESSION_LIST_ROW_BASE_SELECT,
    keyof typeof V2_SESSION_LIST_ROW_LEGACY_SELECT
>;

export function omitSessionListProjectionFallbackColumns<T extends Prisma.SessionSelect>(select: T): Omit<T, SessionListProjectionFallbackColumn> {
    return Object.fromEntries(
        Object.entries(select).filter(([column]) => !SESSION_LIST_PROJECTION_FALLBACK_COLUMN_SET.has(column)),
    ) as Omit<T, SessionListProjectionFallbackColumn>;
}

export type V2SessionListRow = Prisma.SessionGetPayload<{
    select: ReturnType<typeof createV2SessionListRowSelect>;
}>;

export type V2SessionOwnerRow = Prisma.SessionGetPayload<{
    select: ReturnType<typeof createV2SessionOwnerRowSelect>;
}>;

type V2SessionListLegacyRow = Prisma.SessionGetPayload<{
    select: ReturnType<typeof createV2SessionListLegacyRowSelect>;
}>;

export type V2SessionListRowCompat = (V2SessionListRow | V2SessionListLegacyRow) & SessionPendingFromOthersFact;
export type V2SessionCompactListRow = Prisma.SessionGetPayload<{
    select: ReturnType<typeof createV2SessionCompactListRowSelect>;
}>;
type V2SessionDetailWithoutViewer = Prisma.SessionGetPayload<{
    select: Omit<ReturnType<typeof createV2SessionDetailWithoutViewerSelect>, SessionListProjectionFallbackColumn>;
}>;
type V2SessionDetailRow = V2SessionListRowCompat | V2SessionOwnerRow | V2SessionDetailWithoutViewer;
type V2SessionRowCompat = (V2SessionDetailRow | V2SessionCompactListRow) & SessionPendingFromOthersFact;

export function createV2SessionDetailWithoutViewerSelect(params: Readonly<{ userId: string }> & SessionAccessProjectionContext) {
    return {
        ...V2_SESSION_LIST_ROW_BASE_SELECT,
        ...createSessionProjectionWithoutViewerSelect(params.userId, params),
    } as const satisfies Prisma.SessionSelect;
}

export function createV2SessionListRowSelect(params: Readonly<{ userId: string }> & SessionAccessProjectionContext) {
    return {
        ...V2_SESSION_LIST_ROW_BASE_SELECT,
        ...createSessionPersonalProjectionSelect(params.userId, params),
    } as const satisfies Prisma.SessionSelect;
}

/** List inventory never selects full metadata or Agent-state documents. */
export function createV2SessionCompactListRowSelect(params: Readonly<{ userId: string }> & SessionAccessProjectionContext) {
    return {
        ...V2_SESSION_LIST_SCALAR_SELECT,
        ...createSessionPersonalProjectionSelect(params.userId, params),
    } as const satisfies Prisma.SessionSelect;
}

export function createV2SessionListLegacyRowSelect(params: Readonly<{ userId: string }> & SessionAccessProjectionContext) {
    return omitSessionListProjectionFallbackColumns(createV2SessionListRowSelect(params));
}

export function createV2SessionOwnerRowSelect(accountId: string) {
    return { ...V2_SESSION_OWNER_ROW_SELECT, ...createSessionPersonalProjectionSelect(accountId) };
}

export function getV2SessionListEffectiveActivityAt(row: Pick<V2SessionRowCompat, "createdAt" | "meaningfulActivityAt">): Date {
    return new Date(resolveSessionTranscriptPublicationRecencyMs({
        createdAt: row.createdAt,
        liveRecencyAt: row.meaningfulActivityAt,
    }, row));
}

function readNullableDateField(row: V2SessionRowCompat, field: keyof V2SessionRowCompat): Date | null {
    const value = row[field];
    return value instanceof Date ? value : null;
}

function readNullableNumberField(row: V2SessionRowCompat, field: keyof V2SessionRowCompat): number | null {
    const value = row[field];
    return typeof value === "number" ? value : null;
}

function readNullableStringField(row: V2SessionRowCompat, field: keyof V2SessionRowCompat): string | null {
    const value = row[field];
    return typeof value === "string" && value.length > 0 ? value : null;
}

function readNullableTimestampField(row: V2SessionRowCompat, field: keyof V2SessionRowCompat): number | null {
    const value = row[field];
    if (typeof value === "bigint") return Number(value);
    return typeof value === "number" ? value : null;
}

function readNullableSequence(value: unknown): number | null {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function readSessionTranscriptAuthorityFields(row: Readonly<Partial<Pick<
    V2SessionListRow,
    "currentStorageState" | "acceptedThroughServerSeq" | "materializedThroughSourceAt"
    | "publishedThroughServerSeq" | "materializationPublicationId"
>>>): Partial<Pick<
    V2SessionRecord,
    | 'currentStorageState'
    | 'acceptedThroughServerSeq'
    | 'materializedThroughSourceAt'
    | 'publishedThroughServerSeq'
    | 'transcriptShareable'
>> {
    const currentStorageState = row.currentStorageState;
    if (
        currentStorageState !== 'machine_only'
        && currentStorageState !== 'server_partial'
        && currentStorageState !== 'snapshot_complete'
        && currentStorageState !== 'hosted'
        && currentStorageState !== 'legacy_external_unknown'
    ) {
        return {};
    }
    const materializedThroughSourceAt = readLatestTurnStatusObservedAt(row.materializedThroughSourceAt);
    return {
        currentStorageState,
        acceptedThroughServerSeq: readNullableSequence(row.acceptedThroughServerSeq),
        materializedThroughSourceAt: Number.isSafeInteger(materializedThroughSourceAt)
            && (materializedThroughSourceAt ?? -1) >= 0
            ? materializedThroughSourceAt
            : null,
        publishedThroughServerSeq: readNullableSequence(row.publishedThroughServerSeq),
        transcriptShareable: isSessionTranscriptShareable(row),
    };
}

export async function readSessionResponsibilitySupporterDecision(
    rows: readonly V2SessionRowCompat[],
    source?: HomeConfigSource,
): Promise<boolean> {
    return rows.some((row) => "responsibleAccount" in row && row.responsibleAccount?.supporterRing === true)
        && await isServerFeatureEnabledForHome("supporter", source);
}

function readSessionResponsibilityProjection(
    row: V2SessionRowCompat,
    supporterEnabled: boolean,
): Partial<Pick<V2SessionRecord, "responsibleAccountId" | "responsibleAccount">> {
    if (!("responsibleAccountId" in row)) return {};
    const value = row.responsibleAccountId;
    const responsibleAccountId = typeof value === "string" && value.length > 0 ? value : null;
    if (responsibleAccountId === null) return { responsibleAccountId: null, responsibleAccount: null };
    const relation = "responsibleAccount" in row ? (row as { responsibleAccount?: { id: string; name: string | null; firstName: string | null; lastName: string | null; username: string | null; avatar: unknown } | null }).responsibleAccount : undefined;
    if (!relation || relation.id !== responsibleAccountId) {
        throw new Error("Current Session responsibility projection requires its matching Account summary");
    }
    const profile = projectAccountDisplayProfileV1(relation, supporterEnabled);
    return {
        responsibleAccountId,
        responsibleAccount: { kind: "account" as const, accountId: relation.id, ...profile },
    };
}

function readBooleanField(row: V2SessionRowCompat, field: keyof V2SessionRowCompat): boolean {
    return row[field] === true;
}

function readRuntimeActivityInteger(value: unknown): number | null {
    if (typeof value === "bigint") {
        const numberValue = Number(value);
        return Number.isSafeInteger(numberValue) && numberValue >= 0 ? numberValue : null;
    }
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readRuntimeActivityProjection(row: V2SessionRowCompat): Partial<Pick<V2SessionRecord,
    'runtimeActivityState' | 'runtimeActivityActiveCount' | 'runtimeActivityScheduledWake' | 'runtimeActivityObservedAt' | 'runtimeActivityRevision'>> {
    const parsed = parseSessionRuntimeActivityProjectionFields({
        runtimeActivityState: row.runtimeActivityState,
        runtimeActivityActiveCount: readRuntimeActivityInteger(row.runtimeActivityActiveCount),
        runtimeActivityScheduledWake: row.runtimeActivityScheduledWake ?? undefined,
        runtimeActivityObservedAt: row.runtimeActivityObservedAt === null
            ? null
            : readRuntimeActivityInteger(row.runtimeActivityObservedAt),
        runtimeActivityRevision: readRuntimeActivityInteger(row.runtimeActivityRevision),
        ...("runtimeActivitySourceClass" in row
            ? { runtimeActivitySourceClass: row.runtimeActivitySourceClass }
            : {}),
    });
    if (parsed.kind !== "valid") return {};
    return {
        runtimeActivityState: parsed.projection.state,
        runtimeActivityActiveCount: parsed.projection.activeCount,
        runtimeActivityScheduledWake: parsed.projection.scheduledWake,
        runtimeActivityObservedAt: parsed.projection.observedAt,
        runtimeActivityRevision: parsed.projection.revision,
    };
}

/** Released owner/direct presentation; effectiveAccess remains capability authority. */
export function projectSessionLegacyShare(params: Readonly<{
    receivesOwnerMetadata: boolean;
    share: V2SessionRecord["share"];
}>): Pick<V2SessionRecord, "share"> {
    return params.receivesOwnerMetadata ? { share: null } : params.share
        ? { share: { accessLevel: params.share.accessLevel, canApprovePermissions: params.share.canApprovePermissions } }
        : {};
}

type SessionRowMappingParams = Readonly<{
    row: V2SessionRowCompat;
    userId: string;
    supporterEnabled?: boolean;
    ownerAccountMode?: SessionMetadataOwnerAccountMode;
    ownerAccountModes?: ReadonlyMap<string, SessionMetadataOwnerAccountMode>;
    /**
     * Lane 05 conversation facts for this page, loaded once beside the owner
     * account modes. A Session without an entry genuinely has no discussion
     * relevance or unread for this viewer.
     */
    discussionFacts?: ReadonlyMap<string, SessionPersonalDiscussionFacts>;
    latestFailureSequences?: ReadonlyMap<string, number>;
    ruleReadStates?: ReadonlyMap<string, SessionRuleReadStates>;
    defaultFollowPreferences?: SessionAutoFollowPreferencesV1;
    hasOtherNamedCollaborator?: boolean;
    includeRuntimePlacement?: boolean;
    effectiveAccess?: EffectiveSessionAccess;
    recipientReadiness?: AccountRecipientEnvelopeReadinessReadScope;
    /**
     * Omit the viewer's personal Follow/read/attention/authorship projection. Set for a
     * verified Session-scoped runtime principal (exact access or the canonical managed-subtree
     * proof), which never receives its hosting Account's personal facts, and for a runtime
     * snapshot read, whose consumer reads only shared Session state.
     */
    omitViewer?: boolean;
    qualifiedTeamIds?: ReadonlySet<string>;
    accessMode?: "effective_access_v1" | "legacy_owner_or_direct";
    externalLinkedRuntimeBound?: boolean;
    now?: number;
}>;

function mapV2SessionRow<TProjection>(params: SessionRowMappingParams,
    projectMetadata: (recipient: SessionMetadataRecipientAuthority) => TProjection) {
    const { row, userId } = params;
    const encryptionMode: 'plain' | 'e2ee' = row.encryptionMode === 'plain' ? 'plain' : 'e2ee';
    const ownerAccountMode = params.ownerAccountModes?.get(row.accountId)
        ?? params.ownerAccountMode;
    const viewerShare = "grants" in row ? row.grants.find(grant => grant.principalKind === 'account') ?? null : null;
    const isOwner = row.accountId === userId;
    const receivesOwnerMetadata = isOwner
        && (params.effectiveAccess === undefined || params.effectiveAccess.level === "owner");
    const publicationProjection = projectSessionTranscriptPublicationPreview({
        seq: row.seq,
        latestReadyEventSeq: readNullableNumberField(row, "latestReadyEventSeq"),
        latestReadyEventAt: readNullableDateField(row, "latestReadyEventAt"),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        meaningfulActivityAt: row.meaningfulActivityAt,
        lastActiveAt: row.lastActiveAt,
    }, row);
    const externalLinkedRuntimeBound = receivesOwnerMetadata && params.externalLinkedRuntimeBound === true;
    const hasLiveFacts = publicationProjection.hasLiveFacts
        || externalLinkedRuntimeBound && isSessionTranscriptKeptOutsideHomeV1(row.currentStorageState, externalLinkedRuntimeBound);
    const lifecycleStateReason = hasLiveFacts && !row.active && "runtimeMachineTarget" in row
        ? readSessionPlacementLifecycleReason(row)
        : undefined;
    const placement = params.includeRuntimePlacement && "runtimeMachineTarget" in row
        ? readRetainedCommittedSessionInputMachineTarget(row)
        : undefined;
    const pendingRequestObservedAt = hasLiveFacts
        ? readNullableDateField(row, "pendingRequestObservedAt")
        : null;
    const latestTurnStatus = hasLiveFacts
        ? parseStoredSessionLatestTurnStatus(row.latestTurnStatus)
        : null;
    const latestTurnStatusObservedAt = hasLiveFacts
        ? readNullableTimestampField(row, "latestTurnStatusObservedAt")
        : null;
    const rawThinkingAt = hasLiveFacts
        ? readNullableDateField(row, "thinkingAt")?.getTime() ?? null
        : null;
    const thinking = hasLiveFacts
        && !isTerminalTurnStatus(latestTurnStatus)
        && readBooleanField(row, "thinking");
    const thinkingAt = !hasLiveFacts
        ? null
        : isTerminalTurnStatus(latestTurnStatus)
            ? (latestTurnStatusObservedAt ?? rawThinkingAt)
            : rawThinkingAt;
    const runtimeActivityProjection = hasLiveFacts
        ? readRuntimeActivityProjection(row)
        : {};
    const pendingActivationAuthorization = hasLiveFacts
        ? mapPendingActivationAuthorization(row)
        : undefined;
    const metadataProjection = projectMetadata(receivesOwnerMetadata
            ? requiresSessionMetadataOwnerAccountMode({
                session: row,
              }) && ownerAccountMode
                ? {
                    type: "owner",
                    accountId: userId,
                    accountMode: ownerAccountMode,
                  }
                : {
                    type: "legacy_owner",
                    accountId: userId,
                  }
            : {
                type: "shared",
                // A Session-scoped runtime can use the hosting Account's
                // credential without inheriting owner metadata authority.
                // Passing no recipient Account identity keeps the existing
                // metadata projector on its shared projection for that case.
                accountId: isOwner ? null : userId,
                ownerAccountMode,
              });

    // Query admission carries the exact Team qualification result from the
    // canonical compiler. A point reader may instead pass its already-resolved
    // access decision; mapping never broadens either fact from the selected row.
    const effectiveAccess = params.effectiveAccess
        ?? projectEffectiveSessionAccess(row, userId, {
            mode: params.accessMode,
            qualifiedTeamIds: params.qualifiedTeamIds,
        });
    if (!effectiveAccess) {
        throw new Error("Session list row lacks effective viewer access");
    }
    const viewer = params.omitViewer || !('messages' in row)
        ? undefined
        : projectSessionViewer({
            row,
            latestFailureSeq: params.latestFailureSequences?.get(row.id) ?? null,
            ruleReadStates: params.ruleReadStates?.get(row.id),
            defaultFollowPreferences: params.defaultFollowPreferences,
            viewerAccountId: userId,
            recipientReadiness: params.recipientReadiness,
            discussion: params.discussionFacts?.get(row.id) ?? QUIET_SESSION_PERSONAL_DISCUSSION_FACTS,
            qualifiedTeamIds: params.qualifiedTeamIds,
            effectiveAccess,
            now: params.now,
        });
    const origin = projectStoredSessionOrigin(row);
    return {
        id: row.id,
        ownerAccountId: row.accountId,
        projectKey: row.projectKey,
        workspaceId: row.workspaceId,
        ...(row.botPausedAt != null ? { botPausedAt: Number(row.botPausedAt) } : {}),
        ...(row.projectKeyNone ? { projectKeyNone: true as const } : {}),
        ...(origin ? { origin } : {}),
        workDepth: row.workDepth,
        seq: publicationProjection.seq,
        createdAt: row.createdAt.getTime(),
        updatedAt: publicationProjection.updatedAt,
        meaningfulActivityAt: publicationProjection.meaningfulActivityAt,
        active: hasLiveFacts && row.active,
        activeAt: publicationProjection.activeAt,
        archivedAt: row.archivedAt?.getTime() ?? null,
        ...(row.cloudCopyLeftAt == null ? {} : { cloudCopyLeftAt: row.cloudCopyLeftAt.getTime() }),
        encryptionMode,
        ...(placement && "kind" in placement ? { runtimePlacement: { kind: placement.kind } } : {}),
        ...metadataProjection,
        // The released projection leaves Teams out, so it can't say that there are none.
        effectiveAccess: projectSessionEffectiveAccessV1(params.accessMode === 'legacy_owner_or_direct'
            ? { ...effectiveAccess, audienceContext: undefined } : effectiveAccess),
        ...(params.hasOtherNamedCollaborator !== undefined
            ? { hasOtherNamedCollaborator: params.hasOtherNamedCollaborator }
            : {}),
        ...(viewer
            ? {
                viewer,
                lastViewedSessionSeq: projectLegacyViewerLastViewedSessionSeqV1({
                    readState: viewer.readState,
                    visibleSessionSeq: publicationProjection.seq,
                }),
                unreadSince: projectLegacyViewerUnreadSinceV1(viewer.readState),
              }
            : {}),
        ...(hasLiveFacts
            ? {
                pendingPermissionRequestCount: row.pendingPermissionRequestCount,
                pendingUserActionRequestCount: row.pendingUserActionRequestCount,
                pendingRequestObservedAt: pendingRequestObservedAt?.getTime() ?? null,
                latestTurnId: readNullableStringField(row, "latestTurnId"),
                latestTurnStatus,
                latestTurnStatusObservedAt,
                ...(lifecycleStateReason ? { lifecycleStateReason } : {}),
                lastRuntimeIssue: projectSessionRuntimeIssueForRecipientV1(parseStoredSessionRuntimeIssue(row.lastRuntimeIssue), receivesOwnerMetadata),
                ...runtimeActivityProjection,
                thinking,
                thinkingAt,
                pendingCount: row.pendingCount,
                pendingBlockedCount: row.pendingBlockedCount,
                ...(row.accountId === userId && !params.omitViewer && (row.pendingCount === 0 || row.pendingFromOthersCount !== undefined)
                    ? { pendingFromOthersCount: row.pendingFromOthersCount ?? 0 } : {}),
                pendingVersion: row.pendingVersion,
                ...(pendingActivationAuthorization
                    ? { pendingActivationAuthorization,
                        pendingActivationFailureDetails: projectPendingActivationFailureDetailsForRecipient(
                            mapPendingActivationFailureDetails(row), row.accountId === userId),
                    }
                    : {}),
              }
            : {}),
        rollbackEligibleTurnStarts: filterSessionTranscriptPublicationSequenceFacts(
            readSessionTurnRollbackEligibleStarts(row),
            row,
        ),
        latestReadyEventSeq: publicationProjection.latestReadyEventSeq ?? null,
        latestReadyEventAt: publicationProjection.latestReadyEventAt?.getTime() ?? null,
        ...readSessionTranscriptAuthorityFields(row),
        ...(externalLinkedRuntimeBound ? { externalLinkedRuntimeBound: true as const } : {}),
        acceptedThroughServerSeq: publicationProjection.acceptedThroughServerSeq,
        // One projector for every viewer. Access was already decided by the
        // canonical predicate that produced this row; ownership no longer
        // selects a different key column.
        dataEncryptionKey: "dataKeyEnvelopes" in row
            ? projectViewerSessionDataKey(row)
            : null,
        // A supporting producer always states the current value, including `null`.
        // The field stays absent only on the pre-migration projection fallback,
        // where omitted truthfully means "not projected" rather than "nobody".
        ...readSessionResponsibilityProjection(row, params.supporterEnabled === true),
        ...projectSessionLegacyShare({ receivesOwnerMetadata, share: viewerShare }),
    };
}

/** Full detail keeps the exact envelope projection and validation boundary. */
export function mapV2SessionListRow(params: Omit<SessionRowMappingParams, 'row'> & Readonly<{
    row: V2SessionDetailRow;
    onMetadataDocumentProjection?: (descriptor: ReturnType<typeof projectSessionMetadataDocumentDescriptorForRecipient>) => void;
}>): V2SessionRecord {
    return mapV2SessionRow(params, recipient => projectSessionMetadataForRecipient({ session: params.row, recipient,
        onDocumentProjection: params.onMetadataDocumentProjection }));
}

export function mapV2SessionCompactListRow(params: Omit<SessionRowMappingParams, 'row'> & Readonly<{
    row: V2SessionCompactListRow;
}>): V2SessionListDescriptor {
    return mapV2SessionRow(params, recipient => projectSessionMetadataDocumentDescriptorForRecipient({ session: params.row, recipient }));
}

export function mapV2SessionOwnerRow(
    row: V2SessionOwnerRow,
    projection?: Pick<SessionRowMappingParams,
        "ownerAccountMode" | "discussionFacts" | "latestFailureSequences" | "ruleReadStates" | "supporterEnabled" | "externalLinkedRuntimeBound">,
): V2SessionRecord {
    const {
        rollbackEligibleTurnStarts: _rollbackEligibleTurnStarts,
        ...session
    } = mapV2SessionListRow({
        row,
        userId: row.accountId,
        ...projection,
    });
    return session;
}

export function readLatestTurnStatusObservedAt(value: bigint | number | null | undefined): number | null {
    if (typeof value === "bigint") return Number(value);
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function projectSessionListingPublicationPreview<T extends Readonly<{
    seq: number;
    lastViewedSessionSeq?: number | null;
    createdAt: Date;
    updatedAt: Date;
    meaningfulActivityAt?: Date | null;
    lastActiveAt: Date;
}>>(session: T) {
    return projectSessionTranscriptPublicationPreview({
        seq: session.seq,
        lastViewedSessionSeq: session.lastViewedSessionSeq,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        meaningfulActivityAt: session.meaningfulActivityAt,
        lastActiveAt: session.lastActiveAt,
    }, session);
}
