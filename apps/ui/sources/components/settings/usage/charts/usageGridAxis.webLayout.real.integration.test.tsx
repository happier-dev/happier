// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { DotGrid, Heatmap } from '@happier-dev/plugin-ui/presentation';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { SURFACE_THEME } from '../widgets/usageDailyHeldRoom.fixture';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

installWebLayoutBridge();

async function measureGrid(grid: React.ReactElement, width: number) {
    const host = document.body.appendChild(document.createElement('div'));
    host.style.width = `${width}px`;
    const root = createRoot(host);
    try {
        await act(async () => root.render(<View testID="card" style={{ width }}>{grid}</View>));
        return await measureWebLayout(host, { viewport: { width: width + 200, height: 400 }, settle: replay => act(replay),
            texts: ['Tu', 'We', 'Th', 'Fr', 'Sa', 'Su', 'Mo', '12 AM', '11 PM'] });
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
}

// Rhythm's Active days at 7D: the first and last weekday letters stood at the card's edges while the others stood
// under their days.
it.each([326, 507])('centres every weekday under its day, the first and last included (%i px)', async width => {
    const days = ['Tu', 'We', 'Th', 'Fr', 'Sa', 'Su', 'Mo'];
    const columns = days.map(day => ({ id: day, label: day }));
    const layout = await measureGrid(<Heatmap label="Active days" theme={SURFACE_THEME} layout="strip" testID="days"
        rows={[{ id: 'days', label: '' }]} columns={columns}
        cells={days.map((day, index) => ({ id: day, row: 'days', column: day, label: day, value: index }))} />, width);
    for (const day of days) {
        const column = layout.rect(`days-axis-${day}`);
        const label = layout.textRects(day)[0]!;
        expect(Math.abs((label.left + label.right) / 2 - (column.left + column.right) / 2), day).toBeLessThan(2.5);
    }
});

it('keeps an edge label wider than its column inside the card on a phone', async () => {
    const columns = Array.from({ length: 24 }, (_, hour) => ({ id: `h${hour}`, label: hour === 0 ? '12 AM' : hour === 23 ? '11 PM' : '' }));
    const layout = await measureGrid(<DotGrid label="Weekday by hour" theme={SURFACE_THEME} testID="hours"
        rows={[{ id: 'mon', label: 'Mon' }]} columns={columns}
        cells={columns.map((column, hour) => ({ id: column.id, row: 'mon', column: column.id, label: column.id, value: hour }))} />, 326);
    const card = layout.rect('card');
    for (const text of ['12 AM', '11 PM']) {
        const label = layout.textRects(text)[0]!;
        expect(label.left, text).toBeGreaterThanOrEqual(card.left - 0.5);
        expect(label.right, text).toBeLessThanOrEqual(card.right + 0.5);
    }
});
