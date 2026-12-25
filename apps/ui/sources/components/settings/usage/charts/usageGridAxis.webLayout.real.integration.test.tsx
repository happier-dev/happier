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

async function measureGrid(grid: React.ReactElement, width: number, prepare?: (host: HTMLElement) => void) {
    const host = document.body.appendChild(document.createElement('div'));
    host.style.width = `${width}px`;
    const root = createRoot(host);
    try {
        await act(async () => root.render(<View testID="card" style={{ width }}>{grid}</View>));
        prepare?.(host);
        return await measureWebLayout(host, { viewport: { width: width + 200, height: 400 }, settle: replay => act(replay),
            texts: ['Tu', 'We', 'Th', 'Fr', 'Sa', 'Su', 'Mo', '12 AM', '11 PM', 'Mon', 'Tue', '3 AM'] });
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

// Night shift with three hours: square cells shared the whole card, so one weekday row was 340 px tall on a desktop
// and one circle 86 px wide on a phone.
const FILLED = 'rgb(1, 2, 3)';
it.each([
    { hours: 1, width: 1048 }, { hours: 3, width: 1048 }, { hours: 8, width: 1048 }, { hours: 1, width: 326 }, { hours: 3, width: 326 },
])('keeps $hours hours as small as a day of hours, each under its labels ($width px)', async ({ hours, width }) => {
    const columns = Array.from({ length: hours }, (_, hour) => ({ id: `h${hour}`, label: hour === 0 ? '3 AM' : '' }));
    const layout = await measureGrid(<DotGrid label="Night" theme={SURFACE_THEME} testID="night" columns={columns}
        rows={['Mon', 'Tue'].map(day => ({ id: day, label: day }))}
        cells={['Mon', 'Tue'].flatMap(day => columns.map(column => ({ id: `${day}-${column.id}`, row: day, column: column.id,
            label: `${day} ${column.id}`, value: 1, color: day === 'Mon' && column.id === 'h0' ? FILLED : 'rgb(9, 9, 9)' })))} />, width, host => {
        // Selecting the first cell draws its ring.
        act(() => host.querySelector<HTMLElement>('[data-testid="night.plot"] [role="button"]')!.focus());
        for (const element of host.querySelectorAll<HTMLElement>('div')) {
            const style = getComputedStyle(element);
            if (style.backgroundColor === FILLED) element.dataset.testid = 'filled';
            if (style.borderTopWidth === '2px') element.dataset.testid = 'ring';
        }
    });
    const middle = (rect: { left: number; right: number }) => (rect.left + rect.right) / 2;
    const level = (rect: { top: number; bottom: number }) => (rect.top + rect.bottom) / 2;
    const [monday, tuesday] = [layout.textRects('Mon')[0]!, layout.textRects('Tue')[0]!];
    // The widest full grid (24 hours in 879 px, where Rhythm still stands alone) draws 32 px cells and a 4 px gap.
    expect(level(tuesday) - level(monday)).toBeLessThanOrEqual(36.5);
    const filled = layout.rect('filled');
    expect(filled.width).toBeLessThanOrEqual(32);
    expect(Math.abs(filled.width - filled.height)).toBeLessThan(0.5);
    expect(Math.abs(level(filled) - level(monday))).toBeLessThan(1);
    expect(Math.abs(middle(filled) - middle(layout.rect('night-axis-h0')))).toBeLessThan(1);
    expect(Math.abs(middle(filled) - middle(layout.textRects('3 AM')[0]!))).toBeLessThan(2.5);
    const ring = layout.rect('ring');
    expect(Math.abs(middle(ring) - middle(filled))).toBeLessThan(1);
    expect(ring.width).toBeLessThanOrEqual(32.5);
});
