/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { installAgentInputCommonModuleMocks } from '../../agentInputTestHelpers';
import type { UserMessageHistoryEntriesSnapshot } from '@/hooks/session/useUserMessageHistoryEntries';

installAgentInputCommonModuleMocks({ reactNative: async () => await vi.importActual('react-native-web') });
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

const { PromptPickerView } = await import('../AgentInputPromptPicker');
const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');

function history(): UserMessageHistoryEntriesSnapshot {
    return { entries: [], coverage: 'complete', hasMore: false, isLoading: false, error: false,
        progress: { pagesLoaded: 0, sessionsSearched: 0, totalSessions: 0 },
        loadMore: async () => history(), retry: async () => history(), stop: () => history() };
}

describe('prompt picker web keyboard', () => {
    it.each(['Review', 'no matching prompt'])('lets Tab and Shift+Tab traverse without inserting (query=%s)', async (initialQuery) => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const inserted: string[] = [];
        try {
            await act(async () => root.render(<KeyboardShortcutProvider handlers={{}}><PromptPickerView
                anchor={{ kind: 'view', ref: { current: null } }} sessionId={null} serverId="home" canSend
                onRequestClose={() => {}}
                onApply={async (expand) => { inserted.push((await expand()).text); return true; }}
                library={{
                    documents: [{ artifactId: 'review', title: 'Review changes', folderId: null, tags: [], favorite: false, updatedAtMs: 0 }],
                    invocations: [], coverage: 'complete', isLoading: false, error: false,
                    read: async () => 'Review the latest changes', setFavorite: async () => {}, adopt: () => {}, retry: () => {},
                }}
                history={history()} folderNames={new Map()} sessionNames={new Map()}
                hardwareKeyboard initialQuery={initialQuery}
            /></KeyboardShortcutProvider>));
            const input = container.querySelector<HTMLInputElement>('[data-testid="prompt-picker-search"]')!;
            for (const shiftKey of [false, true]) {
                const tab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
                await act(async () => { input.dispatchEvent(tab); });
                expect(tab.defaultPrevented).toBe(false);
                expect(inserted).toEqual([]);
            }
            await act(async () => {
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
            });
            expect(inserted).toEqual(initialQuery === 'Review' ? ['Review the latest changes'] : []);
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
});
