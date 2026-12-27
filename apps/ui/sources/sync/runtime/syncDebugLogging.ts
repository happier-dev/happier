import { isDebugFlagEnabled } from '@happier-dev/session-core/reducer';

export type SyncLogger = Readonly<{
    log: (message: string) => void;
}>;

export function isSyncDebugLoggingEnabled(): boolean {
    return isDebugFlagEnabled({
        globalKey: '__HAPPIER_DEBUG_SYNC_LOGS__',
        localStorageKey: 'happier.debug.syncLogs',
    });
}

export function writeSyncDebugLog(logger: SyncLogger, message: string): void {
    if (!isSyncDebugLoggingEnabled()) return;
    logger.log(message);
}
