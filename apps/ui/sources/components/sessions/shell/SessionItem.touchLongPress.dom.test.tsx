// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());

const { navigate, push } = vi.hoisted(() => ({ navigate: vi.fn(), push: vi.fn() }));
const readFallbackDetailStyle = vi.hoisted(() => vi.fn());
const media = vi.hoisted(() => {
    let coarse = true;
    type Listener = (event: Readonly<{ matches: boolean; media: string }>) => void;
    const queries = new Map<string, { matches: boolean; media: string; listeners: Set<Listener>; addEventListener: (_type: string, listener: Listener) => void; removeEventListener: (_type: string, listener: Listener) => void }>();
    const matchMedia = (query: string) => {
        let entry = queries.get(query);
        if (!entry) {
            const listeners = new Set<Listener>();
            entry = {
                matches: query === '(pointer: coarse)' || query === '(hover: none)' ? coarse
                    : query === '(pointer: fine)' || query === '(hover: hover)' ? !coarse : false,
                media: query,
                listeners,
                addEventListener: (_type, listener) => { listeners.add(listener); },
                removeEventListener: (_type, listener) => { listeners.delete(listener); },
            };
            queries.set(query, entry);
        }
        return entry;
    };
    vi.stubGlobal('matchMedia', matchMedia);
    return {
        install() { vi.stubGlobal('matchMedia', matchMedia); },
        setCoarse(value: boolean) {
            coarse = value;
            const changed: Array<{ matches: boolean; media: string; listeners: Set<Listener> }> = [];
            for (const [query, entry] of queries) {
                const matches = query === '(pointer: coarse)' || query === '(hover: none)' ? coarse
                    : query === '(pointer: fine)' || query === '(hover: hover)' ? !coarse : false;
                if (entry.matches !== matches) {
                    entry.matches = matches;
                    changed.push(entry);
                }
            }
            for (const entry of changed) for (const listener of entry.listeners) listener({ matches: entry.matches, media: entry.media });
        },
    };
});
installSessionShellCommonModuleMocks({
    reactNative: () => vi.importActual('react-native-web'),
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        const module = await createUnistylesMock();
        const create = module.StyleSheet.create as (input: unknown) => unknown;
        return { ...module, StyleSheet: {
            ...module.StyleSheet,
            create(input: unknown) {
                const styles = create(input);
                // Observe the platform style read that precedes a legacy detail wrapper allocation.
                if (styles === null || typeof styles !== 'object' || !Object.hasOwn(styles, 'detailLineEnd')) return styles;
                return new Proxy(styles, {
                    get(target, key, receiver) {
                        if (key === 'detailLineEnd') readFallbackDetailStyle();
                        return Reflect.get(target, key, receiver);
                    },
                });
            },
        } };
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { navigate, push } }).module;
    },
});
// These runtime-bearing fixtures must load after the platform factory is configured;
// otherwise their imports cache the shell helper's default native host stubs.
const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
vi.doUnmock('@/agents/registry/registryUiBehavior');
vi.doUnmock('@/hooks/session/useDraft');

const { createSessionFixture } = await import('@/dev/testkit');
const { resolveSessionRowLayout } = await import('@/components/ui/lists/collection/collectionDisplaySettings');
const { createModelBackedSessionItemTestComponent } = await import('./sessionItemRowViewModelTestFixture');
const { isHappierTouchPrimaryPointer } = await import('@happier-dev/plugin-ui/environment');
const { SessionItem } = await import('./SessionItem');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storage');
const ModelBackedSessionItem = createModelBackedSessionItemTestComponent(SessionItem);

// RNW's real responder consumes touchstart/end, rather than pointer events alone.
function touch(row: HTMLElement, type: 'touchstart' | 'touchend') {
    const pointer = new MouseEvent(type === 'touchstart' ? 'pointerdown' : 'pointerup', {
        bubbles: true, button: 0, buttons: type === 'touchstart' ? 1 : 0,
    });
    Object.defineProperty(pointer, 'pointerType', { value: 'touch' });
    row.dispatchEvent(pointer);
    const point = { identifier: 1, target: row, pageX: 20, pageY: 20, clientX: 20, clientY: 20 };
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
        touches: { value: type === 'touchstart' ? [point] : [] },
        changedTouches: { value: [point] },
        targetTouches: { value: type === 'touchstart' ? [point] : [] },
    });
    row.dispatchEvent(event);
}

describe('SessionItem real web touch responder', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let previousState: ReturnType<typeof storage.getState>;
    let serverId: string;

    beforeEach(async () => {
        media.install();
        media.setCoarse(true);
        previousState = storage.getState();
        await home.reset();
        serverId = await home.addHome({ name: 'Touch row Home', serverUrl: 'https://touch-row.test', accountId: 'u1' });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        navigate.mockClear();
        push.mockClear();
    });
    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
        vi.useRealTimers();
        await home.reset();
        storage.setState(previousState, true);
    });

    async function renderRow(options: {
        layout?: React.ComponentProps<typeof ModelBackedSessionItem>['rowLayout'];
        withMark?: boolean;
        onSetTags?: React.ComponentProps<typeof ModelBackedSessionItem>['onSetTags'];
        onOpen?: (open: boolean) => void;
    } = {}) {
        const session = createSessionFixture({ id: 'touch_row', metadata: null, presence: 1 });
        function ControlledRow() {
            const [open, setOpen] = React.useState(false);
            return <ModelBackedSessionItem session={session} serverId={serverId} onTogglePinned={vi.fn()}
                rowLayout={options.layout}
                tagsEnabled={options.onSetTags !== undefined} tags={['A', 'B']} onSetTags={options.onSetTags}
                rowViewModelOverrides={options.withMark ? { rowContext: {
                    leadingMark: 'none', leadingMarkShowsProject: false, projectPlacement: 'none',
                    project: null, projectFaviconSource: null, checkout: null, machine: null,
                    pullRequest: null, changes: null, pluginContext: null, pluginMark: 'Live',
                    accessibleLabel: '', statusWords: false, currentWork: false, progress: false,
                } } : undefined}
                nativeContextMenuOpen={options.onOpen ? open : undefined}
                onNativeContextMenuOpenChange={options.onOpen ? next => { options.onOpen?.(next); setOpen(next); } : undefined}
            />;
        }
        await act(async () => root.render(
            <InjectedAuthProvider credentials={{ token: 'touch-row-test' }}>
                <ControlledRow />
            </InjectedAuthProvider>,
        ));
        const row = container.querySelector<HTMLElement>('[data-testid="session-list-item-touch_row"]');
        if (!row) throw new Error('Expected the Session row');
        return row;
    }

    async function longPressAndCheckRelease(row: HTMLElement) {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await act(async () => { touch(row, 'touchstart'); vi.advanceTimersByTime(702); });
        expect(document.querySelector('[data-testid="dropdown-option-ui_session_pin"]')).not.toBeNull();
        await act(async () => {
            touch(row, 'touchend');
            row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        });
        expect(navigate).not.toHaveBeenCalled();
    }

    it('builds the legacy detail wrapper only for a row that consumes it', async () => {
        readFallbackDetailStyle.mockClear();
        await renderRow({ withMark: true });
        expect(container.querySelector('[data-testid^="session-list-row-plugin-mark-"]')).not.toBeNull();
        expect(readFallbackDetailStyle).toHaveBeenCalledTimes(1);

        readFallbackDetailStyle.mockClear();
        await renderRow({ withMark: true, layout: resolveSessionRowLayout({ preset: 'detailed' }) });
        expect(container.querySelector('[data-testid^="session-list-row-plugin-mark-"]')).not.toBeNull();
        expect(readFallbackDetailStyle).not.toHaveBeenCalled();
    });

    it('opens once per long hold at the existing touch threshold and consumes release', async () => {
        const onOpen = vi.fn<(open: boolean) => void>();
        const row = await renderRow({ onOpen });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await act(async () => { touch(row, 'touchstart'); vi.advanceTimersByTime(399); });
        expect(onOpen.mock.calls.filter(([open]) => open)).toHaveLength(0);
        await act(async () => { vi.advanceTimersByTime(1); });
        expect(document.querySelector('[data-testid="dropdown-option-ui_session_pin"]')).not.toBeNull();
        await act(async () => { vi.advanceTimersByTime(302); });
        await act(async () => {
            touch(row, 'touchend');
            row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        });
        expect(navigate).not.toHaveBeenCalled();
        expect(onOpen.mock.calls.filter(([open]) => open)).toHaveLength(1);
    });

    it('cold coarse hold opens the menu and consumes release', async () => {
        const row = await renderRow();
        await longPressAndCheckRelease(row);
    });

    it('keeps the coarse-pointer web keyboard hold and consumes key release', async () => {
        const onOpen = vi.fn<(open: boolean) => void>();
        const row = await renderRow({ onOpen });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await act(async () => {
            row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            vi.advanceTimersByTime(350);
        });
        expect(onOpen.mock.calls.filter(([open]) => open)).toHaveLength(1);
        await act(async () => {
            row.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
        });
        expect(navigate).not.toHaveBeenCalled();
    });

    it('keeps short-tap Session navigation', async () => {
        const row = await renderRow();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await act(async () => {
            touch(row, 'touchstart');
            vi.advanceTimersByTime(50);
            touch(row, 'touchend');
            row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        });
        expect(navigate).toHaveBeenCalledTimes(1);
    });

    it('takes its actions away when the pointer is elsewhere though the row heard no leave', async () => {
        media.setCoarse(false);
        // A browser gives focus back to the menu's button without a focus ring after a pointer click; the test DOM always rings.
        const matches = Element.prototype.matches;
        const rings = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
            return selector === ':focus-visible' ? false : matches.call(this, selector);
        });
        const row = await renderRow();
        const actions = () => container.querySelector('[data-testid="session-item-pin-action"]');
        // The browser reports a pointer that crosses from the row into the menu, which is drawn elsewhere in the page.
        const cross = (from: Element | null, to: Element) => {
            from?.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: to }));
            to.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: from }));
        };
        await act(async () => cross(document.body, row));
        expect(actions()).not.toBeNull();
        const more = container.querySelector('[data-testid="session-item-more-menu"]');
        await act(async () => { more?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); });
        const option = await vi.waitFor(() => {
            const found = document.querySelector('[data-testid^="dropdown-option-"]:not([data-testid$="scroll-frame"])');
            if (!found) throw new Error('Expected the row menu');
            return found;
        });
        await act(async () => cross(row, option));
        // The menu goes away under the pointer: a removed element reports no pointerout.
        await act(async () => { option.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); });
        await vi.waitFor(() => expect(document.querySelector('[data-testid^="dropdown-option-"]')).toBeNull());
        expect(actions()).toBeNull();
        await act(async () => cross(null, row));
        expect(actions()).not.toBeNull();
        // Unpinning moves the row away under the pointer: the row hears nothing, only its new neighbour does.
        await act(async () => { document.body.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })); });
        expect(actions()).toBeNull();
        rings.mockRestore();
    });

    it.each([
        { width: 1280, menu: 'context' },
        { width: 1280, menu: 'more' },
        { width: 390, menu: 'context' },
    ] as const)('opens Follow after the $menu menu closes at $width px', async ({ width, menu }) => {
        serverId = await home.addHome({
            name: 'Following Home', serverUrl: 'https://following-row.test', accountId: 'u1', followingEnabled: true,
        });
        media.setCoarse(menu === 'context');
        const viewportWidth = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width);
        const viewportHeight = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(768);
        const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
            new DOMRect(80, 60, 200, 36),
        );
        window.dispatchEvent(new Event('resize'));
        const followOption = () => document.querySelector<HTMLElement>('[data-testid="dropdown-option-ui_session_follow"]');
        const editor = () => document.querySelector('[data-testid="account-session-follow-popover"]');
        const click = (element: HTMLElement) => element.dispatchEvent(
            new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }),
        );

        try {
            const row = await renderRow();
            if (menu === 'context') {
                await longPressAndCheckRelease(row);
                vi.useRealTimers();
            } else {
                await act(async () => row.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })));
                const more = container.querySelector<HTMLElement>('[data-testid="session-item-more-menu"]');
                if (!more) throw new Error('Expected the row menu button');
                await act(async () => click(more));
            }
            await vi.waitFor(() => expect(followOption()).not.toBeNull());
            const option = followOption()!;

            // Hold the real Dropdown's frame and timeout until the closed menu has committed.
            vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
            await act(async () => click(option));
            expect(followOption()).toBeNull();
            expect(editor()).toBeNull();
            expect(push).not.toHaveBeenCalled();
            await act(async () => { vi.advanceTimersToNextFrame(); });
            vi.useRealTimers();

            if (width === 390) {
                expect(push).toHaveBeenCalledExactlyOnceWith(`/session/touch_row/follow?serverId=${encodeURIComponent(serverId)}`);
                expect(editor()).toBeNull();
            } else {
                await vi.waitFor(() => expect(editor()).not.toBeNull());
                expect(push).not.toHaveBeenCalled();
                await act(async () => {
                    document.activeElement?.dispatchEvent(
                        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
                    );
                });
                await vi.waitFor(() => {
                    expect(editor()).toBeNull();
                    expect(document.activeElement).toBe(row);
                });
            }
        } finally {
            vi.useRealTimers();
            geometry.mockRestore();
            viewportWidth.mockRestore();
            viewportHeight.mockRestore();
            await act(async () => window.dispatchEvent(new Event('resize')));
        }
    });

    it.each([false, true])('opens one tag field from the row action (touch primary pointer: %s)', async (coarse) => {
        media.setCoarse(coarse);
        const row = await renderRow({ onSetTags: vi.fn(), layout: resolveSessionRowLayout({ preset: 'detailed' }) });
        await act(async () => {
            row.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
        });
        const tagAction = container.querySelector<HTMLElement>('[data-testid="session-item-tag-action"]');
        if (!tagAction) throw new Error('Expected the Edit tags row action');
        await act(async () => {
            tagAction.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, buttons: 1 }));
            tagAction.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, buttons: 1 }));
            tagAction.focus();
            tagAction.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true }));
            tagAction.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
            tagAction.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        });
        await vi.waitFor(() => expect(document.querySelectorAll('input')).toHaveLength(1));
        expect(navigate).not.toHaveBeenCalled();
    });

    it('updates a mounted fine-pointer row when the primary pointer becomes coarse', async () => {
        media.setCoarse(false);
        expect(isHappierTouchPrimaryPointer('web')).toBe(false);
        const row = await renderRow();
        await act(async () => media.setCoarse(true));
        expect(isHappierTouchPrimaryPointer('web')).toBe(true);
        await longPressAndCheckRelease(row);
    });
});
