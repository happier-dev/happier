import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SessionSystemRecordObservationBase } from '@/sync/domains/sessionSystemRecords/observation';
import {
    isTransientSessionSystemRecordFailure,
    projectSessionSystemRecordFetchFailure,
} from '@/sync/domains/sessionSystemRecords/transport';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

import { observeSessionSurfaceItem, type SessionSurfaceItemBinding } from './observeSessionSurfaceItem';

/** Acquire an exact Session item for callers that observe a variable list of addresses. */
export function observeAddressedSessionSurfaceItem(input: Readonly<{
    session: SessionAddress;
    itemId: string;
    account: ServerAccountScopeLifetime;
    onChange: (binding: SessionSurfaceItemBinding) => void;
}>): () => void {
    const { session, itemId, account, onChange } = input;
    const sync = getSyncSingleton();
    let stopped = false;
    let release: (() => void) | undefined;
    const isCurrent = () => !stopped && account.isCurrent();
    const emit = (binding: SessionSurfaceItemBinding) => { if (isCurrent()) onChange(binding); };
    const start = (runtime: Omit<SessionSystemRecordObservationBase, 'session'>) => {
        if (!isCurrent()) return;
        if (runtime.repository.scope.accountId !== account.scope.accountId) {
            emit({ status: 'unavailable', reason: 'forbidden' });
            return;
        }
        release = observeSessionSurfaceItem({
            ...runtime, session, itemId, onChange: emit, isCurrent: () => isCurrent() && runtime.isCurrent(),
        });
    };
    async function acquire() {
        if (!isCurrent()) return;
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
        })).catch(projectSessionSystemRecordFetchFailure);
        if (!isCurrent() || result.status === 'ok') return;
        emit({ status: 'unavailable', reason: result.status });
        if (!isTransientSessionSystemRecordFailure(result)) return;
        // The record observer takes over refreshes once the runtime opens.
        release = subscribeHomeAccountChange(event => {
            if (event.source !== 'connected') return;
            release?.();
            release = undefined;
            void acquire();
        }, { serverIds: [session.serverId], reconnect: { readNotCurrent: isCurrent } });
    }
    void acquire();
    return () => {
        stopped = true;
        release?.();
        release = undefined;
    };
}
