import { matchesPendingRequestOccurrence, pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';
import type { ActivityAttentionSource } from './activityAttentionSourceTypes';
import { buildPendingNavigationFromSource, isPendingNavigationRequestAnswerable, selectPendingNavigationTarget, type PendingNavigationCandidate, type PendingNavigationTarget } from './buildPendingNavigationFromSource';
import { areSessionAddressesEqual, normalizeSessionAddress, sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { readPendingNavigationDetailsBySessionId, type PendingNavigationDetailsResult } from '@/sync/ops/sessionPendingNavigationDetails';
import { resolveSessionPersonalAttentionForViewer } from '@/sync/domains/session/readState/sessionViewerAttention';
import { isSessionPersonallyTrackedForViewer } from '@/sync/domains/session/readState/sessionViewer';
import { resolvePendingRequestAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { selectInboxItemsForView, type InboxItem } from '@/components/inbox/inboxItems';
import { compareInboxNeedsYouRanks, inboxNeedsYouRank } from '@/components/inbox/inboxItemSelection';
import { rankPendingRequest, type PendingOccurrenceOrder } from '../presentation/rankPendingOccurrences';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import type { AnsweredPendingRequests } from './pendingNavigationRuntime';
import type { InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { selectDistinctInboxItems } from '@/components/inbox/inboxItemNavigation';

type RequestTarget = Readonly<{ kind: 'target'; unavailableCount: number;
    details: Extract<PendingNavigationDetailsResult, { kind: 'available' }> } & PendingNavigationTarget>;
type RefreshedTarget = RequestTarget & Readonly<{ section: 'approval' | 'decision' | 'blocked' }>;
type RequestSelection = RefreshedTarget | Extract<NextPendingRequestResult, { kind: 'none' | 'unavailable' }>;
type RankedTarget = RequestTarget & { item: InboxItem; rank: ReturnType<typeof inboxNeedsYouRank> };

export type NextPendingRequestResult =
    // The Needs you row whose Session holds the request, for a host that opens rows in place.
    | (RequestTarget & Readonly<{ item: InboxItem }>)
    | Readonly<{ kind: 'item'; item: InboxItem; unavailableCount: number }>
    | Readonly<{ kind: 'operation'; entry: InboxModel['actionOperationEntries'][number]; unavailableCount: number }>
    | Readonly<{ kind: 'none' }>
    | Readonly<{ kind: 'unavailable'; reason: 'not_ready' | 'cancelled' | 'details_unavailable' }>;

export function selectNextPendingInboxItems(items: readonly InboxItem[], exclusions: Readonly<{
    excluding?: SessionAddress | null;
    /** The open approvals the excluded Session already shows. */
    onScreenApprovalIds?: ReadonlySet<string>;
    /** The Inbox item just decided, which may still read as waiting until its owner's projection catches up. */
    excludingItem?: InboxItemFocus | null;
}>): readonly InboxItem[] {
    return selectDistinctInboxItems(
        selectInboxItemsForView(items, 'needs_you', exclusions.excluding, exclusions.onScreenApprovalIds),
        exclusions.excludingItem,
    );
}

export async function nextPendingRequest(params: Readonly<{
    source: ActivityAttentionSource;
    inbox: Pick<InboxModel, 'items' | 'actionOperationEntries' | 'order'>;
    nowMs: number;
    excluding?: SessionAddress | null;
    excludingAnsweredRequests?: AnsweredPendingRequests;
    signal?: AbortSignal;
}>): Promise<NextPendingRequestResult> {
    if (params.signal?.aborted) return { kind: 'unavailable', reason: 'cancelled' };
    if (!params.source.isDataReady) return { kind: 'unavailable', reason: 'not_ready' };
    const candidates = new Map(buildPendingNavigationFromSource(params).map(candidate => [sessionAddressKey(candidate.address), candidate]));
    let unavailableCount = 0;
    const queue = params.inbox.items.map(item => {
        const focus = item.focus;
        const address = focus.kind === 'session' ? { serverId: focus.serverId, sessionId: focus.id } : null;
        const candidate = address ? candidates.get(sessionAddressKey(address)) : undefined;
        const exclusion = params.excludingAnsweredRequests;
        const answered = exclusion && areSessionAddressesEqual(exclusion.address, address) ? exclusion : undefined;
        return { item, candidate, answered };
    });
    let deferred: RankedTarget | undefined;
    function rankTarget(item: InboxItem, target: RefreshedTarget): RankedTarget {
        const { section, ...result } = target;
        const rank = { ...inboxNeedsYouRank(item), group: section, requestId: target.requestId,
            createdAt: target.createdAt, kind: target.requestClass };
        return { ...result, rank, item };
    }
    function retain(current: RankedTarget | undefined, target: RankedTarget): RankedTarget {
        return !current || compareInboxNeedsYouRanks(target.rank, current.rank, params.inbox.order) < 0 ? target : current;
    }
    // A row without request details, or whose request was just answered, can
    // change position once its current occurrence is known. Read by Home.
    type Row = typeof queue[number];
    const unresolvedByHome = new Map<string, Array<Row & { candidate: PendingNavigationCandidate }>>();
    for (const row of queue) {
        if (!row.candidate || (row.item.pending && !row.answered)) continue;
        const home = row.candidate.address.serverId;
        const sibling = { ...row, candidate: row.candidate };
        const rows = unresolvedByHome.get(home);
        if (rows) rows.push(sibling);
        else unresolvedByHome.set(home, [sibling]);
    }
    const refreshedLists = await Promise.all([...unresolvedByHome].map(async ([home, rows]) => {
        const details = await readDetails(params, home, rows.map(row => row.candidate.address.sessionId));
        return rows.map(({ item, candidate, answered }) => [item, selectRequest(
            { ...params, candidate, answered, order: params.inbox.order }, details?.get(candidate.address.sessionId),
        )] as const);
    }));
    if (params.signal?.aborted) return { kind: 'unavailable', reason: 'cancelled' };
    const refreshed = new Map(refreshedLists.flat());
    for (const [item, result] of refreshed) {
        if (result.kind === 'target') deferred = retain(deferred, rankTarget(item, result));
        else if (result.kind === 'unavailable') unavailableCount++;
    }
    const finish = ({ rank: _rank, ...result }: RankedTarget): NextPendingRequestResult =>
        ({ ...result, unavailableCount });
    for (const row of queue) {
        const { item, answered, candidate } = row;
        let selected = refreshed.get(item);
        if (selected?.kind === 'target' || selected?.kind === 'unavailable') continue;
        if (deferred && compareInboxNeedsYouRanks(deferred.rank, inboxNeedsYouRank(item), params.inbox.order) <= 0) return finish(deferred);
        if (!selected && candidate) {
            const { serverId, sessionId } = candidate.address;
            const details = await readDetails(params, serverId, [sessionId]);
            selected = selectRequest({ ...params, candidate, answered, order: params.inbox.order }, details?.get(sessionId));
        }
        if (selected?.kind === 'unavailable' && selected.reason === 'cancelled') return selected;
        if (selected?.kind === 'target') {
            const target = rankTarget(item, selected);
            if (compareInboxNeedsYouRanks(target.rank, inboxNeedsYouRank(item), params.inbox.order) === 0) return finish(target);
            deferred = retain(deferred, target);
        } else if (selected?.kind === 'unavailable') {
            unavailableCount++;
        } else if (!answered) {
            return { kind: 'item', item, unavailableCount };
        }
    }
    if (deferred) return finish(deferred);
    const entry = params.inbox.actionOperationEntries[0];
    if (entry) return { kind: 'operation', entry, unavailableCount };
    return unavailableCount > 0 ? { kind: 'unavailable', reason: 'details_unavailable' } : { kind: 'none' };
}

function readDetails(params: Readonly<{ source: ActivityAttentionSource; signal?: AbortSignal }>,
    home: string, sessionIds: readonly string[],
) {
    const scope = params.source.audienceScopes?.get(home);
    // A retired Home binding cannot borrow credentials from its replacement.
    if (params.source.audienceScopes && !scope) return undefined;
    return readPendingNavigationDetailsBySessionId(home, sessionIds, scope, { signal: params.signal });
}

function selectRequest(params: Readonly<{
    source: ActivityAttentionSource;
    nowMs: number;
    signal?: AbortSignal;
    candidate: PendingNavigationCandidate;
    order?: PendingOccurrenceOrder;
    answered?: AnsweredPendingRequests;
}>, details: PendingNavigationDetailsResult | undefined): RequestSelection {
    const { candidate } = params;
    const scope = params.source.audienceScopes?.get(candidate.address.serverId);
    const unavailable = { kind: 'unavailable', reason: 'details_unavailable' } as const;
    if (params.signal?.aborted) return { kind: 'unavailable', reason: 'cancelled' };
    if (details?.kind !== 'available') return unavailable;
    const { session } = details;
    if (!areSessionAddressesEqual(normalizeSessionAddress(session.serverId, session.id), candidate.address)) return unavailable;
    if (session.archivedAt != null || !isSessionPersonallyTrackedForViewer(session)) return { kind: 'none' };
    const attention = resolveSessionPersonalAttentionForViewer(session, params.nowMs, details.messages,
        undefined, undefined, undefined, undefined, details.machineReachability);
    if (attention.presentation === 'status_only') return unavailable;
    const targets: Array<PendingNavigationTarget & Pick<RefreshedTarget, 'section'>> = [];
    for (const request of details.requests) {
        const occurrence = { ...candidate.address, requestId: request.id, accountId: scope?.accountId,
            ...pendingRequestOccurrenceFacts(request) };
        if (params.answered?.occurrences.some(answered => matchesPendingRequestOccurrence(answered, occurrence))) continue;
        const reason = resolvePendingRequestAttentionReasonV1(request);
        if (attention.reasons.includes(reason) && isPendingNavigationRequestAnswerable(session, request, details.machineReachability)) {
            const rank = rankPendingRequest(request);
            targets.push({ address: candidate.address, requestId: rank.requestId, requestKind: request.kind, requestClass: rank.kind,
                ...(request.source ? { requestSource: request.source } : {}), createdAt: rank.createdAt, occurrence,
                section: rank.kind === 'approval' ? 'approval' : request.questionV1?.type ?? 'decision' });
        }
    }
    const target = selectPendingNavigationTarget(targets, params.order);
    return target ? { kind: 'target', ...target, unavailableCount: 0, details } : { kind: 'none' };
}
