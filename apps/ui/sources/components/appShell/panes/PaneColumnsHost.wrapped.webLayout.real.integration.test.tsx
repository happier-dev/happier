// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Dimensions, View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

/**
 * A page may put its own box around the columns (a Project's file drop area). That box stacks its children, as
 * every view does, so the columns bring their own row: beside each other and full height, the tool rail included.
 */

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    host = null;
});

describe('pane columns inside a page of their own, as a browser lays them out', { timeout: 300_000 }, () => {
    it.each(['session', 'editor'] as const)('keeps the tool rail beside the columns at full height (%s first)', async (arrangement) => {
        const { PaneColumnsHost } = await import('./PaneColumnsHost');
        host = document.createElement('div');
        document.body.appendChild(host);
        installWebLayoutBridge();
        root = createRoot(host);
        const viewport = { width: 1100, height: 600 };
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ ...viewport, scale: 1, fontScale: 1 });
        try {
            await act(async () => {
                root!.render(
                    <View testID="window" style={viewport}>
                        <PaneColumnsHost testID="columns" arrangement={arrangement} emptyEditorPane={<View testID="editor" style={{ flex: 1 }} />}
                            main={<View testID="page" style={{ flex: 1 }} />}
                            actionRail={<View style={{ height: 40 }} />}
                            wrapContent={(content) => <View testID="page-box" style={{ flex: 1 }}>{content}</View>} />
                    </View>,
                );
            });
            const layout = await measureWebLayout(host, { viewport });
            const rail = layout.rect('pane-action-rail-column');
            const main = layout.rect('multi-pane-main-column');
            expect([rail.top, rail.bottom]).toEqual([0, 600]);
            expect([main.top, main.bottom]).toEqual([0, 600]);
            // Editor first mirrors the row: the rail stands at the window's start, else at its end.
            if (arrangement === 'editor') expect([rail.left, main.right]).toEqual([0, 1100]);
            else expect([main.left, rail.right]).toEqual([0, 1100]);
        } finally {
            dimensions.mockRestore();
        }
    });

    it('stacks a side pane section by the pane\'s own width, not the window\'s', async () => {
        const { PaneColumnsHost } = await import('./PaneColumnsHost');
        const { ItemList } = await import('@/components/ui/lists/ItemList');
        const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
        const viewport = { width: 1440, height: 900 };
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ ...viewport, scale: 1, fontScale: 1 });
        host = document.createElement('div');
        document.body.appendChild(host);
        installWebLayoutBridge();
        root = createRoot(host);
        try {
            await act(async () => {
                root!.render(
                    <View style={viewport}>
                        <PaneColumnsHost testID="columns" main={<View style={{ flex: 1 }} />}
                            detailsPane={<View style={{ flex: 1 }} />}
                            rightPane={<ItemList>
                                <ItemGroup title="Automations" description="What starts by itself in this session."
                                    actionLayout="adaptive" action={<View testID="add" style={{ width: 220, height: 28 }} />}>
                                    <View style={{ height: 40 }} />
                                </ItemGroup>
                            </ItemList>} />
                    </View>,
                );
            });
            const layout = await measureWebLayout(host, { viewport, texts: ['Automations'] });
            const title = layout.textRects('Automations')[0]!;
            expect(layout.rect('add').top).toBeGreaterThanOrEqual(title.bottom);
            expect(title.bottom - title.top).toBeLessThan(40);
        } finally {
            dimensions.mockRestore();
        }
    });
});
