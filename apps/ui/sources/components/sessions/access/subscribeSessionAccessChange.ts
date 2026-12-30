import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

/** The Home's content-free wake for a Session's access. Its next read decides what changed. */
export function subscribeSessionAccessChange(
    serverId: string,
    sessionId: string,
    refresh: () => void,
): () => void {
    return subscribeHomeAccountChange(event => {
        if (event.sessionAccessAffects === false || !areServerProfileIdentifiersEquivalent(event.serverId, serverId)) return;
        // A named page wakes only the Sessions it names. An absent page is a conservative wake.
        if (event.entityIds && !event.entityIds.includes(sessionId)) return;
        refresh();
    }, { reconnect: 'refresh' });
}
