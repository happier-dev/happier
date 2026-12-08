import { MMKV } from 'react-native-mmkv';
import { readStorageScopeFromEnv, scopedStorageId } from '@/utils/system/storageScope';
import {
    createPendingAdministrationOAuthOwner,
    type PendingAdministrationOAuthPersistence,
} from './pendingAdministrationOAuth.owner';

const storageId = scopedStorageId('pending-administration-oauth', readStorageScopeFromEnv());
let storage: MMKV | null = null;
function getStorage(): MMKV {
    return (storage ??= new MMKV({ id: storageId }));
}
const KEY_RECORD = 'record:v1';

const persistence: PendingAdministrationOAuthPersistence = {
    read: () => {
        try { return getStorage().getString(KEY_RECORD) ?? null; } catch { return undefined; }
    },
    write: (value) => {
        try { getStorage().set(KEY_RECORD, value); return true; } catch { return false; }
    },
    clear: () => {
        try { getStorage().delete(KEY_RECORD); } catch { /* best-effort retirement */ }
    },
};

export const {
    setPendingAdministrationOAuth,
    peekPendingAdministrationOAuth,
    consumePendingAdministrationOAuth,
    clearPendingAdministrationOAuth,
} = createPendingAdministrationOAuthOwner(persistence);

export type {
    PendingAdministrationOAuth,
    PendingGitHubAppManifestSetupRecord,
    PendingGitHubAppVerificationRecord,
    PendingIdentityProviderTestRecord,
} from './pendingAdministrationOAuth.owner';
