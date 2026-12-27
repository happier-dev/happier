import { openBrowserRecordDatabase } from '@/sync/domains/state/browserRecordStorage';
import { personalSoundMatches, readSoundInfo, soundMatchesScope, storeSoundInfo,
    type NotificationSoundRecords, type StoredNotificationSoundInfo } from './notificationSoundRecords.types';

async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, result: (value: T) => void) => void): Promise<T> {
    const database = await openBrowserRecordDatabase('sounds');
    return new Promise((resolve, reject) => {
        const transaction = database.transaction('sounds', mode);
        let value: T;
        transaction.oncomplete = () => resolve(value);
        transaction.onabort = () => reject(transaction.error ?? new Error('notification_sound_storage_aborted'));
        run(transaction.objectStore('sounds'), result => { value = result; });
    });
}

function deleteSound(store: IDBObjectStore, id: string): void {
    store.delete(id);
    store.delete(['bytes', id]);
}

export const notificationSoundRecords: NotificationSoundRecords = {
    get(id) {
        return transact('readonly', (store, result) => {
            const info = store.get(id);
            const bytes = store.get(['bytes', id]);
            bytes.onsuccess = () => {
                const record: StoredNotificationSoundInfo | undefined = info.result;
                result(record && bytes.result instanceof ArrayBuffer
                    ? { ...readSoundInfo(record), bytes: bytes.result } : undefined);
            };
        });
    },
    put(info, bytes) {
        return transact('readwrite', store => {
            store.put(storeSoundInfo(info), info.id);
            store.put(bytes, ['bytes', info.id]);
        });
    },
    list(scope) {
        if (!scope) return Promise.resolve([]);
        const matches = soundMatchesScope(scope);
        return transact('readonly', (store, result) => {
            const request = store.index('kind').getAll('user');
            request.onsuccess = () => {
                const records: StoredNotificationSoundInfo[] = request.result;
                result(records.filter(info => personalSoundMatches(info, matches)).map(readSoundInfo));
            };
        });
    },
    rename(id, label, scope) {
        const matches = soundMatchesScope(scope);
        return transact('readwrite', (store, result) => {
            const request = store.get(id);
            request.onsuccess = () => {
                const info: StoredNotificationSoundInfo | undefined = request.result;
                if (!personalSoundMatches(info, matches)) return result(undefined);
                const renamed = { ...info, label };
                store.put(renamed, id);
                result(readSoundInfo(renamed));
            };
        });
    },
    remove(id, scope) {
        const matches = soundMatchesScope(scope);
        return transact('readwrite', store => {
            const request = store.get(id);
            request.onsuccess = () => {
                if (personalSoundMatches(request.result, matches)) deleteSound(store, id);
            };
        });
    },
    forgetAccounts(matches) {
        return transact('readwrite', store => {
            const request = store.index('kind').openCursor('user');
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return;
                const info: StoredNotificationSoundInfo = cursor.value;
                if (personalSoundMatches(info, matches)) deleteSound(store, info.id);
                cursor.continue();
            };
        });
    },
};
