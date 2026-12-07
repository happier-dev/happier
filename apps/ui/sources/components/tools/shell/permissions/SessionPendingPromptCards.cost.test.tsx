import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSessionFixture, createTestSessionTranscriptSource, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { installPermissionShellCommonModuleMocks } from './permissionShellTestHelpers';

installPermissionShellCommonModuleMocks({
    text: async () => {
        const text = await vi.importActual<typeof import('@/text')>('@/text');
        await text.preloadTranslations('en');
        text.setPreferredLanguageFromSettings('en');
        return text;
    },
    storage: importOriginal => importOriginal(),
});

const { SessionPendingPromptCards } = await import('./SessionPendingPromptCards');

afterEach(standardCleanup);

describe('SessionPendingPromptCards cost contract', () => {
    it('does not subscribe to transcript messages or reducer state when rendering for a different session or with no prompts', async () => {
        const baseSource = createTestSessionTranscriptSource({ sessionId: 'parent-session', serverId: 'srv-1' });
        const useMessageIdsOldestFirst = vi.fn(() => baseSource.useMessageIdsOldestFirst());
        const useMessagesById = vi.fn((options?: Readonly<{ textUpdates?: boolean }>) => baseSource.useMessagesById(options));
        const useReducerState = vi.fn((options?: Readonly<{ textUpdates?: boolean }>) => baseSource.useReducerState(options));
        const trackedSource = {
            ...baseSource,
            useMessageIdsOldestFirst,
            useMessagesById,
            useReducerState,
        };

        const childSession = createSessionFixture({ id: 'child-session', serverId: 'srv-1', active: true, presence: 'online' });
        const pending = [{ id: 'req-1', kind: 'permission' as const, tool: 'Bash', arguments: { command: 'ls' }, createdAt: 1 }];

        // Case 1: Different session (e.g. WorkerUpdateCard / VoiceNeedsYouPrompts / SessionSummaryCard)
        const foreignScreen = await renderWithSessionTranscriptSource(
            <SessionPendingPromptCards
                testID="foreign-prompts"
                sessionId="child-session"
                serverId="srv-1"
                session={childSession}
                permissions={pending}
                userActions={[]}
            />,
            trackedSource,
        );
        expect(useMessageIdsOldestFirst).toHaveBeenCalledTimes(0);
        expect(useMessagesById).toHaveBeenCalledTimes(0);
        expect(useReducerState).toHaveBeenCalledTimes(0);
        await foreignScreen.unmount();

        // Case 2: Same session, zero prompts
        const parentSession = createSessionFixture({ id: 'parent-session', serverId: 'srv-1', active: true, presence: 'online' });
        const emptyScreen = await renderWithSessionTranscriptSource(
            <SessionPendingPromptCards
                testID="empty-prompts"
                sessionId="parent-session"
                serverId="srv-1"
                session={parentSession}
                permissions={[]}
                userActions={[]}
            />,
            trackedSource,
        );
        expect(useMessageIdsOldestFirst).toHaveBeenCalledTimes(0);
        expect(useMessagesById).toHaveBeenCalledTimes(0);
        expect(useReducerState).toHaveBeenCalledTimes(0);
        await emptyScreen.unmount();
    });

    it('subscribes with textUpdates: false when resolving locations for the active session so streaming text chunks do not re-run location lookups', async () => {
        const baseSource = createTestSessionTranscriptSource({ sessionId: 'parent-session', serverId: 'srv-1' });
        const useMessagesById = vi.fn((options?: Readonly<{ textUpdates?: boolean }>) => baseSource.useMessagesById(options));
        const useReducerState = vi.fn((options?: Readonly<{ textUpdates?: boolean }>) => baseSource.useReducerState(options));
        const trackedSource = {
            ...baseSource,
            useMessagesById,
            useReducerState,
        };
        const parentSession = createSessionFixture({ id: 'parent-session', serverId: 'srv-1', active: true, presence: 'online' });
        const pending = [{ id: 'req-1', kind: 'permission' as const, tool: 'Bash', arguments: { command: 'ls' }, createdAt: 1 }];

        const screen = await renderWithSessionTranscriptSource(
            <SessionPendingPromptCards
                testID="same-session-prompts"
                sessionId="parent-session"
                serverId="srv-1"
                session={parentSession}
                permissions={pending}
                userActions={[]}
            />,
            trackedSource,
        );

        expect(useMessagesById).toHaveBeenCalledWith({ textUpdates: false });
        expect(useReducerState).toHaveBeenCalledWith({ textUpdates: false });
        await screen.unmount();
    });
});
