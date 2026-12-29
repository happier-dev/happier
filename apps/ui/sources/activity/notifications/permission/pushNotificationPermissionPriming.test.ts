import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PUSH_NOTIFICATION_NATIVE_CALL_TIMEOUT_MS } from './pushNotificationAccess';

import type { PushPermissionState } from './pushNotificationAccess';
import { resolvePushPermissionPrimingDecision, runPushNotificationPermissionPriming } from './pushNotificationPermissionPriming';

const { requestPermissionsAsync } = vi.hoisted(() => ({ requestPermissionsAsync: vi.fn() }));
vi.mock('expo-notifications', () => ({
    getPermissionsAsync: async () => ({ status: 'undetermined', granted: false, canAskAgain: true }),
    requestPermissionsAsync,
}));
const explainer = vi.hoisted(() => ({ answer: false, asked: 0 }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { confirm: async () => { explainer.asked += 1; return explainer.answer; } },
}).module);

describe('requesting permission', () => {
    beforeEach(() => {
        explainer.answer = false;
        explainer.asked = 0;
        requestPermissionsAsync.mockReset();
        requestPermissionsAsync.mockResolvedValue({ status: 'granted', granted: true, canAskAgain: true });
    });

    it('brings a person who turned notifications on straight to the question of the phone', async () => {
        const settled = await runPushNotificationPermissionPriming({ pushEnabled: true, trigger: 'user_action' });
        expect(settled).toEqual({ decision: 'prime', granted: true });
        expect(explainer.asked).toBe(0);
    });

    it('explains first when Happier starts it by itself, and leaves the question of the phone unspent after "Not now"', async () => {
        expect(await runPushNotificationPermissionPriming({ pushEnabled: true, trigger: 'automatic' }))
            .toEqual({ decision: 'prime', granted: false });
        expect(explainer.asked).toBe(1);
        expect(requestPermissionsAsync).not.toHaveBeenCalled();
    });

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
