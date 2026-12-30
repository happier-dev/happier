/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { installAgentInputCommonModuleMocks } from '../../agentInputTestHelpers';
import type { UserMessageHistoryEntriesSnapshot } from '@/hooks/session/useUserMessageHistoryEntries';

installAgentInputCommonModuleMocks({ reactNative: async () => await vi.importActual('react-native-web') });
const realPopover = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/components/ui/popover', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/components/ui/popover')>();
    const inline = await (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(() => Promise.resolve(original));
    return { ...inline, Popover: (props: React.ComponentProps<typeof original.Popover>) =>
        realPopover.enabled ? <original.Popover {...props} /> : <inline.Popover {...props} /> };
});

const { PromptPickerView } = await import('../AgentInputPromptPicker');
const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');

function history(): UserMessageHistoryEntriesSnapshot {
    return { entries: [], coverage: 'complete', hasMore: false, isLoading: false, error: false,
        progress: { pagesLoaded: 0, sessionsSearched: 0, totalSessions: 0 },
        loadMore: async () => history(), retry: async () => history(), stop: () => history() };
}

describe('prompt picker web keyboard', () => {
    it('cancels the inline save on Escape before dismissing the picker', async () => {
        const container = document.createElement('div');
        const anchor = document.createElement('button');
        document.body.append(anchor, container);
        const root = createRoot(container);
        const onRequestClose = vi.fn();
        const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
            .mockReturnValue(new DOMRect(100, 400, 480, 40));
        const sent = { serverId: 'home', sessionId: 's1', messageId: 'm1', seq: 4, createdAtMs: 1, text: 'Review changes' };
        const row = `history:${JSON.stringify([sent.serverId, sent.sessionId, sent.messageId])}`;
        const element = (id: string) => Array.from(document.querySelectorAll<HTMLElement>('[data-testid]'))
            .find(node => node.dataset.testid === id);
        const escape = (target: HTMLElement) => act(async () => {
            target.focus();
            target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        realPopover.enabled = true;
        try {
            await act(async () => root.render(<KeyboardShortcutProvider handlers={{}}><PromptPickerView
                anchor={{ kind: 'view', ref: { current: anchor } }} sessionId="s1" serverId="home" canSend
                onRequestClose={onRequestClose} onApply={async () => true}
                library={{ documents: [], invocations: [], coverage: 'complete', isLoading: false, error: false,
                    read: async () => '', setFavorite: async () => {}, adopt: () => {}, retry: () => {} }}
                history={{ ...history(), entries: [sent] }} folderNames={new Map()} sessionNames={new Map()} hardwareKeyboard
            /></KeyboardShortcutProvider>));
            await vi.waitFor(() => expect(element(`prompt-picker-favorite:${row}`)).toBeTruthy());
            await act(async () => element(`prompt-picker-favorite:${row}`)!.click());
            expect(element('prompt-picker-save-name')).toBeTruthy();
            await escape(element('prompt-picker-save-name')!);
            expect(onRequestClose).not.toHaveBeenCalled();
            expect(element('prompt-picker-save-name')).toBeUndefined();
            expect(element(`prompt-picker-row:${row}`)).toBeTruthy();
            await escape(element('prompt-picker-search')!);
            expect(onRequestClose).toHaveBeenCalledOnce();
        } finally {
            await act(async () => root.unmount());
            realPopover.enabled = false;
            measure.mockRestore();
            container.remove();
            anchor.remove();
        }
    });

    it('links search to the highlighted option as arrows and filtering change it', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            await act(async () => root.render(<KeyboardShortcutProvider handlers={{}}><PromptPickerView
                anchor={{ kind: 'view', ref: { current: null } }} sessionId={null} serverId="home" canSend
                onRequestClose={() => {}}
                onApply={async () => true}
                library={{
                    documents: ['Review alpha', 'Review beta'].map((title) => ({
                        artifactId: title, title, folderId: null, tags: [], favorite: false, updatedAtMs: 0,
                    })),
                    invocations: [], coverage: 'complete', isLoading: false, error: false,
                    read: async () => '', setFavorite: async () => {}, adopt: () => {}, retry: () => {},
                }}
                history={history()} folderNames={new Map()} sessionNames={new Map()}
                hardwareKeyboard initialQuery="Review"
            /></KeyboardShortcutProvider>));
            const input = container.querySelector<HTMLInputElement>('[data-testid="prompt-picker-search"]')!;
            const activeOption = () => document.getElementById(input.getAttribute('aria-activedescendant') ?? '');
            const listbox = () => document.getElementById(input.getAttribute('aria-controls') ?? '');
            expect(listbox()?.getAttribute('role')).toBe('listbox');
            expect(listbox()?.contains(activeOption())).toBe(true);
            expect(activeOption()?.textContent).toContain('Review alpha');
            await act(async () => {
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
            });
            expect(document.activeElement).toBe(input);
            expect(activeOption()?.textContent).toContain('Review beta');

            async function search(value: string) {
                await act(async () => {
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                });
            }
            await search('alpha');
            expect(activeOption()?.textContent).toContain('Review alpha');
            await search('no matching prompt');
            expect(input.hasAttribute('aria-activedescendant')).toBe(false);
            expect(input.hasAttribute('aria-controls')).toBe(false);
            expect(container.querySelector('[data-testid="prompt-picker-empty:action"]')).not.toBeNull();
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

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
