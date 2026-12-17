import * as React from 'react';

import { readWidgetDescriptor, resolveWidgetInstanceTitle } from '@/components/widgets/widgetCatalog';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import type { SessionBoardItemState } from '@/sync/domains/session/board';
import {
    observeSessionSurfaceItem,
    readRetainedSessionSurfaceItem,
    type SessionSurfaceItemBinding,
} from '@/sync/domains/session/board/observeSessionSurfaceItem';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SessionSystemRecordObservationBase } from '@/sync/domains/sessionSystemRecords/observation';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { resolveSessionBoardItemTitle } from './sessionBoardItemPresentation';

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
function resolveOwnTitle(state: SessionBoardItemState): string | null {
    if (state.kind !== 'ready') return null;
    if (state.item.source.kind !== 'widget') return resolveSessionBoardItemTitle(state);
    const { instance } = state.item.source;
    return resolveWidgetInstanceTitle(instance, readWidgetDescriptor(null, instance.definition), {
        definitionState: 'loading', projectionPending: true,
    });
}

function readBindingTitle(binding: SessionSurfaceItemBinding | null | undefined): string | null {
    return binding?.status === 'ready' ? resolveOwnTitle(binding.item.state) : null;
}

function readRetainedBinding(address: Omit<SessionBoardItemTitleAddress, 'demanded'>, accountId?: string): SessionSurfaceItemBinding | null {
    const session = normalizeSessionAddress(address.serverId, address.sessionId);
    const retained = session ? getSyncSingleton().readSessionSystemRecordObservation(session) : null;
    if (!retained || (accountId !== undefined && retained.scope.accountId !== accountId)) return null;
    return readRetainedSessionSurfaceItem({ ...retained, itemId: address.itemId });
}

/** The title of an item this device already holds, read once. Starts no work. */
export function readSessionBoardItemTitle(address: Omit<SessionBoardItemTitleAddress, 'demanded'>): string | null {
    return readBindingTitle(readRetainedBinding(address));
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
    const retained = sync.readSessionSystemRecordObservation(session);
    if (retained) start(retained);
    else fireAndForget(sync.withSessionSystemRecordRuntime(session, async runtime => start({
        repository: runtime.repository,
        readCapabilities: () => runtime.readSession()?.access?.capabilities ?? null,
        readContentContext: runtime.readContentContext,
        isCurrent: runtime.isCurrent,
    })), { tag: 'SessionBoard.itemTitle' });
    return () => { stopped = true; release?.(); };
}

/**
 * The live titles of Board items open as their own destinations (tabs), in address order. Each demanded item is
 * one exact record read shared with the Board's own repository, never a Board inventory, so a restored background
 * tab is named without mounting its page and follows a rename.
 */
export function useSessionBoardItemTitles(addresses: readonly SessionBoardItemTitleAddress[]): readonly (string | null)[] {
    const serverIds = React.useMemo(() => addresses.map(address => address.serverId), [addresses]);
    const accounts = useServerCredentialAccountScopeBindings(serverIds);
    const source = React.useMemo(() => {
        const entries = addresses.map(address => ({
            address, account: accounts.get(resolveServerProfileScopeIdForIdentifier(address.serverId)),
            observed: undefined as SessionSurfaceItemBinding | undefined,
        }));
        let titles: readonly (string | null)[] = [];
        return {
            read() {
                const next = entries.map(({ address, account, observed }) => account?.isCurrent()
                    ? readBindingTitle(observed ?? readRetainedBinding(address, account.accountId)) : null);
                if (next.length !== titles.length || next.some((title, index) => title !== titles[index])) titles = next;
                return titles;
            },
            subscribe(listener: () => void) {
                const disposals: Array<() => void> = [];
                for (const entry of entries) {
                    const { address, account } = entry;
                    if (!address.demanded || !account?.isCurrent()) continue;
                    disposals.push(observeItem(address, account, (binding) => { entry.observed = binding; listener(); }));
                    const retirement = account.onRetire(listener);
                    disposals.push(() => retirement.dispose());
                }
                return () => { for (const dispose of disposals) dispose(); };
            },
        };
    }, [accounts, addresses]);
    return React.useSyncExternalStore(source.subscribe, source.read, source.read);
}
