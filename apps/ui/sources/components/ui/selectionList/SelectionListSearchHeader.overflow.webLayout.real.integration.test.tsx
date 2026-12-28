// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();
const { SelectionListSearchHeader } = await import('./SelectionListSearchHeader');

it.each(['ments/', ''])('keeps the native caret viewport visible in a narrow path field (suffix: %j)', async suffix => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const value = '/home/long-workspace/current/source/application/next-generation/extraordinary-docu';
    const inputId = 'path-header:input';
    const render = (path: string) => act(async () => root.render(
        <View style={{ width: 220 }}>
            <SelectionListSearchHeader testID="path-header" value={path}
                onChangeText={() => {}} placeholder="Folder" inputValueEllipsizeMode="head"
                canPop={false} leadingSearchIcon={false} ghostSuffix={suffix} />
        </View>,
    ));
    try {
        await render(value);
        await act(async () => { host.querySelector<HTMLInputElement>('input')!.focus(); });
        const measure = (keyAfterFocus: string) => measureWebLayout(host, {
            viewport: { width: 360, height: 300 },
            texts: [value, suffix].filter(Boolean),
            focusedTestId: inputId,
            keyAfterFocus,
            settle: replay => act(replay),
        });
        const atStart = await measure('Home');
        const atEnd = await measure('End');
        expect(atEnd.rect(inputId).scrollWidth).toBeGreaterThan(atEnd.rect(inputId).clientWidth!);
        expect(atEnd.rect(inputId).scrollLeft).toBeGreaterThan(atStart.rect(inputId).scrollLeft!);
        expect(atStart.textRects(value)).toEqual([]);
        expect(atEnd.textRects(value)).toEqual([]);

        if (suffix) {
            const ghostId = `${inputId}:mirror:ghost`;
            expect(atEnd.rect(ghostId).left).toBeGreaterThanOrEqual(atEnd.rect(inputId).right);
            await render('/docu');
            const short = await measure('End');
            expect(short.rect(ghostId).left).toBeGreaterThan(short.rect(inputId).left);
            expect(short.rect(ghostId).right).toBeLessThan(short.rect(inputId).right);
        } else {
            await act(async () => { host.querySelector<HTMLInputElement>('input')!.blur(); });
            const idle = await measureWebLayout(host, {
                viewport: { width: 360, height: 300 },
                texts: [value],
                settle: replay => act(replay),
            });
            expect(idle.textRects(value)).toHaveLength(1);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
    }
});
