import { Platform } from 'react-native';

import { forgetCachedMachineDoctorSnapshots } from '@/components/machines/doctorSnapshot/machineDoctorSnapshotCache';
import { forgetStoredQuestionConsultations } from '@/components/questions/askSomebody/consultationState';

import { storedKeyNamesAccount, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileLegacyServerIds } from '@/sync/domains/server/serverProfiles';

import { forgetRecentMachinePaths } from './authoringMemoryPersistence';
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
 * Removes saved lists (Sessions, computers, usage), plus recent folders and Doctor results on the web.
 * The browser waits for the Account's IndexedDB projection to be removed before leaving.
 */
export async function forgetStoredLists(accounts: Readonly<{ homeIds: readonly string[]; accountId: string }>): Promise<void> {
    const matches = storedKeysOf(accounts);
    const outcomes = await Promise.allSettled([
        removeStoredConsultations(matches),
        forgetAccountLists(accounts, matches),
    ]);
    const failure = outcomes.find(result => result.status === 'rejected');
    if (failure) throw new SavedListsRemovalError(failure.reason);
}

async function forgetAccountLists(
    accounts: Readonly<{ homeIds: readonly string[]; accountId: string }>, matches: (key: string) => boolean,
): Promise<void> {
    if (Platform.OS === 'web') {
        const removed = await Promise.all(accounts.homeIds.map(async serverId => {
            const scope = { serverId, accountId: accounts.accountId };
            forgetRecentMachinePaths(scope);
            forgetCachedMachineDoctorSnapshots(scope);
            return forgetAccountWarmCache(serverId, accounts.accountId);
        }));
        if (removed.some(result => !result)) throw new SavedListsRemovalError();
        return;
    }
    await forgetWarmCacheWhere(matches);
    await forgetStoredCovers(matches);
}

async function removeStoredConsultations(matches: (key: string) => boolean): Promise<void> {
    forgetStoredQuestionConsultations(matches);
}

export function forgetStoredAccountConsultations(accounts: StoredAccounts): void {
    forgetStoredQuestionConsultations(storedKeysOf(accounts));
}

export class SavedListsRemovalError extends Error {
    constructor(cause?: unknown) {
        super('saved_lists_removal_failed', { cause });
        this.name = 'SavedListsRemovalError';
    }
}

/** Present a failure to remove the Account's rebuildable lists. */
export async function reportSavedListsRemovalFailure(): Promise<void> {
    const [{ Modal }, { t }] = await Promise.all([import('@/modal'), import('@/text')]);
    Modal.alert(t('settingsAccount.storedDataKeptTitle'), t('settingsAccount.savedListsKeptBody'));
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
    const failures = await Promise.allSettled([
        removeStoredConsultations(matches),
        forgetOtherStoredAccountData(matches),
        forgetStoredCovers(matches),
        // Right after a start the phone's cache opens only once its key is read.
        prepareWarmCacheEncryptionKey(),
    ]);
    const failure = failures.find(result => result.status === 'rejected');
    // A pending draft flush belongs to the old Account. Wait for it before removing its stored records.
    if (!await forgetWarmCacheWhere(matches)) throw new SavedListsRemovalError(failure?.reason);
    if (failure) throw failure.reason;
}

async function forgetStoredCovers(matches: (key: string) => boolean): Promise<void> {
    if (Platform.OS === 'web') return;
    try {
        const { forgetNativeAccountCoversWhere } = await import('@/sync/runtime/files/nativeCacheFileSink');
        await forgetNativeAccountCoversWhere(matches);
    } catch (cause) {
        throw new SavedListsRemovalError(cause);
    }
}

async function forgetOtherStoredAccountData(matches: (key: string) => boolean): Promise<void> {
    const { forgetSessionDrafts } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    await forgetSessionDrafts(matches);
    const storage = getPersistenceStorage();
    for (const key of storage.getAllKeys()) if (matches(key)) storage.delete(key);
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
}
