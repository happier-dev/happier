import * as React from 'react';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { readSessionArchivePending } from '@/sync/domains/session/listing/sessionArchiveState';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';

const EMPTY_HOME_KEYS: readonly string[] = Object.freeze([]);
const EMPTY_ARCHIVE_SCOPE = Object.freeze({ sessionArchiveOperations: EMPTY_HOME_KEYS });

/** Subscribe only to the pending bit for this exact Home-qualified Session. */
export function useSessionArchivePending(address: SessionAddress | null): boolean {
    const serverId = address?.serverId ?? null;
    const scope = React.useMemo(
        () => (serverId ? { sessionArchiveOperations: resolveSessionListHomeSubscriptionKeys(serverId) } : EMPTY_ARCHIVE_SCOPE),
        [serverId],
    );
    return useStorage(state => address ? readSessionArchivePending(state, address) : false, scope);
}
