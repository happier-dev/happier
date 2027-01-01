// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const native = await import('react-native');
    const mock = createReanimatedModuleMock();
    const Animated = { ...mock.default, View: native.View, ScrollView: native.ScrollView, Text: native.Text };
    return { ...mock, ...Animated, default: Animated };
});

installWebLayoutBridge();
const { HubAttentionList } = await import('./HubAttentionSection');

const TITLE = 'Gemini · work: Google ended this sign-in';
const ACTION = 'Use another account';

async function measureNeed(width: number, viewport: number) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View testID="frame" style={{ width }}>
                <HubAttentionList items={[{ key: 'account', mark: <View style={{ width: 20, height: 20 }} />, title: TITLE, actionLabel: ACTION, onAction: () => {} }]} />
            </View>,
        ));
        const layout = await measureWebLayout(host, { viewport: { width: viewport, height: 844 }, texts: [TITLE, ACTION], settle: (replay) => act(replay) });
        return { title: layout.textRects(TITLE)[0]!, action: layout.rect('settings-overview-attention.account.action'), frame: layout.rect('frame') };
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
}

it('reads as a sentence on a phone, with its button below it', async () => {
    const { title, action, frame } = await measureNeed(358, 390);
    expect(action.top).toBeGreaterThanOrEqual(title.bottom);
    expect(title.right - title.left).toBeGreaterThan(200);
    expect(action.right).toBeLessThanOrEqual(frame.right + 0.5);
}, 180_000);

it('keeps its button beside the sentence on a wide page', async () => {
    const { title, action } = await measureNeed(820, 1440);
    expect(action.top).toBeLessThan(title.bottom);
    expect(action.left).toBeGreaterThanOrEqual(title.right);
}, 180_000);
