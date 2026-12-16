import type { AccountSecurityGetResponseV1 } from '@happier-dev/protocol/auth/accountSecurity';

import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';

/**
 * The one client-side holder of the Account Security projection (encryption mode, sign-in email,
 * password enrolment) for the signed-in Account on the focused Home.
 *
 * Every reader goes through `readAccountSecurityProjection`, so concurrent readers of the same scope
 * (the Account page and the security page, or a remount) share one request, and a page that opens
 * after a read starts from the last-known answer instead of an empty section. It is memory-only and
 * holds one scope: a projection read for one Account/Home is never offered to another.
 */
type Entry = {
    scopeKey: string;
    projection: AccountSecurityGetResponseV1 | null;
    projectionCurrent: boolean;
    dispose(): void;
    inFlight: Promise<AccountSecurityGetResponseV1> | null;
    /** Sequence of the newest read; only the newest read may replace the last-known answer. */
    latest: number;
};

let entry: Entry | null = null;

function openEntry(scopeKey: string): Entry {
    entry?.dispose();
    const serverId = scopeKey.slice(0, scopeKey.indexOf('\u0000'));
    const lifetime = captureActiveServerAccountScopeCurrentness();
    const current: Entry = {
        scopeKey, projection: null, projectionCurrent: false, inFlight: null, latest: 0,
        dispose() {
            stopChanges();
            retirement.dispose();
            if (entry === current) entry = null;
        },
    };
    const stopChanges = subscribeHomeAccountChange(event => {
        if (!areServerProfileIdentifiersEquivalent(event.serverId, serverId)) return;
        // The focused Home's consumed page carries the committed change after its socket wake.
        if (event.source === 'socket' && event.changesCatchUp) return;
        // Security mutations publish the Account row. A Settings-document-only write has its own signal.
        if (event.settingsDocumentChange === 'only') return;
        if (event.changeKinds && (!event.changeKinds.includes('account')
            || (event.entityIds && !event.entityIds.includes('self')))) return;
        current.projectionCurrent = false;
        current.latest += 1;
        current.inFlight = null;
    });
    const retirement = lifetime.onRetire(() => current.dispose());
    entry = current;
    return current;
}

export function accountSecurityProjectionScopeKey(serverId: string, accountId: string): string {
    return `${serverId}\u0000${accountId}`;
}

/** The last projection read for this exact scope, or null. */
export function getLastKnownAccountSecurityProjection(scopeKey: string): AccountSecurityGetResponseV1 | null {
    return entry?.scopeKey === scopeKey ? entry.projection : null;
}

/**
 * Reads the settled projection for `scopeKey` or joins a read already in flight for that scope. The
 * answer becomes the scope's last-known projection. A failure leaves the last-known answer in place
 * for the caller to decide how to present it; it never clears it to an empty state.
 */
export function readAccountSecurityProjection(
    scopeKey: string,
    read: (signal: AbortSignal) => Promise<AccountSecurityGetResponseV1>,
    options: Readonly<{ fresh?: boolean }> = {},
): Promise<AccountSecurityGetResponseV1> {
    const current = entry?.scopeKey === scopeKey ? entry : openEntry(scopeKey);
    // A read after a mutation must not join a read that started before it.
    if (options.fresh !== true) {
        if (current.inFlight) return current.inFlight;
        if (current.projectionCurrent && current.projection) return Promise.resolve(current.projection);
    }
    current.projectionCurrent = false;
    const sequence = ++current.latest;
    const lifetime = captureActiveServerAccountScopeCurrentness();
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => {
        if (current.latest === sequence) current.inFlight = null;
        controller.abort();
    });
    const load = async () => {
        const projection = await read(controller.signal);
        if (entry === current && current.latest === sequence && lifetime.isCurrent()) {
            current.projection = projection;
            current.projectionCurrent = true;
        }
        return projection;
    };
    const request = load().finally(() => {
        retirement.dispose();
        if (current.inFlight === request) current.inFlight = null;
    });
    if (!controller.signal.aborted) current.inFlight = request;
    return request;
}

/** Test seam: forget every held projection. */
export function resetAccountSecurityProjectionStoreForTests(): void {
    entry?.dispose();
}
