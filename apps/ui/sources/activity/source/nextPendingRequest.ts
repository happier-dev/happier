import { matchesPendingRequestOccurrence, pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';
import type { ActivityAttentionSource } from './activityAttentionSourceTypes';
import { buildPendingNavigationFromSource, isPendingNavigationRequestAnswerable, selectPendingNavigationTarget, type PendingNavigationTarget } from './buildPendingNavigationFromSource';
import { areSessionAddressesEqual, normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { readPendingNavigationDetails, type PendingNavigationDetailsResult } from '@/sync/ops/sessionPendingNavigationDetails';
import { resolveSessionPersonalAttentionForViewer } from '@/sync/domains/session/readState/sessionViewerAttention';
import { isSessionPersonallyTrackedForViewer } from '@/sync/domains/session/readState/sessionViewer';
import { resolvePendingRequestAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { selectInboxItemsForView, type InboxItem } from '@/components/inbox/inboxItems';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import type { AnsweredPendingRequests } from './pendingNavigationRuntime';
import type { InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { selectDistinctInboxItems } from '@/components/inbox/inboxItemNavigation';

type RequestTarget = Readonly<{ kind: 'target'; unavailableCount: number;
    details: Extract<PendingNavigationDetailsResult, { kind: 'available' }> } & PendingNavigationTarget>;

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
    inbox: Pick<InboxModel, 'items' | 'actionOperationEntries'>;
    nowMs: number;
    excluding?: SessionAddress | null;
    excludingAnsweredRequests?: AnsweredPendingRequests;
    signal?: AbortSignal;
}>): Promise<NextPendingRequestResult> {
    if (params.signal?.aborted) return { kind: 'unavailable', reason: 'cancelled' };
    if (!params.source.isDataReady) return { kind: 'unavailable', reason: 'not_ready' };
    const candidates = buildPendingNavigationFromSource(params);
    let unavailableCount = 0;
    for (const item of params.inbox.items) {
        const focus = item.focus;
        const address = focus.kind === 'session' ? { serverId: focus.serverId, sessionId: focus.id } : null;
        const candidate = address ? candidates.find(candidate => areSessionAddressesEqual(candidate.address, address)) : undefined;
        // The Inbox admits every other kind of attention, including blocked or unreadable Sessions.
        // Only an answerable request needs the existing exact-request landing and detail read.
        const exclusion = params.excludingAnsweredRequests;
        const answered = exclusion && areSessionAddressesEqual(exclusion.address, address) ? exclusion : undefined;
        if (!candidate) {
            if (answered) continue;
            return { kind: 'item', item, unavailableCount };
        }
        const selected = await selectRequest({ ...params, candidates: [candidate], answered });
        if (selected.kind === 'unavailable' && selected.reason === 'cancelled') return selected;
        if (selected.kind === 'target') return { ...selected, item, unavailableCount: unavailableCount + selected.unavailableCount };
        if (selected.kind === 'none') {
            if (answered) continue;
            return { kind: 'item', item, unavailableCount };
        }
        unavailableCount++;
    }
    const entry = params.inbox.actionOperationEntries[0];
    if (entry) return { kind: 'operation', entry, unavailableCount };
    return unavailableCount > 0 ? { kind: 'unavailable', reason: 'details_unavailable' } : { kind: 'none' };
}

async function selectRequest(params: Readonly<{
    source: ActivityAttentionSource;
    nowMs: number;
    signal?: AbortSignal;
    candidates: ReturnType<typeof buildPendingNavigationFromSource>;
    answered?: AnsweredPendingRequests;
}>): Promise<RequestTarget | Extract<NextPendingRequestResult, { kind: 'none' | 'unavailable' }>> {
    const { candidates } = params;
    const details = await Promise.all(candidates.map(async candidate => {
        const scope = params.source.audienceScopes?.get(candidate.address.serverId);
        // A mounted Home binding may still be resolving or already retired. It
        // must not be replaced by whichever Account now owns those credentials.
        if (params.source.audienceScopes && !scope) return { candidate, result: null };
        return { candidate, result: await readPendingNavigationDetails(candidate.address, scope, { signal: params.signal }) };
    }));
    if (params.signal?.aborted) return { kind: 'unavailable', reason: 'cancelled' };
    let unavailableCount = 0;
    const targets: PendingNavigationTarget[] = [];
    for (const { candidate, result } of details) {
        if (!result || result.kind !== 'available') {
            unavailableCount++;
            continue;
        }
        const { session } = result;
        if (!areSessionAddressesEqual(normalizeSessionAddress(session.serverId, session.id), candidate.address)) {
            unavailableCount++;
            continue;
        }
        if (session.archivedAt != null || !isSessionPersonallyTrackedForViewer(session)) continue;
        const attention = resolveSessionPersonalAttentionForViewer(session, params.nowMs, result.messages);
        if (attention.presentation === 'status_only') {
            unavailableCount++;
            continue;
        }
        for (const request of result.requests) {
            const occurrence = { ...candidate.address, requestId: request.id,
                accountId: params.source.audienceScopes?.get(candidate.address.serverId)?.accountId,
                ...pendingRequestOccurrenceFacts(request) };
            if (params.answered?.occurrences.some(answered => matchesPendingRequestOccurrence(answered, occurrence))) continue;
            const reason = resolvePendingRequestAttentionReasonV1(request);
            if (attention.reasons.includes(reason) && isPendingNavigationRequestAnswerable(session, request)) {
                targets.push({ address: candidate.address, requestId: request.id, requestKind: request.kind,
                    ...(request.source ? { requestSource: request.source } : {}), createdAt: request.createdAt, occurrence });
            }
        }
    }
    const target = selectPendingNavigationTarget(targets);
    const selectedDetails = target ? details.find(({ candidate }) => areSessionAddressesEqual(candidate.address, target.address))?.result : null;
    return target && selectedDetails?.kind === 'available' ? { kind: 'target', ...target, unavailableCount, details: selectedDetails }
        : unavailableCount > 0 ? { kind: 'unavailable', reason: 'details_unavailable' } : { kind: 'none' };
}
