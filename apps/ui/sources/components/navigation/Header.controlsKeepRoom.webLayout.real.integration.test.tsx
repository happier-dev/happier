// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Text, View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();

const { SideChatLauncherReserveContext } = await import('@/components/sessions/sideChat/sideChatLauncherReserve');
const { DefaultBackButton, Header, NavigationHeaderTitle } = await import('./Header');

const PHONE = 390;
const LAUNCHER = 30;
const LONG = 'Summer sale: the new landing page for July and August';

async function measureBar(title: string, controls: React.ReactNode, options: Readonly<{ back?: string; line?: string }> = {}) {
    const { back, line } = options;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<SideChatLauncherReserveContext.Provider value={LAUNCHER}>
            <Header safeAreaEnabled={false} subtitle={line} title={<View testID="title" style={{ minWidth: 0, flexShrink: 1 }}><NavigationHeaderTitle title={title} /></View>}
                headerLeft={() => back ? <DefaultBackButton testID="back" label={back} onPress={() => {}} /> : <View testID="back" style={{ width: 24, height: 24 }} />} headerRight={() => controls} />
        </SideChatLauncherReserveContext.Provider>));
        const layout = await measureWebLayout(host, { viewport: { width: PHONE, height: 400 }, settle: replay => act(replay) });
        return { title: layout.rect('title'), back: layout.rect('back'), controls: layout.rect('controls') };
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
}

/** A control as wide as its words: a version, a filled button, "⋯". */
const fixed = (width: number) => <View testID="controls" style={{ width, height: 36, flexShrink: 0 }} />;

it.each([
    { name: 'a short title and a version', title: 'Orders', width: 50 },
    { name: 'a long title and a version', title: LONG, width: 50 },
    { name: 'a long title and a version of two digits', title: LONG, width: 57 },
    { name: 'a long title and "⋯"', title: LONG, width: 36 },
])('keeps the bar\'s control clear of the Side Chat launcher: $name', async ({ title, width }) => {
    const bar = await measureBar(title, fixed(width));
    expect(bar.controls.right).toBeLessThanOrEqual(PHONE - LAUNCHER);
    expect(bar.title.right).toBeLessThanOrEqual(bar.controls.left);
    expect(bar.back.width).toBeGreaterThanOrEqual(24);
});

it('shortens a computer\'s name, and Back\'s, rather than cutting the title to its first letters', async () => {
    const bar = await measureBar(LONG, <View testID="controls" style={{ minWidth: 0, maxWidth: '100%' }}>
        <Text numberOfLines={1}>build-server in the back room of the shop</Text></View>, { back: 'PRs & Issues' });
    expect(bar.controls.right).toBeLessThanOrEqual(PHONE - LAUNCHER);
    expect(bar.title.width).toBeGreaterThanOrEqual(80);
    expect(bar.controls.width).toBeGreaterThanOrEqual(80);
});

it('keeps the name of a walk through findings beside its place and its controls', async () => {
    const bar = await measureBar('Parcels to Norway', fixed(150), { line: '1 of 3' });
    expect(bar.controls.right).toBeLessThanOrEqual(PHONE - LAUNCHER);
    expect(bar.title.width).toBeGreaterThanOrEqual(110);
});

it('keeps Back and a readable title when the controls alone want more than there is', async () => {
    const bar = await measureBar(LONG, fixed(330));
    expect(bar.back.width).toBeGreaterThanOrEqual(24);
    expect(bar.title.width).toBeGreaterThanOrEqual(80);
});
