// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

import type { SelectionListFilter, SelectionListStep } from './_types';

const desktop = vi.hoisted(() => ({ width: 1440, height: 900 }));
// The window is a platform boundary: a desktop browser, where a chip's chooser opens as an anchored popover.
vi.mock('react-native', async () => ({
    ...await vi.importActual<typeof import('react-native-web')>('react-native-web'),
    useWindowDimensions: () => ({ ...desktop, scale: 1, fontScale: 1 }),
    Dimensions: { get: () => ({ ...desktop, scale: 1, fontScale: 1 }), addEventListener: () => ({ remove() {} }) },
}));
vi.mock('@shopify/react-native-skia', async () =>
    (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock(),
);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// The virtualizer is a third-party boundary (the testkit mock renders every item); the real list body, row and
// popover around it are what decide the width.
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const native = await import('react-native');
    const mock = createReanimatedModuleMock();
    const Animated = { ...mock.default, View: native.View, ScrollView: native.ScrollView, Text: native.Text };
    return { ...mock, ...Animated, default: Animated };
});
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

installWebLayoutBridge();
const { SelectionListFilterChip } = await import('./SelectionListFilterChips');
const { SelectionList } = await import('./SelectionList');

/** The Machine picker's row: a name and status beside CPU, Memory and Disk-free columns that never shrink. */
const machineRoster: SelectionListStep = {
    id: 'root',
    sections: [{
        kind: 'static',
        id: 'machines',
        virtualization: 'force',
        options: [{
            id: 'machine',
            label: 'NLDW6-3-11-20',
            subtitle: 'Online · Version 0.0.0',
            rightAccessory: (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                    <View style={{ width: 76, height: 16 }} />
                    <View style={{ width: 76, height: 16 }} />
                    <View style={{ width: 48, height: 16 }} />
                </View>
            ),
        }],
    }],
};

const filter: SelectionListFilter = {
    id: 'run-on',
    label: 'Run on',
    valueLabel: 'NLDW6-3-11-20',
    popoverSize: 'large',
    renderPopoverContent: () => (
        <SelectionList testID="picker" rootStep={machineRoster} selectedOptionId="machine" onSelect={() => {}}
            onRequestClose={() => {}} roster maxHeight={400} optionPresentation="menu" />
    ),
};

it("keeps a machine chooser's name and status on readable lines in the chip's popover on a desktop window", async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        const render = (open: boolean) => act(async () => root.render(
            <View style={{ position: 'absolute', left: 1100, top: 80 }}>
                <SelectionListFilterChip filter={{ ...filter, open }} placement="inline" />
            </View>,
        ));
        // The chip is drawn and measured first, as a reader sees it before opening it.
        await render(false);
        await measureWebLayout(document.body, { viewport: { width: 1440, height: 900 }, settle: replay => act(replay) });
        await render(true);
        const measure = () => measureWebLayout(document.body, {
            viewport: { width: 1440, height: 900 },
            texts: ['NLDW6-3-11-20', 'Online · Version 0.0.0'],
            settle: replay => act(replay),
        });
        await measure();
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
        const layout = await measure();
        const status = layout.textRects('Online · Version 0.0.0');
        const name = layout.textRects('NLDW6-3-11-20').find(rect => rect.top > 120);
        expect(status.length).toBeGreaterThan(0);
        expect(name).toBeDefined();
        // One line each: a squeezed name column wraps the status a character per line and clips the name.
        expect(status[0]!.height).toBeLessThan(24);
        expect(status[0]!.width).toBeGreaterThanOrEqual(120);
        expect(name!.width).toBeGreaterThanOrEqual(80);
        expect(name!.clipped).not.toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
