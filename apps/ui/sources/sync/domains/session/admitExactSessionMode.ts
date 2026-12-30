import { admitReportedSessionMode } from '@happier-dev/sync-client';

import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { readSessionListRowForServerId } from './listing/sessionListRowStateLookup';

/** Exact reads and writes share the currently applied list row for their Home. */
export function admitExactSessionMode(input: Parameters<typeof admitReportedSessionMode>[0] & Readonly<{
    serverId?: string | null;
    sessionId: string;
}>): 'plain' | 'e2ee' {
    return admitReportedSessionMode({
        ...input,
        admittedE2ee: input.admittedE2ee || (input.reported === 'plain' && Boolean(input.serverId)
            && readSessionListRowForServerId(readRegisteredStorageState()?.sessionListRowsByServerId,
                input.serverId, input.sessionId)?.encryptionMode === 'e2ee'),
    });
}
