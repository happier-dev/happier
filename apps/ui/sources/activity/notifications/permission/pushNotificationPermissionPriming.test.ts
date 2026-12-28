import { describe, expect, it, vi } from 'vitest';

import { PUSH_NOTIFICATION_NATIVE_CALL_TIMEOUT_MS } from './pushNotificationAccess';

import type { PushPermissionState } from './pushNotificationAccess';
import { resolvePushPermissionPrimingDecision, runPushNotificationPermissionPriming } from './pushNotificationPermissionPriming';

const { requestPermissionsAsync } = vi.hoisted(() => ({ requestPermissionsAsync: vi.fn() }));
vi.mock('expo-notifications', () => ({
    getPermissionsAsync: async () => ({ status: 'undetermined', granted: false, canAskAgain: true }),
    requestPermissionsAsync,
}));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);

describe('requesting permission after the in-app explainer', () => {
    it('registers a grant even when the person takes longer than a passive runtime call', async () => {
        await import('expo-notifications');
        vi.useFakeTimers();
        try {
            const answerDelay = PUSH_NOTIFICATION_NATIVE_CALL_TIMEOUT_MS + 1_000;
            requestPermissionsAsync.mockImplementationOnce(() => new Promise((resolve) => {
                setTimeout(() => resolve({ status: 'granted', granted: true, canAskAgain: true }), answerDelay);
            }));
            const onGranted = vi.fn();
            const settled = runPushNotificationPermissionPriming({ pushEnabled: true, trigger: 'user_action', onGranted });
            await vi.waitFor(() => expect(requestPermissionsAsync).toHaveBeenCalledOnce());
            await vi.advanceTimersByTimeAsync(answerDelay);

            expect(await settled).toEqual({ decision: 'prime', granted: true });
            expect(onGranted).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it('distinguishes an unavailable prompt from a native denial', async () => {
        const onGranted = vi.fn();
        const options = { pushEnabled: true, trigger: 'user_action', onGranted } as const;
        requestPermissionsAsync.mockResolvedValueOnce({ status: 'denied', granted: false, canAskAgain: false });
        expect(await runPushNotificationPermissionPriming(options)).toEqual({ decision: 'prime', granted: false });

        requestPermissionsAsync.mockRejectedValueOnce(new Error('notification bridge unavailable'));
        expect(await runPushNotificationPermissionPriming(options)).toEqual({ decision: 'skip_runtime_unavailable', granted: false });
        expect(onGranted).not.toHaveBeenCalled();
    });
});

function permission(overrides: Partial<PushPermissionState>): PushPermissionState {
    return { status: 'undetermined', granted: false, canAskAgain: true, ...overrides };
}

describe('resolvePushPermissionPrimingDecision', () => {
    it('primes when the OS has never been asked', () => {
        expect(resolvePushPermissionPrimingDecision({
            pushEnabled: true,
            permission: permission({}),
            hasDeclinedInAppPrompt: false,
            trigger: 'automatic',
        })).toBe('prime');
    });

    it('does nothing when the account disabled push', () => {
        expect(resolvePushPermissionPrimingDecision({
            pushEnabled: false,
            permission: permission({}),
            hasDeclinedInAppPrompt: false,
            trigger: 'automatic',
        })).toBe('skip_push_disabled');
    });

    it('does nothing when permission is already granted', () => {
        expect(resolvePushPermissionPrimingDecision({
            pushEnabled: true,
            permission: permission({ status: 'granted', granted: true }),
            hasDeclinedInAppPrompt: false,
            trigger: 'automatic',
        })).toBe('skip_already_granted');
    });

    it('does nothing on a platform without a push runtime', () => {
        expect(resolvePushPermissionPrimingDecision({
            pushEnabled: true,
            permission: permission({ status: 'unsupported', canAskAgain: false }),
            hasDeclinedInAppPrompt: false,
            trigger: 'automatic',
        })).toBe('skip_unsupported');
    });

    it('does nothing when the notification runtime could not be read', () => {
        expect(resolvePushPermissionPrimingDecision({
            pushEnabled: true,
            permission: null,
            hasDeclinedInAppPrompt: false,
            trigger: 'automatic',
        })).toBe('skip_runtime_unavailable');
    });

    it('does not re-prime automatically after the user declined the in-app explainer', () => {
        expect(resolvePushPermissionPrimingDecision({
            pushEnabled: true,
            permission: permission({}),
            hasDeclinedInAppPrompt: true,
            trigger: 'automatic',
        })).toBe('skip_already_declined');
    });

    it('primes again when the user explicitly asks, even after an earlier decline', () => {
        expect(resolvePushPermissionPrimingDecision({
            pushEnabled: true,
            permission: permission({}),
            hasDeclinedInAppPrompt: true,
            trigger: 'user_action',
        })).toBe('prime');
    });

    it('routes to system settings once the OS refuses further prompts', () => {
        expect(resolvePushPermissionPrimingDecision({
            pushEnabled: true,
            permission: permission({ status: 'denied', canAskAgain: false }),
            hasDeclinedInAppPrompt: false,
            trigger: 'user_action',
        })).toBe('open_system_settings');
    });

    it('never opens system settings from an automatic trigger', () => {
        expect(resolvePushPermissionPrimingDecision({
            pushEnabled: true,
            permission: permission({ status: 'denied', canAskAgain: false }),
            hasDeclinedInAppPrompt: false,
            trigger: 'automatic',
        })).toBe('skip_cannot_ask_again');
    });
});
