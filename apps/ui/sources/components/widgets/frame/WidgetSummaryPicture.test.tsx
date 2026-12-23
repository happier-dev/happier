import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StyleSheet, View } from 'react-native';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { WidgetSummary } from './WidgetSummary';
import { WidgetSummaryPicture } from './WidgetSummaryPicture';

vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

afterEach(standardCleanup);

describe('a Small card\'s summary and picture', () => {
    const draw = (row: 'regular' | 'compact', width: number, room: number) => renderScreen(
        <WidgetPresentationProvider value={{ size: 'small', footprint: getWidgetSizeFootprintV1('home', row === 'regular' ? 'medium' : 'small')!,
            geometry: { width, height: room }, bodyAllowance: room }}>
            <WidgetSummaryPicture testID="glance" summary={{ figure: '28 sur 30', unit: 'exécutions réussies aujourd’hui', sentence: 'La plus longue a pris 12 min.' }}
                picture={({ width: across, height }) => <View testID="picture" style={{ width: across, height }} />} />
        </WidgetPresentationProvider>);
    const picture = (screen: Awaited<ReturnType<typeof draw>>) => StyleSheet.flatten(screen.findHostByTestId('picture')!.props.style) as { width: number; height: number };

    it('stands the summary over a full-width picture in a regular-height card, together filling its room', async () => {
        const screen = await draw('regular', 321, 232);
        expect(screen.findByType(WidgetSummary).props.widthPx).toBe(321);
        expect(picture(screen).width).toBe(321);
        // Words that take one more line give the picture that much less room, so the card keeps its height.
        const measure = (height: number) => act(async () => {
            screen.findHostByTestId('glance.summary-room')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 321, height } } });
        });
        await measure(54);
        const one = picture(screen).height;
        expect(54 + 16 + one).toBe(232);
        await measure(74);
        expect(picture(screen).height).toBe(one - 20);
    });

    it('sets them side by side in a short card, and tells the summary the room it really has', async () => {
        const screen = await draw('compact', 479, 94);
        const words = screen.findByType(WidgetSummary).props.widthPx as number;
        expect(words).toBeLessThan(479 / 2);
        expect(words + 16 + picture(screen).width).toBe(479);
        expect(picture(screen).height).toBe(94);
    });
});
