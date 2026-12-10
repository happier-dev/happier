import { parseSessionChangedWakeV1, type SessionChangedWakeV1 } from '@happier-dev/protocol/push/sessionChangedWake';
import type { ExpoNotificationsModule } from '@/utils/platform/loadExpoNotifications';

export const SESSION_CHANGED_BACKGROUND_WAKE_TASK_NAME = 'happier-session-changed-background-wake-v1';

export type SessionChangedWakeReconciler = (wake: SessionChangedWakeV1) => Promise<boolean>;

export type SessionChangedBackgroundWakeResult =
    | Readonly<{ action: 'reconciled'; sessionId: string; serverId?: string }>
    | Readonly<{ action: 'dismissed'; machineId: string; serverId: string }>
    | Readonly<{ action: 'ignore'; reason: 'not_a_session_changed_wake' | 'session_unavailable' | 'machine_unavailable' }>;

export type SessionChangedBackgroundWakeTaskRegistrationResult =
    | Readonly<{ status: 'registered' }>
    | Readonly<{ status: 'already_registered' }>
    | Readonly<{ status: 'unavailable' }>
    | Readonly<{ status: 'already_unregistered'; reason: 'platform_unsupported' }>;

export function readSessionChangedBackgroundWakePayload(raw: unknown): SessionChangedWakeV1 | null {
    return readBackgroundPayloadEnvelope(raw, parseSessionChangedWakeV1);
}

export function readBackgroundPayloadEnvelope<T>(raw: unknown, parse: (raw: unknown) => T | null): T | null {
    const direct = parse(raw);
    if (direct) return direct;
    if (!raw || typeof raw !== 'object') return null;
    const record = raw as Readonly<Record<string, unknown>>;
    if (typeof record.dataString === 'string') {
        try {
            return readBackgroundPayloadEnvelope(JSON.parse(record.dataString), parse);
        } catch {
            return null;
        }
    }
    const nested = record.data ?? record.body ?? record.notification;
    if (nested && typeof nested === 'object') {
        return readBackgroundPayloadEnvelope(nested, parse);
    }
    return null;
}

export async function applySessionChangedBackgroundWakePayload(params: Readonly<{
    payload: unknown;
    reconcile?: SessionChangedWakeReconciler;
    notifications?: Pick<ExpoNotificationsModule, 'dismissNotificationAsync' | 'getPresentedNotificationsAsync'>;
}>): Promise<SessionChangedBackgroundWakeResult> {
    const { executeSessionChangedBackgroundWakePayload } = await import('./sessionChangedBackgroundWakeExecutor');
    return executeSessionChangedBackgroundWakePayload(params);
}

export function syncSessionChangedBackgroundWakeTaskRegistration(): Promise<SessionChangedBackgroundWakeTaskRegistrationResult> {
    return Promise.resolve({ status: 'already_unregistered', reason: 'platform_unsupported' });
}

export function defineSessionChangedBackgroundWakeTask(): Readonly<{ status: 'defined' | 'already_defined' | 'skipped_platform' }> {
    return { status: 'skipped_platform' };
}
