// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

import { SurfaceFreshnessLine } from './SurfaceFreshnessLine';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// A browser reports a box only when its size changes, never when it merely moved.
installWebLayoutBridge({ sizeChangesOnly: true });

const REASON = 'The computer driver isn’t available';

// LIVE-21a: a phone's strip read "As of 10:24 AM ·" with the reason on the next line.
it('draws the dot only while the time and its reason share a line, as the strip narrows and widens', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<View style={{ width: '100%' }}>
            <SurfaceFreshnessLine testID="stale" tone="warning" asOf={Date.now()} reason={REASON}
                actions={[{ label: 'Retry', onPress: () => {} }, { label: 'Details', onPress: () => {} }]} />
        </View>));
        for (const [width, dots] of [[900, 1], [300, 0], [900, 1]] as const) {
            const layout = await measureWebLayout(host, { viewport: { width, height: 300 }, texts: [' · ', REASON], settle: (replay) => act(replay) });
            expect(layout.textRects(REASON)).toHaveLength(1);
            expect(layout.textRects(' · '), `${width} px`).toHaveLength(dots);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
}, 120_000);
