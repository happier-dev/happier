import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { loadAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { loadAccountProfile } from '@/sync/domains/state/accountProfilePersistence';
import { parseToken } from '@/utils/auth/parseToken';
import { formatAccountDisplayName } from './domains/account/formatAccountDisplayName';
import { activateLocalAccountPresentation } from './domains/scope/activeServerAccountScope';
import { getServerProfileById } from './domains/server/serverProfiles';
import { getActiveServerSnapshot } from './domains/server/serverRuntime';
import {
    createAccountSettingsScope,
    type AccountSettingsScope,
} from './domains/settings/scope/accountSettingsScope';
import { settingsParse } from './domains/settings/settings';
import { loadAuthoringMemoryProjection } from './domains/state/authoringMemoryPersistence';
import { readWarmMachineDisplays } from './domains/state/machineDisplayWarmCacheAdapters';
import { loadProfile as loadPersistedProfile } from './domains/state/profilePersistence';
import { storage } from './domains/state/storage';
import { buildSessionListRenderableFromCacheEntry } from './domains/state/warmCacheAdapters';
import {
    loadMachineDisplayWarmCacheEntries,
    loadSessionListWarmCacheEntries,
    preparePluginUiProjectionWarmCacheEntries,
    resolveWarmCacheAccountScope,
    setWarmCacheAccountScope,
} from './domains/state/warmCachePersistence';
import type { SyncServerTarget } from './sync';
import { registerSyncLocalHydrator } from './syncLocalHydratorRegistry';

export function hydrateAuthoringMemoryProjection(scope: AccountSettingsScope): void {
    const projection = loadAuthoringMemoryProjection(scope);
    if (projection) storage.getState().applyAuthoringMemory(projection);
    else storage.getState().resetAuthoringMemory();
}

export function hydrateWarmCachesForServer(options?: Readonly<{
    serverId?: string;
    accountId?: string;
    preserveFetchedState?: boolean;
    hasFetchedSessionsSnapshot?: boolean;
}>): void {
    const serverId = options?.serverId
        ?? String(getActiveServerSnapshot().serverId ?? '').trim();
    const accountId = options?.accountId ?? resolveWarmCacheAccountScope(loadPersistedProfile().id);
    if (!serverId || !accountId) return;

    preparePluginUiProjectionWarmCacheEntries(serverId, accountId);
    const currentState = storage.getState();
    const shouldHydrateMachineDisplays = options?.preserveFetchedState !== true
        || Object.keys(currentState.machineDisplayById).length === 0;
    if (shouldHydrateMachineDisplays) {
        const machineDisplays = readWarmMachineDisplays({
            profile: getServerProfileById(serverId),
            serverIdentityId: serverId,
            accountId,
            loadWarmEntries: loadMachineDisplayWarmCacheEntries,
        });
        if (machineDisplays.length > 0) storage.getState().replaceMachineDisplays([...machineDisplays]);
    }

    const shouldHydrateSessionList = options?.preserveFetchedState !== true
        || (
            options?.hasFetchedSessionsSnapshot !== true
            && Object.keys(storage.getState().sessionListRowsByServerId[serverId] ?? {}).length === 0
        );
    if (shouldHydrateSessionList) {
        const sessionEntries = loadSessionListWarmCacheEntries(serverId, accountId);
        if (Object.keys(sessionEntries).length > 0) {
            storage.getState().applyServerScopedSessionListRows(
                serverId,
                Object.values(sessionEntries).map((entry) => buildSessionListRenderableFromCacheEntry(entry)),
                { source: 'ordinary', mode: 'replace' },
            );
        }
    }
    // Strict-query corpora the store does not hold yet come back as last-known membership
    // over the rows above; fetched memberships are never overwritten.
    storage.getState().restoreSessionListQueryMemberships(serverId, accountId);
}

export type LocalSyncHydrationHooks = Readonly<{
    onAccountScopeSelected?: (scope: AccountSettingsScope) => void;
    hasFetchedSessionsSnapshot?: boolean;
}>;

/**
 * The local phase of restore: publish this Account/Home's persisted warm rows into
 * the store synchronously, before any carrier, socket, request, or full SyncEngine exists.
 */
export function hydrateLocalSyncState(
    credentials: AuthCredentials,
    target?: SyncServerTarget,
    hooks?: LocalSyncHydrationHooks,
): void {
    let accountId: string | null = null;
    try {
        accountId = parseToken(credentials.token);
    } catch {
        return;
    }
    const serverId = String(target?.serverId ?? getActiveServerSnapshot().serverId ?? '').trim();
    if (!serverId || !accountId) return;
    const settingsScope = createAccountSettingsScope(serverId, accountId);
    if (settingsScope) {
        if (hooks?.onAccountScopeSelected) {
            hooks.onAccountScopeSelected(settingsScope);
        } else {
            storage.getState().activateProjectAccountRowsScope(settingsScope);
        }
        hydrateAuthoringMemoryProjection(settingsScope);
    }
    setWarmCacheAccountScope(accountId);
    hydrateWarmCachesForServer({
        serverId,
        accountId,
        preserveFetchedState: true,
        hasFetchedSessionsSnapshot: hooks?.hasFetchedSessionsSnapshot,
    });
    if (settingsScope) {
        const profile = loadAccountProfile(settingsScope);
        const persisted = loadAccountSettings(settingsScope);
        if (profile.id === accountId && persisted.version !== null) {
            const settings = settingsParse(persisted.settings);
            activateLocalAccountPresentation({
                target: target ?? getActiveServerSnapshot(),
                settingsScope,
                profileScope: settingsScope,
                settings: { tabBarSize: settings.tabBarSize, tabBarShowLabels: settings.tabBarShowLabels },
                profile: {
                    id: profile.id,
                    avatarThumbhash: profile.avatar?.thumbhash,
                    displayName: formatAccountDisplayName(profile),
                },
            }, credentials);
        }
    }
}

registerSyncLocalHydrator((credentials, target) => hydrateLocalSyncState(credentials, target));
