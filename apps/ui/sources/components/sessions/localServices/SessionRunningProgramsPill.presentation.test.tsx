import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

// Scene 3 (bxw): the Programs list is an anchored popover on a wide screen and the shared bottom sheet on a
// phone, and with six or more programs only the rows scroll while the heading and the Stop all footer stay put.
// The real Popover decides the shell from the window, so the window is the only boundary supplied here.
const viewport = vi.hoisted(() => ({ width: 390, height: 844 }));

installPopoverCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeNativeMock({ platformOS: 'ios' }, {
            useWindowDimensions: () => viewport,
            Dimensions: {
                get: () => ({ ...viewport, scale: 1, fontScale: 1 }),
                addEventListener: () => ({ remove: () => {} }),
            },
        });
    },
});

// Safe-area measurements come from the device SDK (the testkit's complete mock); overlay policy remains real.
vi.mock('react-native-safe-area-context', async () => {
    const { createSafeAreaContextMock } = await import('@/dev/testkit/mocks/safeAreaContext');
    return createSafeAreaContextMock({ top: 24, right: 0, bottom: 34, left: 0 });
});

const { SessionRunningProgramsPill } = await import('./SessionRunningProgramsPill');
type Item = import('./SessionRunningProgramsPill').SessionRunningProgramItem;

afterEach(() => {
    viewport.width = 390;
    viewport.height = 844;
    standardCleanup();
});

const SIX_PROGRAMS: readonly Item[] = Array.from({ length: 6 }, (_, index) => ({
    id: `bg:sess-1:term-1:${4100 + index}`,
    name: index === 0 ? 'vite dev --host 0.0.0.0 --port 5173 --strictPort --clearScreen false' : `worker-${index}`,
    pid: 4100 + index,
    uptimeMs: 60_000 * (index + 1),
    status: 'running' as const,
    ports: [5173 + index],
}));

type Node = ReturnType<Awaited<ReturnType<typeof renderScreen>>['findByTestId']> & object;

function scrollerHolding(node: Node): Node | null {
    let current: Node | null = node.parent as Node | null;
    while (current) {
        const type = current.type as unknown;
        const name = typeof type === 'string' ? type : (type as { displayName?: string; name?: string } | null)?.displayName
            ?? (type as { name?: string } | null)?.name;
        if (name?.endsWith('ScrollView')) return current;
        current = current.parent as Node | null;
    }
    return null;
}

async function openSix() {
    const screen = await renderScreen(<SessionRunningProgramsPill programs={SIX_PROGRAMS} open onOpenChange={() => {}}
        onStop={() => undefined} />);
    const row = screen.findByTestId(`session-program-row-${SIX_PROGRAMS[5]!.id}`);
    expect(row).not.toBeNull();
    return { screen, row: row! };
}

describe('SessionRunningProgramsPill presentation', () => {
    it('opens as the shared bottom sheet on a phone, with the list scrolling under a pinned heading and Stop all', async () => {
        const { screen, row } = await openSix();
        const sheet = screen.findByTestId('popover-phone-sheet');
        expect(sheet).not.toBeNull();
        expect(sheet!.findAllByProps({ testID: `session-program-row-${SIX_PROGRAMS[5]!.id}` }).length).toBeGreaterThan(0);

        const scroller = scrollerHolding(row);
        expect(scroller).not.toBeNull();
        expect(scroller!.findAllByProps({ testID: 'session-running-programs-stop-all' })).toHaveLength(0);
        expect(scroller!.findAllByProps({ testID: 'session-running-programs-heading' })).toHaveLength(0);
        expect(screen.findByTestId('session-running-programs-stop-all')).not.toBeNull();
        expect(screen.findByTestId('session-running-programs-heading')).not.toBeNull();
    });

    it('stays an anchored popover on a wide screen, with the same pinned heading and footer around the rows', async () => {
        viewport.width = 1440;
        viewport.height = 900;
        const { screen, row } = await openSix();
        expect(screen.findByTestId('popover-phone-sheet')).toBeNull();

        const scroller = scrollerHolding(row);
        expect(scroller).not.toBeNull();
        expect(scroller!.findAllByProps({ testID: 'session-running-programs-stop-all' })).toHaveLength(0);
        expect(scroller!.findAllByProps({ testID: 'session-running-programs-heading' })).toHaveLength(0);
    });
});
