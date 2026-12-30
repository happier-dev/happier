import type { SessionManagedSessionsV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { readSessionAwarenessPresentationV1, SESSION_STATUS_LABEL_KEYS_V1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import type { SessionPersonalAttentionProjectionV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { resolvePendingRequestAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { resolveSessionInboxAttentionV1, resolveRequestFollowEventV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { resolvePersonalFollowOnceAttentionV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { selectFirstSessionPendingRequest } from '@/activity/presentation/rankPendingOccurrences';
import { SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY, readSessionUsageLimitRecoveryForIssue, readSessionUsageLimitRecoveryFromMetadata, readSessionUsageLimitWaitFromMetadata } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { hasProjectedActiveTurn } from '@/sync/domains/session/attention/runtimePresentation';
import { getSessionStatus, type SessionStatus } from '@/utils/sessions/sessionUtils';
import { resolveSessionPersonalAttentionForViewer } from '@/sync/domains/session/readState/sessionViewerAttention';
import { listPendingSessionRequests } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { listSessionListPresentationPendingRequests, readSessionListPresentationOwnerMetadataField, readSessionListPresentationRuntime, type SessionListPresentationSource } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { isAgentsAtOnceLimitIssue, isUsageLimitedRuntimeIssue } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { readSessionUsageLimitWorkFacts, type SessionUsageLimitWorkFacts } from '@/components/sessions/usageLimitRecovery/sessionUsageLimitWorkFacts';
import { t } from '@/text';

import type { WorkStatusInput } from './resolveWorkStatusTone';
import { createCollectionSessionRequestIdentity } from '@/components/ui/lists/collection/collectionRequestRef';

export type SessionWorkStatusFacts = Extract<WorkStatusInput, { kind: 'session' }>['facts'] & Readonly<{
    awareness: SessionStatus['awareness'];
    statusLabelKey?: SessionStatus['statusLabelKey'];
    usageLimit?: SessionUsageLimitWorkFacts;
}>;

type SessionReportCounts = Readonly<{ managedSessions?: SessionManagedSessionsV1 | null }>;

/** The reports the server counts as still going for this Session: working, waiting on a person, or stalled. */
function countOutstandingReports(session: SessionReportCounts): number {
    const reports = session.managedSessions;
    return reports ? reports.working + reports.needsYou + reports.stalled : 0;
}

/**
 * A lead is never finished while work it delegated is still going (ORC R-10). Whoever counts the
 * reports — the server's awareness count on the Session, or the Work projection over the subtree it
 * holds — passes the count here; this is the one place it changes "settled". It never touches what
 * the stalled check reads (`sessionWorkStalledFromStatus`).
 */
export function withOutstandingReports(facts: SessionWorkStatusFacts, outstandingReports: number): SessionWorkStatusFacts {
    return facts.settled && outstandingReports > 0 ? { ...facts, settled: false } : facts;
}

/**
 * The Session owner's facts for `resolveWorkStatusTone`'s session arm, from a live Session or a
 * Home-qualified list row: its awareness, its own state word, and whether the Session itself says its
 * work is settled with none of its reports still going. Boards cards, the Inbox, Sessions list rows
 * and the Work tab's report rows all read them here.
 */
export function readSessionWorkStatusFacts(
    session: Parameters<typeof getSessionStatus>[0] & SessionReportCounts,
    nowMs: number,
    presentationSource?: SessionListPresentationSource,
    options: Readonly<{ hasPendingUserMessages?: boolean }> = {},
): SessionWorkStatusFacts {
    // These rows carry their own time, so a detached Session's word never says when it was last seen;
    // the shared presenter still owns whether explicit process-terminal evidence says Stopped.
    const status = getSessionStatus(session, nowMs, {
        includeTitle: false, disconnectedTextMode: 'offline', presentationSource, ...options,
    });
    return sessionWorkStatusFactsFromStatus(session, status, { nowMs, presentationSource });
}

/**
 * The same facts from a status the caller already projected (a Sessions list row projects it once,
 * with its own working-word mode), so "settled" has one rule whichever surface asks.
 */
export function sessionWorkStatusFactsFromStatus(
    session: Parameters<typeof getSessionStatus>[0] & SessionReportCounts,
    status: Pick<SessionStatus, 'awareness' | 'statusText' | 'statusLabelKey' | 'state'>,
    options: Readonly<{ nowMs?: number; personalAttention?: SessionPersonalAttentionProjectionV1; presentationSource?: SessionListPresentationSource }> = {},
): SessionWorkStatusFacts {
    const personal = options.personalAttention
        ?? resolveSessionPersonalAttentionForViewer(session, options.nowMs ?? Date.now(), [], undefined, undefined, options.presentationSource);
    const viewer = personal === session.viewer?.attention ? session.viewer : { attention: personal };
    const requestReason = personal.reasons.includes('permission_required') ? 'permission_required'
        : personal.reasons.includes('user_action_required') ? 'user_action_required' : null;
    // The already-held request owner supplies type/handler/mode; rows never hydrate a body here.
    const request = requestReason && (options.presentationSource || 'agentState' in session) ? selectFirstSessionPendingRequest(
        (options.presentationSource ? listSessionListPresentationPendingRequests(options.presentationSource, [])
            : 'agentState' in session ? listPendingSessionRequests(session, []) : []).filter(value => resolvePendingRequestAttentionReasonV1(value) === requestReason),
    ) : undefined;
    const requestFollowEvent = request ? resolveRequestFollowEventV1({
        requestKind: requestReason === 'permission_required' ? 'permission' : 'user_action',
        questionV1: request.questionV1, currentHandler: request.currentHandler,
    }) : undefined;
    const onceDelivery = session.viewer?.follow.onceDelivery;
    const attention = resolveSessionInboxAttentionV1({
        personalAttention: personal,
        hasBlockedPendingDelivery: personal.reasons.includes('pending_blocked'),
        working: status.awareness.operational.reasons.includes('working')
            || status.awareness.operational.reasons.includes('background_activity'),
        ready: status.state === 'ready' || status.state === 'finished_unseen'
            || status.awareness.operational.reasons.includes('ready'),
        questionType: request?.questionV1?.type,
        onceDelivery, onceAttentionReason: resolvePersonalFollowOnceAttentionV1({ delivery: onceDelivery }),
    });
    const unknown = status.state !== 'archiving' && readSessionAwarenessPresentationV1({ ...status.awareness, viewer }) === 'unknown';
    // A question has its own word. Blocked delivery and blocked input keep the presenter's word.
    const question = !unknown && !status.awareness.waitsForOwner && status.state === 'action_required' && (requestReason === 'user_action_required'
        || status.awareness.operational.reasons.includes('action_required'));
    const statusLabelKey = question ? SESSION_STATUS_LABEL_KEYS_V1.question : unknown ? undefined : status.statusLabelKey;
    const source = options.presentationSource;
    const issue = status.state === 'usage_limited' ? source ? readSessionListPresentationRuntime(source).lastRuntimeIssue : session.lastRuntimeIssue : null;
    const usageLimit = isUsageLimitedRuntimeIssue(issue) && !isAgentsAtOnceLimitIssue(issue)
        ? readSessionUsageLimitWorkFacts(issue, (source
            ? readSessionUsageLimitRecoveryForIssue(readSessionListPresentationOwnerMetadataField(source, SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY))
            : readSessionUsageLimitRecoveryFromMetadata(readSessionOwnerMetadataView(session)))
            ?? readSessionUsageLimitWaitFromMetadata(source ? source.metadata : session.metadata))
        : undefined;
    return withOutstandingReports({
        awareness: status.awareness,
        viewer,
        attentionType: attention.type,
        ...(request ? { currentRequest: request } : {}),
        currentRequestRef: request ? createCollectionSessionRequestIdentity(request)
            : requestReason && 'currentRequestRef' in session ? session.currentRequestRef ?? null : null,
        ...(requestFollowEvent ? { requestFollowEvent } : {}),
        archiving: status.state === 'archiving',
        ...(statusLabelKey && { statusLabelKey }),
        ...(usageLimit && { usageLimit }),
        // An unopened identity is still loading. Keep confirmed facts and omit an unhydrated Unknown word.
        word: unknown ? (options.presentationSource ? options.presentationSource.metadata : session.metadata) == null
            ? '' : t('status.unknownState')
            : question ? t(SESSION_STATUS_LABEL_KEYS_V1.question) : status.statusText,
        // Settled is the Session's own statement — its latest turn completed and it reads Ready — not
        // merely "no turn in flight": a quiet Session with nothing to show is idle, not finished.
        settled: status.awareness.operational.primary === 'ready',
    }, countOutstandingReports(options.presentationSource ? options.presentationSource.relations : session));
}

type TurnFacts = Readonly<{ latestTurnStatus?: Parameters<typeof hasProjectedActiveTurn>[0] }>;

type SessionStalledAwareness = Readonly<{ awareness: Pick<SessionStatus['awareness'], 'runtime'> & Readonly<{
    operational: Pick<SessionStatus['awareness']['operational'], 'primary'>;
}> }>;

function isTurnInFlight(session: TurnFacts, status: SessionStalledAwareness): boolean {
    return hasProjectedActiveTurn(session.latestTurnStatus) || status.awareness.operational.primary === 'working';
}

/**
 * Stalled (ORC O7, §3.5): the Session's presence is offline while one of its own turns is in flight.
 * Its reports never make it stalled — `withOutstandingReports` only keeps it from being settled — so an
 * offline lead waiting on working reports reads as offline and unfinished, not stalled.
 */
export function sessionWorkStalledFromStatus(session: TurnFacts, status: SessionStalledAwareness): boolean {
    return status.awareness.runtime === 'offline' && isTurnInFlight(session, status);
}

export function readSessionWorkStalled(session: Parameters<typeof getSessionStatus>[0], nowMs: number,
    source?: SessionListPresentationSource): boolean {
    return sessionWorkStalledFromStatus(source?.lifecycle ?? session, getSessionStatus(session, nowMs, { presentationSource: source }));
}
