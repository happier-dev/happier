import { parseSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { parseProjectPaneScopeId } from '@/components/projects/detail/projectPaneScope';
import { readLocalAccountPresentation } from '@/sync/domains/scope/activeServerAccountScope';
import { readCurrentServerCredentialAccountScopeResolution } from '@/sync/domains/scope/serverCredentialAccountScope';
import { createServerAccountScope, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';

/**
 * Whose pane this is now: the Account signed in to the Session's or Project's Home, and the active Account for a pane
 * that names no Home. Null while that Account is not known yet.
 */
export function readPaneOwnerAccount(scopeId: string): ServerAccountScope | null {
    const homeId = parseSessionPaneScopeId(scopeId)?.address?.serverId ?? parseProjectPaneScopeId(scopeId)?.serverId;
    const active = readRegisteredStorageState()?.profileScope ?? readLocalAccountPresentation()?.profileScope ?? null;
    if (!homeId) return active;
    const accountId = active && areServerProfileIdentifiersEquivalent(active.serverId, homeId) ? active.accountId
        : readCurrentServerCredentialAccountScopeResolution(homeId)?.scope.accountId;
    return createServerAccountScope(homeId, accountId);
}

export function isSamePaneOwner(a: ServerAccountScope, b: ServerAccountScope | null): boolean {
    return b !== null && a.accountId === b.accountId && areServerProfileIdentifiersEquivalent(a.serverId, b.serverId);
}
