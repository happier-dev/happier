import { describe, expect, it, vi } from 'vitest';

import {
    PENDING_NOTIFICATION_QUICK_PROMPT_TTL_MS,
    claimPendingNotificationQuickPrompt,
    clearPendingNotificationQuickPrompt,
    completePendingNotificationQuickPrompt,
    peekPendingNotificationQuickPrompt,
    releasePendingNotificationQuickPrompt,
    setPendingNotificationQuickPrompt,
    subscribePendingNotificationQuickPrompt,
} from './pendingNotificationQuickPrompt';

describe('pending notification quick prompt', () => {
    it('notifies subscribers and lets exactly one consumer claim the gesture', () => {
        clearPendingNotificationQuickPrompt();
        const listener = vi.fn();
        const unsubscribe = subscribePendingNotificationQuickPrompt(listener);

        setPendingNotificationQuickPrompt({ sessionId: 's1', prompt: 'Run the tests' }, 1_000);
        const pending = peekPendingNotificationQuickPrompt();
        expect(pending).toMatchObject({
            sessionId: 's1',
            prompt: 'Run the tests',
            createdAtMs: 1_000,
            serverUrl: null,
            accountId: null,
        });
        expect(pending?.localId).toBeTruthy();
        expect(listener).toHaveBeenCalledTimes(1);

        expect(claimPendingNotificationQuickPrompt({ sessionId: 'other', nowMs: 1_000 })).toBeNull();
        expect(claimPendingNotificationQuickPrompt({ sessionId: 's1', nowMs: 1_000 })).toEqual(pending);
        expect(claimPendingNotificationQuickPrompt({ sessionId: 's1', nowMs: 1_000 })).toBeNull();

        completePendingNotificationQuickPrompt(pending!.localId);
        expect(peekPendingNotificationQuickPrompt()).toBeNull();
        expect(claimPendingNotificationQuickPrompt({ sessionId: 's1', nowMs: 1_000 })).toBeNull();
        unsubscribe();
    });

    it('releases a failed attempt so an explicit retry keeps the same localId', () => {
        clearPendingNotificationQuickPrompt();
        setPendingNotificationQuickPrompt({ sessionId: 's1', prompt: 'Run' }, 1_000);
        const pending = claimPendingNotificationQuickPrompt({ sessionId: 's1', nowMs: 1_000 })!;

        releasePendingNotificationQuickPrompt('different-local-id');
        expect(claimPendingNotificationQuickPrompt({ sessionId: 's1', nowMs: 1_001 })).toBeNull();

        releasePendingNotificationQuickPrompt(pending.localId);
        expect(claimPendingNotificationQuickPrompt({ sessionId: 's1', nowMs: 1_001 })).toEqual(pending);
    });

    it('drops an intent once its tap gesture is older than the send window', () => {
        clearPendingNotificationQuickPrompt();
        const listener = vi.fn();
        const unsubscribe = subscribePendingNotificationQuickPrompt(listener);
        setPendingNotificationQuickPrompt({ sessionId: 's1', prompt: 'Run' }, 1_000);

        expect(claimPendingNotificationQuickPrompt({
            sessionId: 's1',
            nowMs: 1_000 + PENDING_NOTIFICATION_QUICK_PROMPT_TTL_MS - 1,
        })).not.toBeNull();
        releasePendingNotificationQuickPrompt(peekPendingNotificationQuickPrompt()!.localId);

        expect(claimPendingNotificationQuickPrompt({
            sessionId: 's1',
            nowMs: 1_000 + PENDING_NOTIFICATION_QUICK_PROMPT_TTL_MS,
        })).toBeNull();
        expect(peekPendingNotificationQuickPrompt()).toBeNull();
        expect(listener).toHaveBeenCalledTimes(2);
        unsubscribe();
    });

    it('keeps the notification origin so another Home cannot consume the gesture', () => {
        clearPendingNotificationQuickPrompt();
        setPendingNotificationQuickPrompt({
            sessionId: 's1',
            prompt: 'Run',
            serverUrl: ' https://notifications.example.test ',
            accountId: ' account-1 ',
        }, 1_000);

        expect(peekPendingNotificationQuickPrompt()).toMatchObject({
            serverUrl: 'https://notifications.example.test',
            accountId: 'account-1',
        });
    });

    it('rejects empty intents instead of queueing an accidental send', () => {
        clearPendingNotificationQuickPrompt();
        setPendingNotificationQuickPrompt({ sessionId: '  ', prompt: 'Run' });
        setPendingNotificationQuickPrompt({ sessionId: 's1', prompt: '   ' });
        expect(peekPendingNotificationQuickPrompt()).toBeNull();
    });
});
