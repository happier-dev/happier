import * as React from 'react';

import { readWidgetDescriptor, resolveWidgetInstanceTitle } from '@/components/widgets/widgetCatalog';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import {
    observeSessionSurfaceItem,
    readRetainedSessionSurfaceItem,
    type SessionSurfaceItemBinding,
} from '@/sync/domains/session/board/observeSessionSurfaceItem';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SessionSystemRecordObservationBase } from '@/sync/domains/sessionSystemRecords/observation';
import { isTransientSessionSystemRecordFailure } from '@/sync/domains/sessionSystemRecords/transport';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { resolveSessionBoardItemMark, resolveSessionBoardItemTitle } from './sessionBoardItemPresentation';

export type SessionBoardItemTitleAddress = Readonly<{
    serverId: string | null;
    sessionId: string;
    itemId: string;
    /** Read the item when nothing on this device holds it yet; otherwise only a held item names it. */
    demanded: boolean;
}>;

/**
 * The name an item gives its own destination, or null while only the Board can name it: an item that is
 * loading, locked, removed or refused, or a widget whose declaration this reader does not have (its stored
 * title is then only a local id).
 */
function readBindingPresentation(binding: SessionSurfaceItemBinding | null | undefined) {
    if (binding?.status !== 'ready' || binding.item.state.kind !== 'ready') return null;
    const state = binding.item.state;
    const mark = resolveSessionBoardItemMark(state);
    if (state.item.source.kind !== 'widget') return { title: resolveSessionBoardItemTitle(state), icon: mark };
    const { instance } = state.item.source;
    const descriptor = readWidgetDescriptor(null, instance.definition);
    return {
        title: resolveWidgetInstanceTitle(instance, descriptor, { definitionState: 'loading', projectionPending: true }),
        icon: descriptor?.icon ?? mark,
    };
}

type SessionBoardItemTabPresentation = ReturnType<typeof readBindingPresentation>;

function readRetainedBinding(address: Omit<SessionBoardItemTitleAddress, 'demanded'>, accountId?: string): SessionSurfaceItemBinding | null {
    const session = normalizeSessionAddress(address.serverId, address.sessionId);
    const retained = session ? getSyncSingleton().readSessionSystemRecordObservation(session) : null;
    if (!retained || (accountId !== undefined && retained.scope.accountId !== accountId)) return null;
    return readRetainedSessionSurfaceItem({ ...retained, itemId: address.itemId });
}

/** The presentation of an item this device already holds, read once. Starts no work. */
export function readSessionBoardItemTabPresentation(address: Omit<SessionBoardItemTitleAddress, 'demanded'>): SessionBoardItemTabPresentation {
    return readBindingPresentation(readRetainedBinding(address));
}

function observeItem(
    address: SessionBoardItemTitleAddress,
    account: ServerCredentialAccountScopeBinding,
    onChange: (binding: SessionSurfaceItemBinding) => void,
): () => void {
    const session = normalizeSessionAddress(address.serverId, address.sessionId);
    if (!session) return () => undefined;
    let stopped = false;
    let release: (() => void) | undefined;
    const start = (runtime: Omit<SessionSystemRecordObservationBase, 'session'>) => {
        if (stopped || !account.isCurrent() || runtime.repository.scope.accountId !== account.accountId) return;
        release = observeSessionSurfaceItem({
            session, itemId: address.itemId, onChange,
            repository: runtime.repository,
            readCapabilities: runtime.readCapabilities,
            readContentContext: runtime.readContentContext,
            isCurrent: () => !stopped && runtime.isCurrent(),
        });
    };
    const sync = getSyncSingleton();
    const acquire = async () => {
        if (stopped || !account.isCurrent()) return;
        const retained = sync.readSessionSystemRecordObservation(session);
        if (retained) {
            start(retained);
            return;
        }
        const result = await sync.withSessionSystemRecordRuntime(session, async runtime => start({
            repository: runtime.repository,
            readCapabilities: () => runtime.readSession()?.access?.capabilities ?? null,
            readContentContext: runtime.readContentContext,
            isCurrent: runtime.isCurrent,
        }));
        if (stopped || !account.isCurrent() || !isTransientSessionSystemRecordFailure(result)) return;
        // Once the record observer starts it owns refreshes. Only a cold runtime miss needs this wake.
        release = subscribeHomeAccountChange(event => {
            if (event.source !== 'connected') return;
            release?.();
            release = undefined;
            fireAndForget(acquire(), { tag: 'SessionBoard.itemTitle' });
        }, { serverIds: [session.serverId], reconnect: { readNotCurrent: account.isCurrent } });
    };
    fireAndForget(acquire(), { tag: 'SessionBoard.itemTitle' });
    return () => {
        stopped = true;
        release?.();
        release = undefined;
    };
}

/**
 * The live titles of Board items open as their own destinations (tabs), in address order. Each demanded item is
 * one exact record read shared with the Board's own repository, never a Board inventory, so a restored background
 * tab is named without mounting its page and follows a rename.
 */
export function useSessionBoardItemTabPresentations(addresses: readonly SessionBoardItemTitleAddress[]): readonly SessionBoardItemTabPresentation[] {
    const serverIds = React.useMemo(() => addresses.map(address => address.serverId), [addresses]);
    const accounts = useServerCredentialAccountScopeBindings(serverIds);
    const source = React.useMemo(() => {
        const entries = addresses.map(address => ({
            address, account: accounts.get(resolveServerProfileScopeIdForIdentifier(address.serverId)),
            observed: undefined as SessionSurfaceItemBinding | undefined,
        }));
        let presentations: readonly SessionBoardItemTabPresentation[] = [];
        return {
            read() {
                const next = entries.map(({ address, account, observed }) => account?.isCurrent()
                    ? readBindingPresentation(observed ?? readRetainedBinding(address, account.accountId)) : null);
                if (next.length !== presentations.length || next.some((item, index) =>
                    item?.title !== presentations[index]?.title || item?.icon !== presentations[index]?.icon)) presentations = next;
                return presentations;
            },
            subscribe(listener: () => void) {
                const disposals: Array<() => void> = [];
                for (const entry of entries) {
                    const { address, account } = entry;
                    if (!address.demanded || !account?.isCurrent()) continue;
                    const stop = observeItem(address, account, (binding) => { entry.observed = binding; listener(); });
                    const retirement = account.onRetire(() => { stop(); listener(); });
                    disposals.push(() => { retirement.dispose(); stop(); });
                }
                return () => { for (const dispose of disposals) dispose(); };
            },
        };
    }, [accounts, addresses]);
    return React.useSyncExternalStore(source.subscribe, source.read, source.read);
}
