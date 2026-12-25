// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';

/**
 * L15 (reload 309, cold heavy-account Overview): a held card is grow-only. Daily's first-read room on the Usage page is
 * measured in a real browser beside the chart it settles into, at the same width and plot height; it may not be taller.
 */

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

installWebLayoutBridge();

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    host = null;
});

const PLOT_PX = 140;

async function measureHeldAndSettled(width: number) {
    const { UsageBodyReading } = await import('./usageBodyKit');
    const { UsageWidgetBodyBatchContext, UsageWidgetPageHeaderContext } = await import('./usageWidgetPageContext');
    const { UsageDailyChart, SURFACE_THEME } = await import('./usageDailyHeldRoom.fixture');
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    // On the Usage page the batch context is present from the first frame: coverage is the page's to say.
    const batch = {} as React.ContextType<typeof UsageWidgetBodyBatchContext>;
    const waitingOn = { slice: { sources: [] } as unknown as UsageQueryResultSlice, sources: ['accounting'] as const };
    await act(async () => {
        root!.render(<UsageWidgetPageHeaderContext.Provider value><UsageWidgetBodyBatchContext.Provider value={batch}>
            <View style={{ width }}>
                <View testID="held"><UsageBodyReading testID="held-body" shape={{ kind: 'chart', plotPx: PLOT_PX }} waitingOn={waitingOn} /></View>
                <View testID="settled"><UsageDailyChart theme={SURFACE_THEME} plotPx={PLOT_PX} /></View>
            </View>
        </UsageWidgetBodyBatchContext.Provider></UsageWidgetPageHeaderContext.Provider>);
    });
    const measured = await measureWebLayout(host, { viewport: { width: Math.max(width, 400), height: 800 }, settle: replay => act(replay) });
    return { held: measured.rect('held').height, settled: measured.rect('settled').height };
}

describe('Daily first-read room on the Usage page, as a browser lays it out', () => {
    it.each([326, 694])('is never taller than the chart it settles into (%i px)', async (width) => {
        const { held, settled } = await measureHeldAndSettled(width);
        expect(held, `held ${held} px, settled ${settled} px`).toBeLessThanOrEqual(settled);
        // Grow-only, not empty: the hold still keeps the chart's room within its axis and legend lines.
        expect(held).toBeGreaterThanOrEqual(settled - 24);
    });
});

describe('Usage punchcard first-read room, as a browser lays it out', () => {
    it.each([326, 600])('matches the settled weekday and hour grid (%i px)', async (width) => {
        const { DotGrid, resolveHappierDataGridContentHeightPx, resolveHappierDataGridGeometry } = await import('@happier-dev/plugin-ui/presentation');
        const { SURFACE_THEME } = await import('./usageDailyHeldRoom.fixture');
        const rows = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(label => ({ id: label, label }));
        const columns = Array.from({ length: 24 }, (_, hour) => ({ id: String(hour), label: hour % 6 === 0 ? `${hour}:00` : '' }));
        const cells = rows.flatMap(row => columns.map(column => ({
            id: `${row.id}-${column.id}`, row: row.id, column: column.id, label: `${row.label}, hour ${column.id}`, value: 1,
        })));
        const geometry = resolveHappierDataGridGeometry({
            variant: 'dots', rows: rows.length, columns: columns.length, wideRowLabels: true, columnLabels: true,
        });
        const held = resolveHappierDataGridContentHeightPx(geometry, rows.length, columns.length, width);
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => {
            root!.render(<View testID="punchcard" style={{ width }}>
                <DotGrid theme={SURFACE_THEME} label="Usage by weekday and hour" {...{ rows, columns, cells }} />
            </View>);
        });
        const measured = await measureWebLayout(host, { viewport: { width: Math.max(width, 400), height: 800 }, settle: replay => act(replay) });
        expect(measured.rect('punchcard').height).toBeCloseTo(held, 0);
    });
});
