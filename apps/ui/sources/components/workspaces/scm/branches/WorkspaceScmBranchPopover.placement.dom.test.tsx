/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

// Seen on a 1440 window with the Git pane beside the Browser: the menu opened at the trigger's left edge and lost its
// right side, with the check of the current branch, past the window.
const viewport = vi.hoisted(() => ({ width: 1440, height: 900 }));
installPopoverCommonModuleMocks({
    reactNative: async () => ({
        ...(await vi.importActual<typeof import('react-native-web')>('react-native-web')),
        // Physical dimensions are the boundary; placement and portals stay real.
        useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
        Dimensions: {
            get: () => ({ ...viewport, scale: 1, fontScale: 1 }),
            addEventListener: () => ({ remove: () => {} }),
        },
    }),
});
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { WorkspaceScmBranchPopover } = await import('./WorkspaceScmBranchPopover');

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
    await cleanup?.();
    cleanup = null;
    vi.restoreAllMocks();
});

async function openMenuBox(trigger: Readonly<{ x: number; width: number }>) {
    const container = document.createElement('div');
    document.body.append(container);
    // jsdom has no layout: the window rect of the trigger and its anchor is the measured boundary.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this === document.body || this === document.documentElement) return new DOMRect(0, 0, viewport.width, viewport.height);
        return this !== container && container.contains(this)
            ? new DOMRect(trigger.x, 69, trigger.width, 18)
            : new DOMRect(0, 0, 360, 416);
    });
    const root = createRoot(container);
    cleanup = async () => { await act(async () => root.unmount()); container.remove(); };
    const menu = (open: boolean) => (
        <WorkspaceScmBranchPopover open={open} onOpenChange={() => {}} currentBranch="main" triggerAppearance="line"
            branchItems={[{ id: 'branch:main', title: 'main' }]} worktreeItems={[]} onSelectItem={() => {}} />
    );
    await act(async () => root.render(menu(false)));
    await act(async () => root.render(menu(true)));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
    const panel = document.querySelector<HTMLElement>('[id^="popover-"]');
    expect(panel?.style.opacity).toBe('1');
    return { left: Number.parseFloat(panel!.style.left), width: Number.parseFloat(panel!.style.width) };
}

it('keeps the 360px branch menu independent of a narrow trigger near the window edge', async () => {
    const box = await openMenuBox({ x: 1130, width: 62 });
    expect(box.width).toBe(360);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.left + box.width).toBeLessThanOrEqual(viewport.width);
});

it('fits the branch menu on a phone', async () => {
    Object.assign(viewport, { width: 390, height: 844 });
    const box = await openMenuBox({ x: 20, width: 62 });
    expect(box.width).toBeGreaterThanOrEqual(280);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.left + box.width).toBeLessThanOrEqual(viewport.width);
});
