import { isRuntimeFeatureEnabled } from '@/sync/domains/features/featureDecisionInputs';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { readHomeAccountDepartures, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { SessionListPageSource } from '@/sync/engine/sessions/sessionHttpCompat';

import { fetchSessionListQueryPageForHome, isSessionListQueryHomeOnline } from './sessionListQueryRuntime';

/** A same-Home reference can target any accessible, unarchived Session. */
export async function resolveAccessibleSessionListSourceForHome(
    serverId: string,
    signal: AbortSignal,
): Promise<SessionListPageSource> {
    const supportsQuery = await isRuntimeFeatureEnabled({
        featureId: 'sessions.filteredListing', scope: { scopeKind: 'spawn', serverId }, signal,
    });
    if (!supportsQuery) return { kind: 'ordinary', path: '/v2/sessions', allowV1Fallback: true };
    return { kind: 'query', allowV1Fallback: false, body: {
        v: 1, storage: 'active', includeInactive: true, scope: 'all_accessible', attention: 'any',
        audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, includeAttention: false,
    } };
}

// Keep the first-page answer for this Account, including a successful empty page.
const referencePageReads = new Map<string, { accountRevision: number; read: Promise<boolean> }>();

async function readReferencePage(serverId: string, accountRevision: number): Promise<boolean> {
    const controller = new AbortController();
    const stop = subscribeHomeCredentialChange((event, { accountLeft }) => {
        if (accountLeft && resolveServerProfileScopeIdForIdentifier(event.serverId) === serverId) {
            controller.abort();
        }
    });
    try {
        const source = await resolveAccessibleSessionListSourceForHome(serverId, controller.signal);
        if (controller.signal.aborted) return false;
        const result = await fetchSessionListQueryPageForHome(serverId, {
            source,
            membership: 'rowOnly',
            hydration: 'required',
            signal: controller.signal,
        });
        return result.current && readHomeAccountDepartures(serverId) === accountRevision;
    } catch {
        // An unavailable page can be retried by a later picker query.
        return false;
    } finally {
        stop();
    }
}

function waitForReferencePage(read: Promise<boolean>, signal?: AbortSignal): Promise<boolean> {
    if (!signal) return read;
    if (signal.aborted) return Promise.resolve(false);
    return new Promise(resolve => {
        const stopWaiting = () => resolve(false);
        signal.addEventListener('abort', stopWaiting, { once: true });
        void read.then(current => {
            signal.removeEventListener('abort', stopWaiting);
            resolve(current);
        });
    });
}

/** Populate the canonical rows for a cold reference picker. Keys only cancel their own wait. */
export async function ensureAccessibleSessionListReferenceRowsForHome(
    serverId: string,
    signal?: AbortSignal,
): Promise<boolean> {
    const home = resolveServerProfileScopeIdForIdentifier(serverId);
    if (!home || signal?.aborted || !isSessionListQueryHomeOnline(home)) return false;
    const accountRevision = readHomeAccountDepartures(home);
    const existing = referencePageReads.get(home);
    let read = existing?.accountRevision === accountRevision ? existing.read : undefined;
    if (!read) {
        const started = readReferencePage(home, accountRevision).then(current => {
            if (!current && referencePageReads.get(home)?.read === started) referencePageReads.delete(home);
            return current;
        });
        referencePageReads.set(home, { accountRevision, read: started });
        read = started;
    }
    const current = await waitForReferencePage(read, signal);
    return current && !signal?.aborted && readHomeAccountDepartures(home) === accountRevision;
}
