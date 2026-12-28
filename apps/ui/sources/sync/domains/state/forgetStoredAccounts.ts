import { Platform } from 'react-native';

import { storedKeyNamesAccount, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileLegacyServerIds } from '@/sync/domains/server/serverProfiles';

import { deleteBrowserRecordsWhere } from './browserRecordStorage';
import { getPersistenceStorage, publishPersistenceStorageCleared, usesVolatileBrowserStorage } from './persistenceStorage';
import { prepareWarmCacheEncryptionKey } from './warmCacheEncryptionKey';
import { forgetAccountWarmCache, forgetWarmCacheWhere } from './warmCachePersistence';

/** Every Account of these Homes, or one Account when it is named; never those in `except`. */
export type StoredAccounts = Readonly<{ homeIds: readonly string[]; accountId?: string; except?: readonly ServerAccountScope[] }>;

/** A Home's current id and its earlier ones: older copies are filed under those, known only while its profile exists. */
export function storedHomeIds(serverId: string): string[] {
    return [serverId, ...getServerProfileLegacyServerIds(serverId)];
}

function storedKeysOf(accounts: StoredAccounts): (key: string) => boolean {
    // The place reached in a Home's changes is filed under its id in lower case.
    const homeIds = [...new Set(accounts.homeIds.flatMap(id => [id, id.toLowerCase()]))];
    const excepted = (accounts.except ?? []).flatMap(({ serverId, accountId }) => storedHomeIds(serverId)
        .flatMap(id => [{ serverId: id, accountId }, { serverId: id.toLowerCase(), accountId }]));
    return key => homeIds.some(serverId => storedKeyNamesAccount(key, serverId, accounts.accountId))
        && !excepted.some(({ serverId, accountId }) => storedKeyNamesAccount(key, serverId, accountId));
}

/**
 * Removes only the saved lists (Sessions, computers, usage): copies the Home gives again after the next sign-in.
 * Best effort: leaving never waits for them.
 */
export function forgetStoredLists(accounts: Readonly<{ homeIds: readonly string[]; accountId: string }>): void {
    if (Platform.OS === 'web') {
        for (const homeId of accounts.homeIds) forgetAccountWarmCache(homeId, accounts.accountId);
        return;
    }
    forgetWarmCacheWhere(storedKeysOf(accounts));
}

/**
 * Removes what this device keeps for an erased Account or a forgotten Home: settings and changes that wait to be sent,
 * drafts, unsent messages, attachments and saved lists. Every store files these under the Home and Account they belong
 * to, so one pass over the keys covers them all. An ordinary sign-out keeps them for the next sign-in, except the lists
 * (`forgetStoredLists`).
 * Call it once the Account's runtime has stopped; leaving an Account writes its waiting changes down.
 * It fails when something could not be removed. The sign-out before it stands: the caller says so and offers it again.
 */
export async function forgetStoredAccounts(accounts: StoredAccounts): Promise<void> {
    const matches = storedKeysOf(accounts);
    const { forgetSessionDrafts } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    await forgetSessionDrafts(matches);
    const storage = getPersistenceStorage();
    for (const key of storage.getAllKeys()) if (matches(key)) storage.delete(key);
    // Right after a start the phone's cache opens only once its key is read.
    await prepareWarmCacheEncryptionKey();
    const listsRemoved = forgetWarmCacheWhere(matches);
    (await import('@/sync/domains/workflows/workflowPinnedOutputs')).forgetWorkflowPinnedOutputs(matches);
    // Projections that already read a removed value read the device again.
    publishPersistenceStorageCleared();
    if (Platform.OS !== 'web' || !usesVolatileBrowserStorage()) {
        const [{ pictureStore }, { notificationSoundRecords }] = await Promise.all([
            import('@/components/atmosphere/pictureStore'),
            import('@/activity/notifications/sounds/notificationSoundRecords'),
        ]);
        await Promise.all([pictureStore.forgetAccounts(matches), notificationSoundRecords.forgetAccounts(matches)]);
    }
    if (Platform.OS === 'web' && !usesVolatileBrowserStorage()) await deleteBrowserRecordsWhere(matches);
    if (!listsRemoved) throw new Error('Saved lists could not be removed from this device');
}
