import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
    clearTranscriptNavigationVisibilityStore,
} from '@/components/sessions/transcript/viewport/visibility/transcriptNavigationVisibilityStore';
import { transcriptNavigationReturnStore } from './transcriptNavigationReturnStore';
import type { TranscriptNavigationEntry } from './transcriptNavigationTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

const { TranscriptNavigationReturnPill } = await import('./TranscriptNavigationReturnPill');

const SESSION_ID = 'return-pill-session';
const ENTRIES: readonly TranscriptNavigationEntry[] = [
    {
        id: 'first', sessionId: SESSION_ID, seq: 1, routeMessageId: null, transcriptBlockIndex: 0,
        kind: 'user-turn', role: 'user', label: 'First', promptPreview: 'First', responsePreview: null,
        createdAtMs: 1, pinned: false, pinnedAtMs: null, loaded: true,
    },
    {
        id: 'second', sessionId: SESSION_ID, seq: 2, routeMessageId: null, transcriptBlockIndex: 0,
        kind: 'user-turn', role: 'user', label: 'Second', promptPreview: 'Second', responsePreview: null,
        createdAtMs: 2, pinned: false, pinnedAtMs: null, loaded: true,
    },
];

describe('TranscriptNavigationReturnPill', () => {
    beforeEach(() => {
        transcriptNavigationReturnStore.clear(SESSION_ID);
        clearTranscriptNavigationVisibilityStore(SESSION_ID);
    });

    afterEach(() => {
        transcriptNavigationReturnStore.clear(SESSION_ID);
        clearTranscriptNavigationVisibilityStore(SESSION_ID);
        standardCleanup();
    });

    it('forwards a return jump without consuming its retry target', async () => {
        const target = transcriptNavigationReturnStore.record(SESSION_ID, {
            returnTo: { entryId: 'first', atMs: 1 },
            landingEntryId: 'second',
            newestEntryId: 'second',
        });
        const onJumpToEntry = vi.fn();
        const screen = await renderScreen(
            <TranscriptNavigationReturnPill
                sessionId={SESSION_ID}
                entries={ENTRIES}
                onJumpToEntry={onJumpToEntry}
            />,
        );
        try {
            expect(target).not.toBeNull();
            await screen.pressByTestIdAsync('transcript-navigation-return');
            expect(onJumpToEntry).toHaveBeenCalledWith(ENTRIES[0], expect.objectContaining({ source: 'return' }));
            expect(transcriptNavigationReturnStore.get(SESSION_ID)).toBe(target);
        } finally {
            await screen.unmount();
        }
    });
});
