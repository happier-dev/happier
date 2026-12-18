import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderHook } from '@/dev/testkit';
import {
    PENDING_NOTIFICATION_QUICK_PROMPT_TTL_MS,
    clearPendingNotificationQuickPrompt,
    peekPendingNotificationQuickPrompt,
    setPendingNotificationQuickPrompt,
} from '@/sync/domains/pending/pendingNotificationQuickPrompt';

import { usePendingNotificationQuickPromptAutoSend } from './usePendingNotificationQuickPromptAutoSend';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const boundary = vi.hoisted(() => ({
    sendMessage: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    alert: vi.fn<(...args: unknown[]) => void>(),
    activeServerUrl: 'https://notifications.example.test',
    activeAccountId: 'account-1' as string | null,
}));

vi.mock('@/sync/sync', () => ({
    sync: { sendMessage: boundary.sendMessage },
}));
vi.mock('@/modal', () => ({
    Modal: { alert: boundary.alert },
}));
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('@/sync/domains/server/serverProfiles', () => ({
    getActiveServerUrl: () => boundary.activeServerUrl,
}));
vi.mock('@/sync/domains/scope/activeServerAccountScope', () => ({
    getActiveServerAccountScope: () => (
        boundary.activeAccountId ? { serverId: 'server-1', accountId: boundary.activeAccountId } : null
    ),
}));

type Props = Readonly<{ sessionId: string; sessionPresent: boolean; isDataReady: boolean }>;

const readyProps: Props = { sessionId: 's1', sessionPresent: true, isDataReady: true };

function renderAutoSend(initialProps: Props = readyProps) {
    return renderHook(
        (props: Props) => usePendingNotificationQuickPromptAutoSend(props),
        { initialProps },
    );
}

describe('pending notification quick prompt auto-send', () => {
    beforeEach(() => {
        clearPendingNotificationQuickPrompt();
        boundary.sendMessage.mockReset().mockResolvedValue({ persistence: 'transcript_committed' });
        boundary.alert.mockReset();
        boundary.activeServerUrl = 'https://notifications.example.test';
        boundary.activeAccountId = 'account-1';
    });

    afterEach(() => {
        clearPendingNotificationQuickPrompt();
    });

    it('waits for hydration readiness and sends the claimed gesture once with its stable localId', async () => {
        setPendingNotificationQuickPrompt({ sessionId: 's1', prompt: 'Run the tests' });
        const localId = peekPendingNotificationQuickPrompt()!.localId;

        const hook = await renderAutoSend({ sessionId: 's1', sessionPresent: true, isDataReady: false });
        expect(boundary.sendMessage).not.toHaveBeenCalled();

        await hook.rerender({ sessionId: 's1', sessionPresent: false, isDataReady: true });
        expect(boundary.sendMessage).not.toHaveBeenCalled();

        await hook.rerender(readyProps);
        expect(boundary.sendMessage).toHaveBeenCalledTimes(1);
        expect(boundary.sendMessage).toHaveBeenCalledWith(
            's1',
            'Run the tests',
            undefined,
            undefined,
            { localId },
        );
        expect(peekPendingNotificationQuickPrompt()).toBeNull();
        await hook.unmount();
    });

    it('does not consume a gesture from a different Home before its target Home is active', async () => {
        setPendingNotificationQuickPrompt({
            sessionId: 's1',
            prompt: 'Run the tests',
            serverUrl: 'https://other.example.test',
            accountId: 'account-1',
        });
        const hook = await renderAutoSend();
        expect(boundary.sendMessage).not.toHaveBeenCalled();
        expect(peekPendingNotificationQuickPrompt()).not.toBeNull();

        boundary.activeServerUrl = 'https://other.example.test';
        // A Home switch re-renders the mounted session through its scope/data state.
        await hook.rerender({ ...readyProps, isDataReady: false });
        await hook.rerender(readyProps);
        expect(boundary.sendMessage).toHaveBeenCalledTimes(1);
        expect(peekPendingNotificationQuickPrompt()).toBeNull();
        await hook.unmount();
    });

    it('does not send a gesture whose tap is older than the send window', async () => {
        setPendingNotificationQuickPrompt(
            { sessionId: 's1', prompt: 'Run the tests' },
            Date.now() - PENDING_NOTIFICATION_QUICK_PROMPT_TTL_MS,
        );
        const hook = await renderAutoSend();
        expect(boundary.sendMessage).not.toHaveBeenCalled();
        expect(peekPendingNotificationQuickPrompt()).toBeNull();
        await hook.unmount();
    });

    it('keeps a failed gesture retryable from the visible failure and reuses its localId', async () => {
        boundary.sendMessage
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValueOnce({ persistence: 'transcript_committed' });
        setPendingNotificationQuickPrompt({ sessionId: 's1', prompt: 'Run the tests' });
        const localId = peekPendingNotificationQuickPrompt()!.localId;

        const hook = await renderAutoSend();
        expect(boundary.sendMessage).toHaveBeenCalledTimes(1);
        expect(boundary.alert).toHaveBeenCalledTimes(1);
        const [, message, buttons] = boundary.alert.mock.calls[0] as [
            string,
            string,
            Array<{ text: string; onPress?: () => void }>,
        ];
        expect(message).toBe('notifications.quickPromptSendFailed');
        const retry = buttons.find((button) => button.onPress);
        expect(retry).toBeDefined();
        expect(peekPendingNotificationQuickPrompt()).toMatchObject({ localId });

        await act(async () => {
            retry!.onPress!();
        });
        await flushHookEffects();
        expect(boundary.sendMessage).toHaveBeenCalledTimes(2);
        expect(boundary.sendMessage).toHaveBeenLastCalledWith(
            's1',
            'Run the tests',
            undefined,
            undefined,
            { localId },
        );
        expect(peekPendingNotificationQuickPrompt()).toBeNull();
        await hook.unmount();
    });
});
