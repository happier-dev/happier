// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View: HostView, ScrollView, Text } = await import('react-native');
    return createReanimatedModuleMock({ hostComponents: { View: HostView, ScrollView, Text } });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();
const { SettingCard, SettingCardRow } = await import('./SettingCard');
const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
const { PolicyValueSelect } = await import('@/components/machines/policy/PolicyValueSelect');

/** The window stays wide: only the card is narrow. */
const WINDOW = { width: 1440, height: 900 };

async function measureCard(widthPx: number, words: Readonly<{ label: string; interval: string; modes: readonly string[] }>) {
    const spies = [vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(WINDOW.width),
        vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(WINDOW.height)];
    window.dispatchEvent(new Event('resize'));
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View testID="column" style={{ width: widthPx }}>
                <SettingCard testID="monitoring" icon="pulse" title="Monitoring" rowsEnd="select" rows={<>
                    <SettingCardRow first controlIsField testID="mode" label={words.label} control={
                        <SegmentedTabBar compact segmentSizing="content" role="radiogroup" testIDPrefix="modes" activeTabId="2"
                            tabs={words.modes.map((label, index) => ({ id: String(index), label }))} onSelectTab={() => {}} />} />
                    <SettingCardRow controlIsField testID="interval" label={words.interval} control={
                        <PolicyValueSelect testID="seconds" fieldSpan="content" label={words.interval} value="2 s" choices={[]} selectedId={null}
                            onSelect={() => {}} />} />
                </>} />
            </View>,
        ));
        const layout = await measureWebLayout(host, { viewport: WINDOW, texts: [words.label, words.interval],
            settle: (replay) => act(replay) });
        return { row: layout.rect('mode'), label: layout.textRects(words.label)[0]!, last: layout.rect('modes:2'), first: layout.rect('modes:0'),
            intervalRow: layout.rect('interval'), intervalLabel: layout.textRects(words.interval)[0]!, select: layout.rect('seconds.trigger') };
    } finally {
        await act(async () => root.unmount());
        host.remove();
        spies.forEach(spy => spy.mockRestore());
    }
}

const RUSSIAN = { label: 'Чтение', interval: 'Считывать каждые', modes: ['Выключен', 'При просмотре', 'Всегда'] };
const ENGLISH = { label: 'Reads', interval: 'Read every', modes: ['Off', 'While viewing', 'Always'] };

// LIVE-J row 7: in a two-column machine panel at 1440 the Russian choice ran 10 px out of its 373 px card.
it('moves a choice beneath its label where a card in a wide window has no room for both', async () => {
    const { row, label, first, last, intervalRow, intervalLabel, select } = await measureCard(373, RUSSIAN);
    expect(last.right).toBeLessThanOrEqual(row.right);
    expect(first.top).toBeGreaterThanOrEqual(label.bottom);
    expect(last.bottom).toBeLessThan(row.bottom);
    // The row under it has the room, so it keeps its one line.
    expect(select.top).toBeLessThan(intervalLabel.bottom);
    expect(Math.round(select.right)).toBe(Math.round(intervalRow.right));
}, 180_000);

it.each([[373, ENGLISH], [700, RUSSIAN]] as const)('keeps a choice that fits a %i px card on its label\'s line, at the row\'s end', async (widthPx, words) => {
    const { row, label, first, last, intervalRow } = await measureCard(widthPx, words);
    expect(first.top).toBeLessThan(label.bottom);
    expect(row.right - last.right).toBeLessThanOrEqual(4);
    expect(row.height).toBe(40);
    expect(Math.round((first.top + first.bottom) / 2)).toBe(Math.round((row.top + row.bottom) / 2));
    expect(intervalRow.height).toBe(40);
}, 180_000);
