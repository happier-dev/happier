import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { shallow } from 'zustand/shallow';
import { readSessionStateFieldFromMetadata } from '@happier-dev/agents';
import type { RegistryItemPointerV1 } from '@happier-dev/protocol/registries';

import type { Href } from '@/components/appShell/workspace/destinationRoute';
import { buildBotsRosterQueryHomes } from '@/components/sessions/bots/botsRosterQueryHomes';
import { projectSessionSelectionRows, type SessionSelectionCandidate } from '@/components/sessions/selection/projectSessionSelectionRows';
import { SessionChooserModal } from '@/components/sessions/selection/SessionChooserModal';
import { sortSessionSelectionCandidates } from '@/components/sessions/selection/sortSessionSelectionCandidates';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionListRowsForServerId, resolveSessionListHomeKey, resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { useSessionListQueryHomeStates } from '@/sync/domains/session/listing/useSessionListQuerySourceState';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useStorage } from '@/sync/domains/state/storage';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { serverFetch } from '@/sync/http/client';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotsForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

const NO_COPIES: readonly SessionSelectionCandidate[] = [];

/** The roster finds candidates; the saved Bot's owner metadata records the exact Store release it came from. */
export function useStoreBotCopies(scope: ServerAccountScope | null, source: RegistryItemPointerV1 | null) {
    const serverId = source ? scope?.serverId ?? null : null;
    const homes = React.useMemo(() => serverId === null ? [] : buildBotsRosterQueryHomes([serverId]).map(home => ({
        ...home, readMode: 'complete' as const, queryMembership: 'rowOnly' as const,
    })), [serverId]);
    const query = useSessionListQueryHomeStates({ enabled: serverId !== null, homes });
    const home = resolveSessionListHomeKey(query.statesByServerId, serverId);
    const queryState = home ? query.statesByServerId[home] : undefined;
    const addresses = query.coverageComplete ? queryState?.addresses : undefined;
    const queryFailed = !query.coverageComplete && (queryState?.phase === 'error' || queryState?.phase === 'offline'
        || queryState?.phase === 'not_selected' || (queryState?.phase === 'ready' && !queryState.hasNext && !queryState.attentionHasNext));
    const rowScope = React.useMemo(() => ({
        sessionListBotRowsByServerId: resolveSessionListHomeSubscriptionKeys(serverId),
    }), [serverId]);
    const sessionIds = useStorage(useShallow(state => {
        const rows = readSessionListRowsForServerId(state.sessionListBotRowsByServerId, serverId);
        // A Bot's Store provenance is set at creation. Activity and metadata updates leave membership alone.
        return new Set((addresses ?? []).flatMap(({ sessionId }) => {
            const row = rows?.[sessionId];
            return row && row.owner === undefined && isSessionAccessOwner(row.access, row.accessLevel) ? [sessionId] : [];
        }));
    }), rowScope);
    const [attempt, retryRead] = React.useReducer((value: number) => value + 1, 0);
    const lifetime = useActiveServerAccountScopeLifetime(serverId !== null);
    const recipient = scope && lifetime && areServerAccountScopesEqual(lifetime.scope, scope) ? lifetime : null;
    const { sourceId, itemId, version } = source ?? {};
    const context = React.useMemo(() => recipient && sourceId !== undefined && itemId !== undefined && version !== undefined
        ? { recipient, sourceId, itemId, version } : null, [recipient, sourceId, itemId, version]);
    const [settled, setSettled] = React.useState<{
        context: NonNullable<typeof context>; sessionIds: ReadonlySet<string>; attempt: number;
        copies: readonly SessionSelectionCandidate[]; failed?: true;
    } | null>(null);
    const previous = settled?.context === context ? settled : null;
    const currentRead = previous !== null && previous.attempt === attempt && shallow(previous.sessionIds, sessionIds);
    React.useEffect(() => {
        if (!context || sessionIds.size === 0 || currentRead) return;
        const { recipient } = context;
        const controller = new AbortController();
        const signal = controller.signal;
        const retirement = recipient.onRetire(() => controller.abort());
        const isCurrent = () => !signal.aborted && recipient.isCurrent();
        void runWithServerRequestAuthorityForServerAccountScope({ scope: recipient.scope, activeRequest: serverFetch, signal },
            authority => readSessionSnapshotsForAuthority({ authority, sessionIds: [...sessionIds],
                ownerMetadataOnly: true, includeTurns: false, includeMetadataTupleMutationSnapshot: false, signal, isCurrent }))
            .then(results => {
                const copies = [...results.values()].flatMap(result => {
                    if (!result.ok) throw result.error;
                    const { session } = result.snapshot;
                    const metadata = readSessionOwnerMetadataView(session);
                    const instance = metadata && readSessionStateFieldFromMetadata(metadata, 'intent.templateInstance');
                    const pointer = instance?.source.kind === 'registry' ? instance.source.registryItem : null;
                    return pointer?.sourceId === context.sourceId && pointer.itemId === context.itemId && pointer.version === context.version
                        ? [{ ...session, serverId: recipient.scope.serverId }] : [];
                });
                if (isCurrent()) setSettled({ context, sessionIds, attempt, copies });
            }).catch(() => {
                if (isCurrent()) setSettled({ context, sessionIds, attempt, copies: NO_COPIES, failed: true });
            });
        return () => { controller.abort(); retirement.dispose(); };
    }, [context, sessionIds, attempt, currentRead]);
    const copies = React.useMemo(() => {
        if (!previous) return NO_COPIES;
        return query.coverageComplete && !currentRead ? previous.copies.filter(copy => sessionIds.has(copy.id)) : previous.copies;
    }, [previous, query.coverageComplete, currentRead, sessionIds]);
    return {
        copies,
        resolving: serverId !== null && copies.length === 0 && (!query.coverageComplete && !queryFailed
            || context !== null && sessionIds.size > 0 && !currentRead),
        retry: queryFailed ? () => fireAndForget(query.retry(), { tag: 'StoreBotCopies.retryRoster' })
            : currentRead && previous.failed ? retryRead : null,
    };
}

export function openStoreBotCopy(
    copies: readonly SessionSelectionCandidate[], scope: ServerAccountScope, openRoute: (href: Href) => void,
): void {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime || !areServerAccountScopesEqual(lifetime.scope, scope)) return;
    const open = (address: SessionAddress) => {
        if (lifetime.isCurrent()) openRoute(buildScopedSessionRouteHref(address));
    };
    const [first, second] = copies;
    if (!first) return;
    if (!second) {
        open({ serverId: scope.serverId, sessionId: first.id });
        return;
    }
    const rows = projectSessionSelectionRows(sortSessionSelectionCandidates(copies));
    Modal.show({
        component: SessionChooserModal, closeOnBackdrop: true,
        props: {
            title: t('botTemplates.yourCopy'), testID: 'store.botTemplate:copies',
            searchPlaceholder: t('screenCapture.chooser.search'), emptyStateLabel: t('screenCapture.chooser.empty'),
            readPage: { serverId: scope.serverId, read: async () => ({ rows, nextCursor: null, isSessionCurrent: lifetime.isCurrent }) },
            onSelectSession: open, onDismiss: () => undefined,
        },
    });
}
