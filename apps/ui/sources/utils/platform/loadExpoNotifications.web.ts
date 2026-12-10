import { withTimeout } from '@/utils/timing/time';

export type ExpoNotificationsModule = typeof import('expo-notifications');

export const EXPO_NOTIFICATIONS_LOAD_TIMEOUT_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

function hasExpoNotificationExport(module: Record<string, unknown>): boolean {
    return (
        'setNotificationHandler' in module
        || 'getPermissionsAsync' in module
        || 'getLastNotificationResponseAsync' in module
        || 'scheduleNotificationAsync' in module
        || 'setBadgeCountAsync' in module
    );
}

export function resolveExpoNotificationsModule(module: unknown): ExpoNotificationsModule {
    if (isRecord(module) && hasExpoNotificationExport(module)) {
        return module as ExpoNotificationsModule;
    }
    if (isRecord(module) && module.default) {
        return module.default as ExpoNotificationsModule;
    }
    return module as ExpoNotificationsModule;
}

export type LoadExpoNotificationsOptions = Readonly<{
    timeoutMs?: number;
    importModule?: () => Promise<unknown>;
}>;

export async function loadExpoNotifications(
    opts?: LoadExpoNotificationsOptions,
): Promise<ExpoNotificationsModule> {
    if (!opts?.importModule) {
        throw new Error('expo_notifications_unsupported_on_web');
    }
    const timeoutMs = opts.timeoutMs ?? EXPO_NOTIFICATIONS_LOAD_TIMEOUT_MS;
    return resolveExpoNotificationsModule(
        await withTimeout(opts.importModule, timeoutMs, 'expo-notifications module load'),
    );
}
