import { SessionRuntimeScheduledWakeSchema } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import type { Prisma } from "@prisma/client";
import type { TurnTerminalStatusV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { isSessionPersonallyTrackedV1 } from '@happier-dev/protocol/sessions/personal/tracking';
import { projectViewerReadStateV1, resolveSessionPersonalRelevanceV1 } from '@happier-dev/protocol/sessions';
import { resolveSessionEffectiveNotificationV1 } from '@happier-dev/protocol/sessions/personal/eventEligibility';
import { isOthersMessageWaitingForOwnerV1, resolveSessionPersonalAttentionV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { type SessionViewerProjectionV1 } from '@happier-dev/protocol/sessions/personal/viewer';
import { projectSessionFollowDefaultPolicyV1, projectSessionFollowDefaultRelationshipsV1, type SessionAutoFollowPreferencesV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';

import { inReadSnapshot, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import type { AccountRecipientEnvelopeReadinessReadScope } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import {
    buildSessionAccessProjectionSelect,
    buildSessionAccessProjectionSelectForAccounts,
    projectEffectiveSessionAccess,
    readSessionAccessProjectionContextInTx,
    type EffectiveSessionAccess,
    type SessionAccessProjectionContext,
} from "@/app/session/access/sessionAccess";
import { resolveEffectiveSessionAccessWhere } from "@/app/session/access/sessionAccessWhere";
import { applySessionTranscriptPublicationCeilingToProjection, hasSessionTranscriptPublicationLiveFacts } from "@/app/session/sessionTranscriptPublicationPolicy";
import { parseStoredSessionRuntimeIssue, parseStoredSessionTurnTranscriptAnchors } from "@/app/session/turns/parseSessionTurnState";
import {
    createSessionDataKeyEnvelopeViewerSelect,
    resolveViewerSessionNotificationContentAvailability,
} from "@/app/session/encryption/sessionDataKeyEnvelopePersistence";
import {
    loadSessionPersonalDiscussionFactsInTx,
    QUIET_SESSION_PERSONAL_DISCUSSION_FACTS,
    type SessionPersonalDiscussionFacts,
} from "./discussionFacts";
import { projectSessionFollowFacts } from "./followFacts";
import { attachNativeRequestAttentionFactsInTx, readLiveNativeRequestCounts, type NativeRequestAttentionFacts } from "./pendingRequestAttention";
import { loadSessionRuleReadStatesInTx, type SessionRuleReadStates } from "./readState";
import { readAccountDefaultFollowPreferences, readAccountFollowRuleProjectionRowsInTx } from "@/app/session/follow/accountFollowRuleService";
import { activePendingMessageWhere } from "@/app/session/pending/pendingQueueVisibility";
import { mapPendingActivationAuthorization, mapPendingActivationFailureDetails } from "@/app/session/pending/pendingActivationAuthorization";

/** Even a detail without personal facts needs access and the requesting Account's envelope. */
export function createSessionProjectionWithoutViewerSelect(accountId: string, context: SessionAccessProjectionContext = {}) {
    return {
        ...buildSessionAccessProjectionSelect(accountId, context),
        active: true,
        archivedAt: true,
        responsibleAccountId: true,
        latestReadyEventSeq: true,
        latestTurnId: true,
        latestTurnStatus: true,
        runtimeActivityScheduledWake: true,
        lastRuntimeIssue: true,
        pendingCount: true,
        pendingBlockedCount: true,
        pendingActivationRequestId: true,
        pendingActivationRequestedAt: true,
        pendingActivationStatus: true,
        pendingActivationFailureCode: true,
        agentStateVersion: true,
        pendingVersion: true,
        pendingPermissionRequestCount: true,
        pendingSharedActionConfirmationCount: true,
        pendingUserActionRequestCount: true,
        ...createSessionDataKeyEnvelopeViewerSelect({ viewerAccountId: accountId }),
    } as const satisfies Prisma.SessionSelect;
}

/** Keep the nested selections concrete so Prisma infers only the requested columns. */
export function createSessionPersonalProjectionSelect(accountId: string, context: SessionAccessProjectionContext = {}) {
    return {
        ...createSessionProjectionWithoutViewerSelect(accountId, context),
        // Authorship needs only an existence check on [authorAccountId, sessionId].
        messages: { where: { authorAccountId: accountId }, take: 1, select: { id: true } },
        accountReadStates: { where: { accountId }, select: { accountId: true, lastViewedSessionSeq: true, unreadSince: true } },
        accountFollows: { where: { accountId }, select: { accountId: true, following: true, includeInVoice: true,
            followPolicy: true, notifyOnce: true, hasPersistentFollow: true } },
        sessionPins: { where: { accountId }, select: { accountId: true } },
        sessionAttentionStandings: { where: { accountId }, select: { accountId: true, standing: true, remindAt: true } },
    } as const satisfies Prisma.SessionSelect;
}

/** Content-free subset for exact attention membership and badge counting. */
export function createSessionPersonalAttentionProjectionSelect(accountId: string, context?: SessionAccessProjectionContext) {
    return createSessionPersonalAttentionProjectionSelectForAccounts([accountId], context);
}

/**
 * The set-oriented sibling used by Account-grouped badge counting. Every
 * viewer-private relation is restricted to the requested Accounts while the
 * access projection stays owned by Lane 04's canonical multi-Account select.
 */
export function createSessionPersonalAttentionProjectionSelectForAccounts(accountIds: readonly string[], context?: SessionAccessProjectionContext) {
    const ids = [...new Set(accountIds)];
    return {
        ...buildSessionAccessProjectionSelectForAccounts(ids, context),
        active: true,
        archivedAt: true,
        responsibleAccountId: true,
        latestReadyEventSeq: true,
        latestTurnId: true,
        latestTurnStatus: true,
        runtimeActivityScheduledWake: true,
        lastRuntimeIssue: true,
        pendingCount: true,
        pendingBlockedCount: true,
        pendingActivationRequestId: true,
        pendingActivationRequestedAt: true,
        pendingActivationStatus: true,
        pendingActivationFailureCode: true,
        agentStateVersion: true,
        pendingVersion: true,
        pendingPermissionRequestCount: true,
        pendingSharedActionConfirmationCount: true,
        pendingUserActionRequestCount: true,
        accountReadStates: {
            where: { accountId: { in: ids } },
            select: { accountId: true, lastViewedSessionSeq: true, unreadSince: true },
        },
        accountFollows: {
            where: { accountId: { in: ids } },
            select: { accountId: true, following: true, followPolicy: true, notifyOnce: true, hasPersistentFollow: true },
        },
        sessionAttentionStandings: {
            where: { accountId: { in: ids } },
            select: { accountId: true, standing: true, remindAt: true },
        },
    } as const satisfies Prisma.SessionSelect;
}

type SelectedSessionPersonalProjectionRow = Prisma.SessionGetPayload<{ select: ReturnType<typeof createSessionPersonalProjectionSelect> }>;
type SelectedSessionPersonalAttentionProjectionRow = Prisma.SessionGetPayload<{
    select: ReturnType<typeof createSessionPersonalAttentionProjectionSelect>;
}>;
// Legacy list projections omit activation columns; the activation mapper already
// treats their absence as no retained activation, just as responsibility is optional.
type OptionalPersonalProjectionField = "responsibleAccountId" | "pendingCount" | "agentStateVersion" | "pendingVersion"
    | Extract<keyof SelectedSessionPersonalProjectionRow, `pendingActivation${string}`>;

export type SessionPersonalAttentionProjectionRow = Omit<SelectedSessionPersonalAttentionProjectionRow, OptionalPersonalProjectionField>
    & Partial<Pick<SelectedSessionPersonalAttentionProjectionRow, OptionalPersonalProjectionField>> & SessionPendingFromOthersFact & NativeRequestAttentionFacts;
export type SessionPersonalProjectionRow = Omit<SelectedSessionPersonalProjectionRow, OptionalPersonalProjectionField>
    & Partial<Pick<SelectedSessionPersonalProjectionRow, OptionalPersonalProjectionField>> & SessionPendingFromOthersFact & NativeRequestAttentionFacts;

/** Queued Session messages whose author is another Account than the owner. Read by the owner's projections only. */
export type SessionPendingFromOthersFact = Readonly<{ pendingFromOthersCount?: number }>;

/**
 * Attach native request attention and count queued messages from others for the given owners.
 * A message queued by the owner, their Automation or Agent carries the owner or no author and is not counted.
 */
export async function attachSessionPendingFromOthersInTx<Row extends Readonly<{ id: string; accountId: string; pendingCount?: number }> & SessionPendingFromOthersFact
    & Parameters<typeof readLiveNativeRequestCounts>[0]>(
    tx: Pick<Tx, "$queryRaw" | "machine" | "session" | "sessionPendingMessage">, selectedRows: readonly Row[], ownerAccountIds: readonly string[],
): Promise<Row[]> {
    const rows = await attachNativeRequestAttentionFactsInTx(tx, selectedRows);
    const owners = new Map(rows.flatMap(row => (row.pendingCount ?? 0) > 0 && row.pendingFromOthersCount === undefined
        && ownerAccountIds.includes(row.accountId) ? [[row.id, row.accountId] as const] : []));
    if (owners.size === 0) return [...rows];
    const counts = new Map<string, number>();
    for (const chunk of portableQueryChunks({ values: [...owners.keys()], bindingsPerValue: 1, fixedBindings: 1 })) {
        const authors = await tx.sessionPendingMessage.groupBy({
            by: ["sessionId", "authorAccountId"],
            where: { sessionId: { in: [...chunk] }, targetExecutionRunId: null, authorAccountId: { not: null },
                ...activePendingMessageWhere() },
            _count: { _all: true },
        });
        for (const author of authors) if (author.authorAccountId !== owners.get(author.sessionId)) {
            counts.set(author.sessionId, (counts.get(author.sessionId) ?? 0) + author._count._all);
        }
    }
    return rows.map(row => owners.has(row.id) ? { ...row, pendingFromOthersCount: counts.get(row.id) ?? 0 } : row);
}

/** Exact current failed turns only, shared by row, badge and coordinator batches. */
export async function loadSessionLatestFailureSequencesInTx(
    tx: Pick<Tx, "sessionTurn">,
    rows: readonly Readonly<{ id: string; latestTurnId: string | null; latestTurnStatus: string | null }>[],
    observedSequences?: ReadonlyMap<string, number | null>,
): Promise<ReadonlyMap<string, number>> {
    const failures = rows.flatMap(row => !observedSequences?.has(row.id) && row.latestTurnStatus === "failed" && row.latestTurnId
        ? [{ sessionId: row.id, turnId: row.latestTurnId }] : []);
    const sequences = await loadSessionTurnEndSequencesInTx(tx, failures, ["failed"]);
    for (const row of rows) {
        const observed = observedSequences?.get(row.id);
        if (typeof observed === "number") sequences.set(row.id, observed);
    }
    return sequences;
}

/** Where the named turns end in their transcripts, read as one set. A turn in another status has no entry. */
export async function loadSessionTurnEndSequencesInTx(
    tx: Pick<Tx, "sessionTurn">,
    ends: readonly Readonly<{ sessionId: string; turnId: string }>[],
    statuses: readonly TurnTerminalStatusV1[],
): Promise<Map<string, number>> {
    const sequences = new Map<string, number>();
    // Two identity binds per pair plus the statuses and Prisma's OFFSET bind; the existing
    // portable provider boundary owns chunking, never a Session-history limit.
    for (const chunk of portableQueryChunks({ values: ends, bindingsPerValue: 2, fixedBindings: statuses.length + 1 })) {
        const turns = await tx.sessionTurn.findMany({
            where: { status: statuses.length === 1 ? statuses[0]! : { in: [...statuses] }, OR: [...chunk] },
            select: { sessionId: true, transcriptAnchorsJson: true },
        });
        for (const turn of turns) {
            const seq = parseStoredSessionTurnTranscriptAnchors(turn.transcriptAnchorsJson)?.endSeqInclusive;
            if (typeof seq === "number") sequences.set(turn.sessionId, seq);
        }
    }
    return sequences;
}

export function resolveSessionAttentionStandingProjectionFacts(
    standing: Readonly<{ standing: boolean; remindAt: Date | null }> | null | undefined,
    now: number,
): Readonly<{
    attentionStanding: 'none' | 'positive' | 'negative';
    explicitAttention: boolean;
    reminderDue: boolean;
}> {
    const remindAt = standing?.remindAt ?? null;
    const hasReminder = remindAt !== null;
    return {
        attentionStanding: hasReminder ? 'none' : standing ? standing.standing ? 'positive' : 'negative' : 'none',
        explicitAttention: standing?.standing === true || hasReminder,
        reminderDue: remindAt !== null && remindAt.getTime() <= now,
    };
}

/**
 * Pure composition of authorized storage facts into the one Protocol personal
 * decision.
 *
 * Discussion facts arrive as an explicit argument because they live in Lane 05's
 * own store and require a cross-model cursor comparison no `Session` select can
 * express. A caller with no conversation facts to compose passes
 * `QUIET_SESSION_PERSONAL_DISCUSSION_FACTS` deliberately rather than defaulting
 * into a silent "no discussions" claim.
 */
function projectSessionViewerAttentionState(params: Readonly<{
    row: SessionPersonalAttentionProjectionRow;
    latestFailureSeq: number | null;
    viewerAccountId: string;
    discussion: SessionPersonalDiscussionFacts;
    contentAvailable: boolean;
    qualifiedTeamIds?: ReadonlySet<string>;
    /** Exact access already admitted by the canonical point-operation owner. */
    effectiveAccess?: EffectiveSessionAccess;
    now?: number;
}>) {
    const { row, viewerAccountId, discussion } = params;
    const now = params.now ?? Date.now();
    const access = params.effectiveAccess ?? projectEffectiveSessionAccess(row, viewerAccountId, {
        qualifiedTeamIds: params.qualifiedTeamIds,
    });
    const follow = projectSessionFollowFacts(row.accountFollows?.find(value => value.accountId === viewerAccountId) ?? null);
    const tracked = isSessionPersonallyTrackedV1({ ownerAccountId: row.accountId, viewerAccountId, followFacts: follow });
    const sequences = applySessionTranscriptPublicationCeilingToProjection({ seq: row.seq, latestReadyEventSeq: row.latestReadyEventSeq }, row);
    const readRow = row.accountReadStates?.find(value => value.accountId === viewerAccountId);
    // The viewer's own frontier row is always that viewer's data: it exists only
    // through owner initialization, Follow entry, or the viewer's own explicit
    // mark-read/mark-unread, so it projects whether or not owner-or-Follow
    // tracking currently holds. `tracked` still gates attention, badges and
    // automatic stamping below.
    const readState = projectViewerReadStateV1({
        tracked: tracked || readRow !== undefined,
        row: readRow ? { lastViewedSessionSeq: readRow.lastViewedSessionSeq, unreadSince: readRow.unreadSince?.getTime() ?? null } : null,
        visibleSessionSeq: sequences.seq,
    });
    const standing = row.sessionAttentionStandings?.find(value => value.accountId === viewerAccountId);
    const standingFacts = resolveSessionAttentionStandingProjectionFacts(standing, now);
    const ownedByMe = row.accountId === viewerAccountId;
    const responsible = row.responsibleAccountId === viewerAccountId;
    const live = hasSessionTranscriptPublicationLiveFacts(row);
    const nativeRequests = readLiveNativeRequestCounts(row, live);
    const issue = live ? parseStoredSessionRuntimeIssue(row.lastRuntimeIssue) : null;
    const wakeOutcome = live && row.latestTurnStatus === "completed" && row.runtimeActivityScheduledWake !== null
        ? SessionRuntimeScheduledWakeSchema.safeParse(row.runtimeActivityScheduledWake).data?.outcome : undefined;
    const hasPrimarySessionFailure = wakeOutcome !== undefined
        || row.latestTurnStatus === "failed" && issue?.scope === "primary_session" && issue.status === "failed";
    const failureSeq = wakeOutcome ? sequences.seq : params.latestFailureSeq;
    const latestFailureSeq = hasPrimarySessionFailure && failureSeq !== null
        && failureSeq <= sequences.seq ? failureSeq : null;
    const attention = resolveSessionPersonalAttentionV1({
        tracked, accessible: access?.capabilities.readTranscript === true, accountSuspended: false,
        contentAvailable: params.contentAvailable,
        visibleSessionSeq: sequences.seq, readState,
        latestReadyEventSeq: sequences.latestReadyEventSeq ?? null,
        latestFailureSeq,
        hasPrimarySessionFailure,
        // A definite activation failure blocks delivery even while its original
        // input remains queued. The activation owner clears this fact on recovery.
        pendingBlockedCount: live ? row.pendingBlockedCount
            + (mapPendingActivationAuthorization(row)?.status === 'failed' ? 1 : 0)
            + (ownedByMe && isOthersMessageWaitingForOwnerV1({ ...row, pendingStartRefused: mapPendingActivationFailureDetails(row) !== undefined }) ? 1 : 0) : 0,
        pendingPermissionRequestCount: nativeRequests.permission + nativeRequests.sharedActionConfirmation,
        pendingUserActionRequestCount: nativeRequests.userAction,
        capabilities: {
            canSubmitAgentInput: access?.capabilities.submitAgentInput === true,
            canApprovePermissions: access?.capabilities.approveRuntimePermissions === true,
        },
        responsible,
        discussion: { hasUnread: discussion.hasUnread, hasMention: discussion.hasMention },
        attentionStanding: standingFacts.attentionStanding,
        reminderDue: standingFacts.reminderDue,
        onceDelivery: follow.onceDelivery,
    });
    const remainingNativeRequestCountsV1 = live && access?.capabilities.readTranscript
        && row.agentStateVersion !== undefined && row.pendingVersion !== undefined
        ? { ...nativeRequests, agentStateVersion: row.agentStateVersion, pendingVersion: row.pendingVersion }
        : undefined;
    return { access, attention, follow, latestFailureSeq, now, ownedByMe, readState, responsible, standing, remainingNativeRequestCountsV1 };
}

/** Content-free personal facts for exact attention, badges and coordinator summaries. */
export function projectSessionViewerAttention(params: Readonly<{
    row: SessionPersonalAttentionProjectionRow;
    latestFailureSeq: number | null;
    viewerAccountId: string;
    discussion: SessionPersonalDiscussionFacts;
    qualifiedTeamIds?: ReadonlySet<string>;
    now?: number;
}>) {
    // Availability changes only `presentation`; these callers consume only
    // membership/reasons and deliberately do not select content or key bytes.
    return projectSessionViewerAttentionState({ ...params, contentAvailable: false }).attention;
}

/** Exact membership for bounded content-free attention and badge scans. */
export function doesSessionViewerNeedAttention(params: Parameters<typeof projectSessionViewerAttention>[0]) {
    return projectSessionViewerAttention(params).needsAttention;
}

/**
 * A Session followed only through a sharing default is part of My work, like the
 * `my_work` scope selects it. It carries no reason of its own: released readers
 * accept only the closed reason list, and nobody chose to follow it by hand.
 */
export function projectDefaultFollowRelevance(
    viewer: SessionViewerProjectionV1,
    preferences: SessionAutoFollowPreferencesV1 | undefined,
): SessionViewerProjectionV1 {
    const relationships = viewer.follow.defaultRelationships;
    if (!preferences || !relationships || viewer.relevance.relevant) return viewer;
    return projectSessionFollowDefaultPolicyV1({ preferences, relationships,
        hasPersistentFollow: viewer.follow.notificationLevel !== null })
        ? { ...viewer, relevance: { ...viewer.relevance, relevant: true } } : viewer;
}

export function projectSessionViewer(params: Readonly<{
    row: SessionPersonalProjectionRow;
    latestFailureSeq: number | null;
    ruleReadStates?: SessionRuleReadStates;
    defaultFollowPreferences?: SessionAutoFollowPreferencesV1;
    viewerAccountId: string;
    discussion: SessionPersonalDiscussionFacts;
    qualifiedTeamIds?: ReadonlySet<string>;
    /** Exact access already admitted by the canonical point-operation owner. */
    effectiveAccess?: EffectiveSessionAccess;
    recipientReadiness?: AccountRecipientEnvelopeReadinessReadScope;
    now?: number;
}>): SessionViewerProjectionV1 {
    const { row, viewerAccountId, discussion } = params;
    const state = projectSessionViewerAttentionState({
        ...params,
        contentAvailable: resolveViewerSessionNotificationContentAvailability(row, params.recipientReadiness),
    });
    return projectDefaultFollowRelevance({
        readState: state.readState,
        ...(params.ruleReadStates?.length ? { ruleReadStates: params.ruleReadStates } : {}),
        latestFailureSeq: state.latestFailureSeq,
        follow: { ...state.follow, ...(state.access && row.responsibleAccountId !== undefined ? {
            defaultRelationships: projectSessionFollowDefaultRelationshipsV1({ responsibleForMe: state.responsible,
                relationshipKinds: state.access.relationshipKinds }),
        } : {}) },
        notification: resolveSessionEffectiveNotificationV1({ facts: state.follow, isSessionOwner: state.ownedByMe }),
        relevance: resolveSessionPersonalRelevanceV1({
            ownedByMe: state.ownedByMe, responsibleForMe: state.responsible,
            // The bounded relationship the access owner actually applied, not a
            // raw share scan: a share the publication/horizon rules excluded is
            // not a genuine direct share.
            sharedDirectlyWithMe: !state.ownedByMe && state.access?.relationshipKinds.includes("direct") === true,
            // Human-origin authorship is the existential OR of Lane 04's
            // transcript fact and Lane 05's discussion fact; an Agent row that
            // merely records an execution or requesting Account is in neither.
            authoredByMe: (row.messages?.length ?? 0) > 0 || discussion.authored,
            mentionedInDiscussion: discussion.mentioned,
            followedByMe: state.follow.follows,
            followOnce: Boolean(state.follow.once || state.follow.onceDelivery),
            pinnedByMe: row.sessionPins?.some(value => value.accountId === viewerAccountId) === true,
            explicitAttention: resolveSessionAttentionStandingProjectionFacts(
                state.standing,
                state.now,
            ).explicitAttention,
        }),
        // Existing mentions that are already read remain relevance, never
        // ongoing attention; the state above used baseline-derived facts only.
        attention: state.attention,
        ...(state.remainingNativeRequestCountsV1 ? { remainingNativeRequestCountsV1: state.remainingNativeRequestCountsV1 } : {}),
    }, params.defaultFollowPreferences);
}

/** Attach viewer facts to the rows and access already admitted by the cursor writer. */
export async function projectAdmittedSessionViewersInTx(tx: Tx, input: Readonly<{
    accountId: string;
    authentication: Parameters<typeof loadSessionPersonalDiscussionFactsInTx>[1]["authentication"];
    rows: readonly SessionPersonalProjectionRow[];
    accessById: ReadonlyMap<string, EffectiveSessionAccess>;
}>): Promise<ReadonlyMap<string, SessionViewerProjectionV1>> {
    const { accountId, authentication } = input;
    const rows = await attachSessionPendingFromOthersInTx(tx, input.rows, [accountId]);
    const failures = await loadSessionLatestFailureSequencesInTx(tx, rows);
    const ruleRows = await readAccountFollowRuleProjectionRowsInTx(tx, { accountId, authentication });
    const rules = await loadSessionRuleReadStatesInTx(tx, { accountId, authentication, rows, ruleRows });
    const discussion = await loadSessionPersonalDiscussionFactsInTx(tx, {
        accountId, authentication, sessionIds: rows.map(row => row.id),
    });
    const defaultFollowPreferences = readAccountDefaultFollowPreferences(ruleRows);
    return new Map(rows.map(row => [row.id, projectSessionViewer({
        row,
        latestFailureSeq: failures.get(row.id) ?? null,
        ruleReadStates: rules.get(row.id),
        defaultFollowPreferences,
        viewerAccountId: accountId,
        discussion: discussion.get(row.id) ?? QUIET_SESSION_PERSONAL_DISCUSSION_FACTS,
        effectiveAccess: input.accessById.get(row.id)!,
    })]));
}

/** Current Account/access admission also protects private read acknowledgments and push candidates. */
export async function loadSessionViewerProjection(params: Readonly<{ accountId: string; sessionId: string; authentication: import("@/app/session/access/sessionAccessAuthentication").SessionAccessAuthentication }>): Promise<SessionViewerProjectionV1 | null> {
    return inReadSnapshot(async tx => {
        const accessResolution = await resolveEffectiveSessionAccessWhere({
            tx,
            accountId: params.accountId,
            capability: "readTranscript",
            mode: "effective_access_v1",
            authentication: params.authentication,
        });
        const projectionContext = accessResolution.collectiveAccessSnapshot
            ? { collectiveAccessSnapshot: accessResolution.collectiveAccessSnapshot }
            : await readSessionAccessProjectionContextInTx(tx, [params.accountId]);
        const selected = await tx.session.findFirst({
            where: { AND: [{ id: params.sessionId }, accessResolution.where] },
            select: withSessionContentSelect(createSessionPersonalProjectionSelect(params.accountId, projectionContext)),
        }).then(decodeSessionStoredContent);
        if (!selected) return null;
        const row = (await attachSessionPendingFromOthersInTx(tx, [selected], [params.accountId]))[0]!;
        const failureSequences = await loadSessionLatestFailureSequencesInTx(tx, [row]);
        const ruleRows = await readAccountFollowRuleProjectionRowsInTx(tx, {
            ...params, collectiveAccessSnapshot: accessResolution.collectiveAccessSnapshot,
        });
        const ruleReadStates = await loadSessionRuleReadStatesInTx(tx, { ...params, rows: [row], ruleRows });
        const discussion = await loadSessionPersonalDiscussionFactsInTx(tx, {
            accountId: params.accountId,
            authentication: params.authentication,
            sessionIds: [params.sessionId],
        });
        return projectSessionViewer({
            row,
            latestFailureSeq: failureSequences.get(row.id) ?? null,
            ruleReadStates: ruleReadStates.get(row.id),
            defaultFollowPreferences: readAccountDefaultFollowPreferences(ruleRows),
            viewerAccountId: params.accountId,
            discussion: discussion.get(params.sessionId) ?? QUIET_SESSION_PERSONAL_DISCUSSION_FACTS,
            qualifiedTeamIds: accessResolution.qualifiedTeamIds,
        });
    });
}
