/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { useRouter } from 'expo-router';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

// Keep the rail, DropdownMenu, IconButton and HappierPressable real. Native
// styling, routing and the web/native package adapters are platform boundaries.
vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { InboxSummaryProvider } from '@/hooks/inbox/useInboxSummary';
import { resolveCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { getStorage } from '@/sync/domains/state/storage';
import { navigationPlacementPatch } from '@/sync/domains/settings/navigationPlacement';
import { AppRail, AppRailSurface } from './AppRail';
import { buildAppRailEntries } from './appRailModel';

describe('AppRail More activation through DropdownMenu', () => {
    it('activates the Inbox link with Space exactly once', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const onOpen = vi.fn();
        const entries = buildAppRailEntries(resolveCompactAppDestinations({ builtins: { inbox: true }, pages: [] }));
        try {
            await act(async () => root.render(<InjectedAuthProvider credentials={null}><InboxSummaryProvider>
                <AppRailSurface entries={entries} activeId="inbox" onOpen={onOpen}
                    preferences={{ orderedIds: [], placements: { inbox: 'pinned' } }} renderFooter={() => null} />
            </InboxSummaryProvider></InjectedAuthProvider>));
            const inbox = container.querySelector<HTMLElement>('[data-testid="app-rail:inbox"]')!;
            await act(async () => {
                inbox.focus();
                inbox.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
                inbox.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }));
            });
            await vi.waitFor(() => expect(onOpen).toHaveBeenCalledOnce());
            expect(onOpen.mock.calls[0]?.[0].id).toBe('inbox');
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
    it.each(['projects', 'inbox'])('keeps one rail Tab stop on %s, visits overflow and footer with arrows, and activates only on Enter/Space', async (activeId) => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const onOpen = vi.fn();
        const entries = buildAppRailEntries(resolveCompactAppDestinations({
            builtins: { externalSessions: true, inbox: true, workflows: true, friends: true }, pages: [],
        }));
        try {
            await act(async () => root.render(<InjectedAuthProvider credentials={null}><InboxSummaryProvider>
                <AppRailSurface entries={entries} activeId={activeId} onOpen={onOpen}
                    preferences={{ orderedIds: [], placements: { projects: 'pinned', search: 'pinned', inbox: 'pinned', friends: 'overflow' } }}
                    renderFooter={item => <button data-testid={item.id}>{item.title}</button>} />
            </InboxSummaryProvider></InjectedAuthProvider>));
            const rail = container.querySelector<HTMLElement>('[data-testid="app-rail"]')!;
            const projects = rail.querySelector<HTMLElement>('[data-testid="app-rail:projects"]')!;
            const controls = () => Array.from(rail.querySelectorAll<HTMLElement>('button,[role="button"],[role="link"]'));
            const key = async (value: string) => act(async () => {
                document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
            });
            expect(controls().filter(control => control.tabIndex === 0)).toEqual([
                rail.querySelector(`[data-testid="app-rail:${activeId}"]`),
            ]);
            await act(async () => projects.focus());
            await key('End');
            expect(document.activeElement).toBe(controls().at(-1));
            await key('Home');
            expect(document.activeElement).toBe(controls()[0]);
            await key('ArrowDown');
            const visited = document.activeElement;
            expect(visited).toBe(controls()[1]);
            expect(onOpen).not.toHaveBeenCalled();
            expect(controls().filter(control => control.tabIndex === 0)).toEqual([visited]);
            await key('End');
            await key('ArrowDown');
            expect(document.activeElement).toBe(controls()[0]);
            await act(async () => {
                projects.focus();
                projects.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                projects.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
                if (projects.tagName === 'BUTTON') projects.click();
            });
            expect(onOpen).toHaveBeenCalledOnce();
            onOpen.mockClear();
            const inbox = rail.querySelector<HTMLElement>('[data-testid="app-rail:inbox"]')!;
            expect(inbox.getAttribute('role')).toBe('link');
            await act(async () => inbox.focus());
            await key(' ');
            await act(async () => inbox.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true })));
            expect(onOpen).toHaveBeenCalledOnce();
            expect(onOpen.mock.calls[0]?.[0].id).toBe('inbox');
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
    it.each(['pointer', 'Enter', ' '] as const)('opens and announces its menu with %s', async (input) => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280);
        const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(577);
        window.dispatchEvent(new Event('resize'));
        const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 100, 36, 36));
        const entries = buildAppRailEntries(resolveCompactAppDestinations({
            builtins: { externalSessions: true, inbox: true, workflows: true, friends: true }, pages: [],
        }));
        try {
            await act(async () => {
                root.render(<InjectedAuthProvider credentials={null}><InboxSummaryProvider>
                    <AppRailSurface entries={entries} activeId={null} onOpen={() => {}}
                        preferences={{ orderedIds: [], placements: { projects: 'overflow' } }}
                        renderFooter={() => null} onCustomize={() => {}} />
                </InboxSummaryProvider></InjectedAuthProvider>);
            });
            const trigger = container.querySelector<HTMLElement>('[data-testid="app-rail-more.trigger"]');
            expect(trigger).not.toBeNull();
            expect(trigger!.getAttribute('aria-expanded')).toBe('false');
            await act(async () => {
                if (input === 'pointer') {
                    trigger!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
                    trigger!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
                    trigger!.click();
                } else {
                    trigger!.focus();
                    trigger!.dispatchEvent(new KeyboardEvent('keydown', { key: input, bubbles: true }));
                    trigger!.dispatchEvent(new KeyboardEvent('keyup', { key: input, bubbles: true }));
                    // jsdom does not synthesize native button activation from keys.
                    if (trigger!.tagName === 'BUTTON') trigger!.click();
                }
            });
            await vi.waitFor(() => {
                expect(trigger!.getAttribute('aria-expanded')).toBe('true');
                expect(document.querySelector('[data-testid="app-rail-more:projects"]')).not.toBeNull();
            });
        } finally {
            await act(async () => root.unmount());
            container.remove();
            bounds.mockRestore();
            width.mockRestore();
            height.mockRestore();
        }
    });

    it('navigates to Machines when the More menu selects its row by keyboard', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280);
        const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(577);
        window.dispatchEvent(new Event('resize'));
        const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 100, 36, 36));
        const initialState = getStorage().getState();
        getStorage().getState().applyLocalSettings({
            navigationSurfacePlacementsV1: navigationPlacementPatch('appRail', {
                orderedIds: ['app-rail-machines', 'app-rail-usage'],
                placements: { 'app-rail-machines': 'overflow', 'app-rail-usage': 'overflow' },
            }),
        }, { source: 'ui' });
        const router = useRouter();
        vi.mocked(router.navigate).mockClear();
        try {
            await act(async () => {
                root.render(<InjectedAuthProvider credentials={null}><InboxSummaryProvider>
                    <AppRail />
                </InboxSummaryProvider></InjectedAuthProvider>);
            });
            const trigger = container.querySelector<HTMLElement>('[data-testid="app-rail-more.trigger"]')!;
            await act(async () => { trigger.click(); });
            const frame = await vi.waitFor(() => {
                const found = document.querySelector<HTMLElement>('[data-testid="app-rail-more:app-rail-machines:scroll-frame"]');
                expect(found).not.toBeNull();
                return found!;
            });
            expect(frame.querySelector('[aria-label="settings.machines"]')).not.toBeNull();
            for (const id of ['app-rail-machines', 'app-rail-usage']) {
                const row = document.querySelector<HTMLElement>(`[data-testid="app-rail-more:${id}"]`);
                expect(row).not.toBeNull();
                expect(getComputedStyle(row!.parentElement!).alignSelf).toBe('stretch');
            }
            const key = (value: string) => frame.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
            await act(async () => { key('Home'); });
            await act(async () => { key('Enter'); });
            await vi.waitFor(() => {
                expect(router.navigate).toHaveBeenCalledExactlyOnceWith('/machines');
                expect(trigger.getAttribute('aria-expanded')).toBe('false');
            });
        } finally {
            await act(async () => root.unmount());
            container.remove();
            getStorage().setState(initialState, true);
            bounds.mockRestore();
            width.mockRestore();
            height.mockRestore();
        }
    });
});
