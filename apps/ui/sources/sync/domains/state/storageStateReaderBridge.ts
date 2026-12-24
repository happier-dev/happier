import type { StorageState } from '@/sync/store/types';

type StorageStateReader = () => StorageState;
type StorageStateSubscriber = (listener: (state: StorageState, previous: StorageState) => void) => () => void;

let storageStateReader: StorageStateReader | null = null;
let storageStateSubscriber: StorageStateSubscriber | null = null;
const pendingSubscriptions = new Set<(subscribe: StorageStateSubscriber) => void>();

export function registerStorageStateReader(reader: StorageStateReader, subscribe?: StorageStateSubscriber): void {
    storageStateReader = reader;
    if (subscribe) {
        storageStateSubscriber = subscribe;
        for (const attach of pendingSubscriptions) attach(subscribe);
        pendingSubscriptions.clear();
    }
}

export function readRegisteredStorageState(): StorageState | null {
    return storageStateReader ? storageStateReader() : null;
}

/** Module initialization can reach a consumer before the shared store has been created. */
export function whenStorageStateSubscriberRegistered(attach: (subscribe: StorageStateSubscriber) => void): void {
    if (storageStateSubscriber) attach(storageStateSubscriber);
    else pendingSubscriptions.add(attach);
}
