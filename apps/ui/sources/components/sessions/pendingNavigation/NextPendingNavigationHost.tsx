import * as React from 'react';
import { usePendingNavigationProjection } from '@/activity/source/usePendingNavigationOverview';
import { nextPendingRequest } from '@/activity/source/nextPendingRequest';
import { navigateToPendingRequest } from '@/activity/source/navigateToPendingRequest';
import {
    clearPendingNavigationState,
    invokeNextPendingRequest,
    registerPendingNavigationRuntime,
    requestInboxEmptyFocus,
    type PendingNavigationInvocation,
    type PendingNavigationResult,
    type PendingNavigationUnavailableReason,
} from '@/activity/source/pendingNavigationRuntime';
import { useActivityActiveServer, useActivityAttentionStoreSelector } from '@/activity/source/useActivityAttentionSource';
import { storage } from '@/sync/domains/state/storageStore';
import { readOpenApprovalIdsForSession } from '@/sync/store/hooks';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import { captureActiveServerAccountScopeCurrentness, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getFocusedSessionAddress } from '@/sync/domains/session/sessionSurfaceVisibility';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';
import { InboxModelBoundary, useInboxModel, type InboxModel } from '@/hooks/inbox/useInboxModel';
import { openActionOperation, actionOperationPresentationCoordinator } from '@/components/inbox/actionOperations/actionOperationPresentationRuntime';
import { isInboxNeedsYouItem } from '@/components/inbox/inboxCounts';

const NOTICE_KEY = 'session.pending.next';

/** Mounted navigation port shared by Actions, global keys and the Session pill. */
export function NextPendingNavigationHost() {
    const router = useRouter();
    // Rendering needs only which Homes hold pending requests (to bind their scopes), from the one
    // shared pending projection; the whole Activity source is read at invoke time, so a Session
    // update elsewhere does not redraw the host.
    const selectSource = useActivityAttentionStoreSelector(false);
    const activeServerId = useActivityActiveServer().serverId;
    const pending = usePendingNavigationProjection();
    const homeIdsRef = React.useRef<readonly (string | null | undefined)[]>([]);
    const homeIds = React.useMemo(() => {
        const next = [activeServerId, ...pending.candidates.map(candidate => candidate.address.serverId)];
        const previous = homeIdsRef.current;
        if (next.length === previous.length && next.every((id, index) => id === previous[index])) return previous;
        homeIdsRef.current = next;
        return next;
    }, [activeServerId, pending.candidates]);
    const bindings = useServerCredentialAccountScopeBindings(homeIds);
    const readSource = React.useCallback(() => ({
        ...selectSource(storage.getState()),
        audienceScopes: new Map([...bindings].map(([serverId, binding]) => [serverId, binding.scope])),
    }), [bindings, selectSource]);
    const frameRef = React.useRef({ readSource, bindings, router });
    frameRef.current = { readSource, bindings, router };
    const mountedRef = React.useRef(false);
    const [inFlightRef] = React.useState(() => ({ current: new Set<Readonly<{ controller: AbortController; homeId: string | null }>>() }));
    const [inboxReaders] = React.useState(() => ({ current: new Set<(model: InboxModel | null) => void>() }));
    const [inboxDemand, setInboxDemand] = React.useState(false);
    const publishInbox = React.useCallback((model: InboxModel) => {
        for (const read of [...inboxReaders.current]) read(model);
    }, []);
    const readInbox = React.useCallback((signal: AbortSignal) => new Promise<InboxModel | null>(resolve => {
        const finish = (model: InboxModel | null) => {
            signal.removeEventListener('abort', abort);
            inboxReaders.current.delete(finish);
            if (mountedRef.current && inboxReaders.current.size === 0) setInboxDemand(false);
            resolve(model);
        };
        const abort = () => finish(null);
        if (signal.aborted) { resolve(null); return; }
        inboxReaders.current.add(finish);
        signal.addEventListener('abort', abort, { once: true });
        setInboxDemand(true);
    }), []);

    const invoke = React.useCallback(async (options: PendingNavigationInvocation): Promise<PendingNavigationResult> => {
        const ownerScope = getActiveServerAccountScope();
        if (options.signal?.aborted || (options.expectedServerId && (!ownerScope
            || !areServerProfileIdentifiersEquivalent(options.expectedServerId, ownerScope.serverId)))) {
            return { status: 'unavailable', reason: options.signal?.aborted ? 'cancelled' : 'scope_changed' };
        }
        const frame = frameRef.current;
        let source = frame.readSource();
        const lifetime = captureActiveServerAccountScopeCurrentness();
        const controller = new AbortController();
        const abort = () => { controller.abort(); };
        const attempt = { controller, homeId: ownerScope?.serverId ?? source.activeServerId ?? null };
        inFlightRef.current.add(attempt);
        const retirement = lifetime.onRetire(abort);
        options.signal?.addEventListener('abort', abort, { once: true });
        let targetRetirement: Readonly<{ dispose(): void }> | undefined;
        const isCurrent = () => mountedRef.current && !controller.signal.aborted && lifetime.isCurrent();
        const unavailable = (reason: PendingNavigationUnavailableReason): PendingNavigationResult => {
            if (isCurrent() && !options.afterAnswer) publishPresentationNotice({ key: NOTICE_KEY, severity: 'warning', message: t('pendingNavigation.unavailableBody') });
            return { status: 'unavailable', reason };
        };
        try {
            if (!isCurrent()) return unavailable('scope_changed');
            if (!source.isDataReady) return unavailable('not_ready');
            const inbox = await readInbox(controller.signal);
            if (!inbox || !isCurrent()) return unavailable(options.signal?.aborted ? 'cancelled' : 'scope_changed');
            const readyFrame = frameRef.current;
            source = readyFrame.readSource();
            const excluding = options.excluding === undefined ? getFocusedSessionAddress() : options.excluding;
            const onScreenSession = options.excludingAnsweredRequests?.address ?? excluding;
            const selected = await nextPendingRequest({
                source,
                inbox,
                nowMs: Date.now(),
                excluding,
                onScreenApprovalIds: onScreenSession ? readOpenApprovalIdsForSession(storage.getState(), onScreenSession) : undefined,
                excludingAnsweredRequests: options.excludingAnsweredRequests,
                excludingItem: options.excludingItem,
                signal: controller.signal,
            });
            if (!isCurrent()) return unavailable(options.signal?.aborted ? 'cancelled' : 'scope_changed');
            if (selected.kind === 'none') {
                if (!inbox.isComplete) return unavailable('details_unavailable');
                frameRef.current.router.push('/inbox');
                requestInboxEmptyFocus();
                return { status: 'none' };
            }
            if (selected.kind === 'unavailable') return unavailable(selected.reason);
            // A failed operation opens as a dialog and then counts as seen. An answer to something else must do
            // neither, so that move ends at the list, where the failure still has its row.
            if (selected.kind === 'operation' && options.afterAnswer) {
                frameRef.current.router.push('/inbox');
                return { status: 'none' };
            }
            if (selected.kind === 'item' || selected.kind === 'operation') {
                // A Needs you pane opens the row beside its list; elsewhere the row's own page opens.
                if (selected.kind === 'item') {
                    if (options.openItem) options.openItem(selected.item.focus);
                    else frameRef.current.router.push(selected.item.pageRoute as Href);
                } else {
                    openActionOperation(selected.entry.operation);
                    for (const attempt of selected.entry.attempts ?? []) if (attempt !== selected.entry.operation) {
                        actionOperationPresentationCoordinator.acknowledgePresented(attempt);
                    }
                }
                clearPendingNavigationState();
                if (selected.unavailableCount > 0) publishPresentationNotice({ key: NOTICE_KEY, severity: 'warning',
                    message: t('pendingNavigation.skippedUnavailable', { count: selected.unavailableCount }) });
                return { status: 'opened' };
            }
            const binding = readyFrame.bindings.get(selected.address.serverId);
            if (!binding?.isCurrent()) return unavailable('scope_changed');
            targetRetirement = binding.onRetire(abort);
            const result = await navigateToPendingRequest({
                target: selected,
                details: selected.details,
                source,
                nowMs: Date.now(),
                signal: controller.signal,
                openRoute: (route) => {
                    if (!isCurrent() || !binding.isCurrent()) throw new Error('Pending navigation retired before opening');
                    if (options.openItem) options.openItem(selected.item.focus);
                    else frameRef.current.router.push(route as Href);
                },
            });
            // A committed cross-Home route intentionally changes the active Home.
            // Its landing survives that switch; only uncommitted work is fenced.
            if (result.status === 'opened') {
                if (mountedRef.current && selected.unavailableCount > 0) publishPresentationNotice({
                    key: NOTICE_KEY,
                    severity: 'warning',
                    message: t('pendingNavigation.skippedUnavailable', { count: selected.unavailableCount }),
                });
                return result;
            }
            return isCurrent() ? unavailable(result.status === 'unavailable' ? result.reason ?? 'target_unavailable' : 'target_unavailable')
                : unavailable('scope_changed');
        } catch {
            return unavailable(isCurrent() ? 'navigation_failed' : options.signal?.aborted ? 'cancelled' : 'scope_changed');
        } finally {
            targetRetirement?.dispose();
            retirement.dispose();
            options.signal?.removeEventListener('abort', abort);
            inFlightRef.current.delete(attempt);
        }
    // Workspace navigation replaces its router as destinations change. The
    // app-shell registration must survive that update: unregistering clears
    // the landing before its answer control can hydrate, and the Next offer.
    }, []);

    React.useEffect(() => {
        mountedRef.current = true;
        const unregister = registerPendingNavigationRuntime(invoke);
        const unsubscribe = subscribeHomeCredentialChange(({ serverId }) => {
            clearPendingNavigationState(serverId);
            for (const attempt of inFlightRef.current) {
                if (attempt.homeId && areServerProfileIdentifiersEquivalent(attempt.homeId, serverId)) attempt.controller.abort();
            }
        });
        return () => {
            mountedRef.current = false;
            for (const attempt of inFlightRef.current) attempt.controller.abort();
            unsubscribe();
            unregister();
        };
    }, [invoke]);
    // The person pressed the key: when nothing waits, say so once, quietly, where they are (Find lab `fnext` ST).
    // Actions and MCP callers get the typed `none` instead; their result never interrupts the screen.
    useKeyboardShortcutHandlers({ 'session.pending.next': () => {
        void invokeNextPendingRequest().then((result) => {
            if (result.status !== 'none' || !mountedRef.current) return;
            publishPresentationNotice({ key: NOTICE_KEY, severity: 'info', message: t('pendingNavigation.nothingWaiting') });
        });
    } });
    return inboxDemand ? <InboxModelBoundary hydratePendingRequests={false}><PendingNavigationInboxRead onReady={publishInbox} /></InboxModelBoundary> : null;
}

function PendingNavigationInboxRead({ onReady }: Readonly<{ onReady: (model: InboxModel) => void }>) {
    const model = useInboxModel();
    React.useEffect(() => {
        // The Inbox keeps available rows visible while another source loads.
        if (model.items.some(isInboxNeedsYouItem) || model.actionOperationEntries.length > 0 || !model.isLoading) onReady(model);
    }, [model, onReady]);
    return null;
}
