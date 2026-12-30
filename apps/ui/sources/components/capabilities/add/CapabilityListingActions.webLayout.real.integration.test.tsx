// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

installSettingsViewCommonModuleMocks({
    reactNative: async () => vi.importActual('react-native-web'),
    storage: 'real',
    text: async () => vi.importActual('@/text'),
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock();
    },
});
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});

const { View } = await import('react-native');
const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
const { CapabilityAddDetailAction, CapabilityListingDetail } = await import('./CapabilityAddModal');

const PHONE = 390;
const viewportProperties = [
    { target: document.documentElement, key: 'clientWidth', value: PHONE }, { target: window.screen, key: 'width', value: PHONE },
];
const previous = viewportProperties.map(({ target, key }) => Object.getOwnPropertyDescriptor(target, key));
beforeEach(() => {
    installWebLayoutBridge();
    viewportProperties.forEach(({ target, key, value }) => Object.defineProperty(target, key, { configurable: true, value }));
    window.dispatchEvent(new Event('resize'));
});
afterEach(() => {
    viewportProperties.forEach(({ target, key }, index) => {
        const descriptor = previous[index];
        if (descriptor) Object.defineProperty(target, key, descriptor);
        else Reflect.deleteProperty(target, key);
    });
    window.dispatchEvent(new Event('resize'));
});

async function measureActions(primary: string, second: string) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<View style={{ height: 700, width: PHONE }}>
            <CapabilityListingDetail pushed item="uptime-kuma" config={{
                catalog: { itemKey: item => item }, testID: 'listing',
                renderDetail: () => <CapabilityAddDetailAction />,
                detailFooter: () => ({
                    primary: { label: primary, onPress: async () => null },
                    secondary: <RoundButton testID="second" size="normal" display="secondary" title={second} />,
                }),
            }} />
        </View>));
        const layout = await measureWebLayout(host, { viewport: { width: PHONE, height: 700 }, settle: replay => act(replay) });
        return { row: layout.rect('listing:detail-action-row'), primary: layout.rect('listing:primary'), second: layout.rect('second') };
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
}

it('keeps a listing\'s action and its second way in on one row of a phone while both fit', async () => {
    const { row, primary, second } = await measureActions('Install and deploy', 'Add to a preset…');
    expect(second.top).toBeCloseTo(primary.top, 0);
    expect(primary.width).toBeGreaterThan(second.width);
    expect(second.right).toBeCloseTo(row.right, 0);
});

it('gives each its own full line rather than cutting the action\'s words', async () => {
    const { row, primary, second } = await measureActions('Installieren und bereitstellen', 'Zu einer Vorlage hinzufügen…');
    expect(second.top).toBeGreaterThanOrEqual(primary.bottom);
    expect(primary.width).toBeCloseTo(row.width, 0);
    expect(second.width).toBeCloseTo(row.width, 0);
});
