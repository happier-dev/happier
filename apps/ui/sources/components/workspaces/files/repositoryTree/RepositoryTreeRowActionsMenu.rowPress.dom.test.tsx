/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FilesystemBrowserNode } from '@/components/ui/filesystemBrowser/filesystemBrowserTypes';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The window, its layout and the pointer are the platform; row, menu, popover and press responder stay real.
const VIEWPORT = { width: 1440, height: 900 };
const pointer = vi.hoisted(() => {
    const state = { touch: false };
    const matchMedia = (query: string) => ({
        matches: query === '(pointer: coarse)' || query === '(hover: none)' ? state.touch
            : query === '(pointer: fine)' || query === '(hover: hover)' ? !state.touch : false,
        media: query, addEventListener: () => {}, removeEventListener: () => {},
    });
    vi.stubGlobal('matchMedia', matchMedia);
    return { state, install: () => vi.stubGlobal('matchMedia', matchMedia) };
});
vi.mock('react-native', async () => ({
    ...(await vi.importActual<typeof import('react-native-web')>('react-native-web')),
    useWindowDimensions: () => ({ ...VIEWPORT, scale: 1, fontScale: 1 }),
    Dimensions: { get: () => ({ ...VIEWPORT, scale: 1, fontScale: 1 }), addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/utils/web/reactDomCjs', async () => {
    const ReactDOM = await import('react-dom');
    return { requireReactDOM: () => ReactDOM };
});

const { FilesystemBrowserRow } = await import('@/components/ui/filesystemBrowser/FilesystemBrowserRow');
const { RepositoryTreeRowActionsMenu } = await import('./RepositoryTreeRowActionsMenu');

/** The row stands near the end of a 320 px column; its trailing edge is where the menu hangs from. */
const ROW = { right: 312, centerY: 300 };
const MENU = { width: 240, height: 320 };
const file: FilesystemBrowserNode = { path: 'notes.md', name: 'notes.md', type: 'file', depth: 0, isExpanded: false, isLoadingChildren: false };

const px = (value: string) => Number.parseFloat(value) || 0;
/** jsdom has no layout: a box in the row is as large as it says, or as what stands in its flow; empty is 0×0. */
function boxOf(element: Element): { width: number; height: number } {
    const style = getComputedStyle(element);
    const flow = [...element.children].filter(child => getComputedStyle(child).position !== 'absolute').map(boxOf);
    return {
        width: px(style.width) || Math.max(0, ...flow.map(box => box.width)),
        height: px(style.height) || Math.max(0, ...flow.map(box => box.height)),
    };
}

describe('a file row and its menu', () => {
    let container: HTMLDivElement;
    let root: Root;
    const opened = vi.fn();

    beforeEach(() => {
        pointer.install();
        opened.mockReset();
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (!this.closest('[data-testid="row"]')) return new DOMRect(0, 0, MENU.width, MENU.height);
            const { width, height } = boxOf(this);
            return new DOMRect(ROW.right - width, ROW.centerY - height / 2, width, height);
        });
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
    });
    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
        vi.restoreAllMocks();
    });

    async function renderRow(selected: boolean) {
        await act(async () => root.render(
            <FilesystemBrowserRow testID="row" node={file} title={file.name} icon={null} disclosure selected={selected} onPress={opened}
                rowActions={control => (
                    <RepositoryTreeRowActionsMenu path={file.path} kind="file" disableWriteActions={false} downloadActionsEnabled
                        control={control} onSelect={() => {}} />
                )} />,
        ));
        return container.querySelector<HTMLElement>('[data-testid="row"]')!;
    }
    const settle = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
    const menuPanel = () => document.querySelector('[data-testid="repository-tree-menuitem-rename"]')
        ?.closest<HTMLElement>('[id^="popover-"]') ?? null;

    it('shows the menu of a long press at the row, in a wide window under a finger', async () => {
        pointer.state.touch = true;
        const row = await renderRow(false);
        const point = { identifier: 1, target: row, pageX: 20, pageY: 300, clientX: 20, clientY: 300 };
        const touch = (type: 'touchstart' | 'touchend') => {
            const event = new Event(type, { bubbles: true, cancelable: true });
            const down = type === 'touchstart' ? [point] : [];
            Object.defineProperties(event, { touches: { value: down }, targetTouches: { value: down }, changedTouches: { value: [point] } });
            row.dispatchEvent(event);
        };
        await act(async () => touch('touchstart'));
        await settle(700);
        // A browser follows the lifted finger with a mouse press on the same row, which focuses it unless refused.
        await act(async () => {
            row.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true }));
            touch('touchend');
        });
        await act(async () => {
            if (row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))) row.focus();
            row.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
            row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
        });
        await settle(400);

        const panel = menuPanel();
        expect(panel).not.toBeNull();
        expect(panel!.style.opacity).toBe('1');
        const top = Number.parseFloat(panel!.style.top);
        expect(top).toBeGreaterThan(ROW.centerY);
        expect(top).toBeLessThan(ROW.centerY + 60);
        expect(opened).not.toHaveBeenCalled();
        // The next focus change is the person's own: leaving the menu still closes it.
        await act(async () => row.focus());
        await settle(400);
        expect(menuPanel()).toBeNull();
    });

    it('opens the menu, not the file, from the … under a mouse', async () => {
        pointer.state.touch = false;
        const row = await renderRow(true);
        const trigger = row.querySelector<HTMLElement>('[data-testid^="repository-tree-row-menu-"]')!;
        expect(trigger).not.toBeNull();
        await act(async () => {
            for (const type of ['mousedown', 'mouseup', 'click']) {
                trigger.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === 'mousedown' ? 1 : 0, detail: 1 }));
            }
        });
        await settle(400);
        expect(menuPanel()?.style.opacity).toBe('1');
        expect(opened).not.toHaveBeenCalled();
    });
});
