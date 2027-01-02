// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

installWebLayoutBridge();
const { SelectableRow } = await import('./SelectableRow');

const LONG_PLACE = 'a-really-long-folder-name-that-can-never-fit-into-a-narrow-menu-row';
const STATUS = '\u00a0\u00b7 Permission required';

it.each([['short-folder', false], [LONG_PLACE, true]] as const)('keeps the fact after the subtitle %s whole and inside its row', async (place, cut) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View style={{ width: 300 }}>
                <SelectableRow testID="row" presentation="menu" title="Plan the release" subtitle={place}
                    subtitleTrailing="Permission required" subtitleLines={1} onPress={() => {}} />
            </View>,
        ));
        const layout = await measureWebLayout(host, {
            viewport: { width: 390, height: 300 }, texts: [place, STATUS], settle: (replay) => act(replay),
        });
        const name = layout.textRects(place)[0]!;
        const status = layout.textRects(STATUS)[0]!;
        expect(status.scrollWidth).toBeLessThanOrEqual(status.width + 1);
        expect(status.right).toBeLessThanOrEqual(300);
        expect(status.left).toBeGreaterThanOrEqual(name.right - 1);
        expect(name.scrollWidth! > name.width + 1).toBe(cut);
        // A short place keeps its status beside it, not at the row's far end.
        expect(status.left - name.right).toBeLessThanOrEqual(2);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
}, 180_000);
