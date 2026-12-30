// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { darkTheme, lightTheme } from '@/theme';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const device = vi.hoisted(() => ({ dark: false }));
vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const themes = await import('@/theme');
    const light = await createUnistylesMock({ theme: themes.lightTheme });
    const dark = await createUnistylesMock({ theme: themes.darkTheme, rt: { themeName: 'dark', colorScheme: 'dark' } });
    return { ...light, useUnistyles: () => (device.dark ? dark : light).useUnistyles() };
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});

const { Surface, Text } = await import('@happier-dev/plugin-ui');
const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
const { PresentationNoticeHost } = await import('./PresentationNoticeHost');
const { publishPresentationNotice, retirePresentationNotice } = await import('./presentationNotices');

/** Every shadow a card casts on the page, with the corner of the box that casts it. Inset lines are its rim. */
function castBy(card: Element) {
    return [card, ...card.querySelectorAll('*')].flatMap((node) => {
        const { boxShadow, borderTopLeftRadius } = getComputedStyle(node);
        return boxShadow && !boxShadow.endsWith('none') && !boxShadow.includes('inset') ? [{ shadow: boxShadow, corner: borderTopLeftRadius }] : [];
    });
}

/** The corners drawn inside a card: its glass and rim follow the card, so nothing square or rounder shows at its edge. */
const cornersOf = (card: Element) => new Set([card, ...card.querySelectorAll('*')]
    .map((node) => getComputedStyle(node).borderTopLeftRadius).filter((corner) => /^\d{2}px$/.test(corner)));

it.each([['light', lightTheme], ['dark', darkTheme]] as const)('draws the App\'s notice and a plugin\'s as one card, the Agents at Work lab\'s (%s)', async (appearance, theme) => {
    device.dark = appearance === 'dark';
    // `.bpgv` of the lab, at the card step of the radius scale.
    const lab = [{ shadow: 'rgba(20, 12, 4, 0.18) 0px 14px 36px', corner: '14px' }];
    expect(theme.borderRadius.xl).toBe(14);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => {
            publishPresentationNotice({ key: 'app', message: 'Try is deleted', severity: 'info', sticky: true });
            root.render(<>
                <PresentationNoticeHost />
                <CorePluginUiPresentationScope>
                    <Surface testID="plugin-notice" announce="status" materialRole="floating" floatingRole="panel" padding="small"><Text value="Try is deleted" /></Surface>
                </CorePluginUiPresentationScope>
            </>);
        });
        const app = document.querySelector('[data-testid="current-session-presentation-notice"]')!;
        const plugin = document.querySelector('[data-testid="plugin-notice"]')!.closest('[role="status"]')!;
        expect(castBy(app)).toEqual(lab);
        expect(castBy(plugin)).toEqual(lab);
        expect(cornersOf(app)).toEqual(new Set(['14px']));
        expect(cornersOf(plugin)).toEqual(new Set(['14px']));
    } finally {
        await act(async () => { root.unmount(); retirePresentationNotice(); });
        container.remove();
    }
}, 180_000);
