import { Platform } from 'react-native';

import { storedKeyNamesAccount } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileLegacyServerIds } from '@/sync/domains/server/serverProfiles';

import { deleteBrowserRecordsWhere } from './browserRecordStorage';
import { getPersistenceStorage, publishPersistenceStorageCleared, usesVolatileBrowserStorage } from './persistenceStorage';
import { prepareWarmCacheEncryptionKey } from './warmCacheEncryptionKey';
import { forgetWarmCacheWhere } from './warmCachePersistence';

/** Every Account of these Homes, or one Account when it is named. */
export type StoredAccounts = Readonly<{ homeIds: readonly string[]; accountId?: string }>;

/** A Home's current id and its earlier ones: older copies are filed under those, known only while its profile exists. */
export function storedHomeIds(serverId: string): string[] {
    return [serverId, ...getServerProfileLegacyServerIds(serverId)];
}

/**
 * Removes what this device keeps for an erased Account or a forgotten Home: settings and changes that wait to be sent,
 * drafts, unsent messages, attachments and saved lists. Every store files these under the Home and Account they belong
 * to, so one pass over the keys covers them all. An ordinary sign-out keeps them for the next sign-in.
 * Call it once the Account's runtime has stopped; leaving an Account writes its waiting changes down.
 */
export async function forgetStoredAccounts(accounts: StoredAccounts): Promise<void> {
    // The place reached in a Home's changes is filed under its id in lower case.
    const homeIds = [...new Set(accounts.homeIds.flatMap(id => [id, id.toLowerCase()]))];
    const matches = (key: string) => homeIds.some(serverId => storedKeyNamesAccount(key, serverId, accounts.accountId));
    const { forgetSessionDrafts } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    await forgetSessionDrafts(matches);
    const storage = getPersistenceStorage();
    for (const key of storage.getAllKeys()) if (matches(key)) storage.delete(key);
    // Right after a start the phone's cache opens only once its key is read.
    await prepareWarmCacheEncryptionKey();
    forgetWarmCacheWhere(matches);
    (await import('@/sync/domains/workflows/workflowPinnedOutputs')).forgetWorkflowPinnedOutputs(matches);
    // Projections that already read a removed value read the device again.
    publishPersistenceStorageCleared();
    if (Platform.OS !== 'web' || usesVolatileBrowserStorage()) return;
    // The sign-out itself is already done; a browser that refuses its database must not undo it.
    await deleteBrowserRecordsWhere(matches).catch(cause => {
        console.warn('[storage] Records of a forgotten Account could not be removed from this browser.', cause);
    });
}
