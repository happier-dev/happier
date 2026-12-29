// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { CustomModal } from '@/modal/components/CustomModal';
import { NavigationPlacementCustomizerView, type NavigationPlacementItem } from './NavigationPlacementCustomizer';

// The browser window is the platform boundary; the sheet, list, rows and their sizing stay real.
const viewport = vi.hoisted(() => ({ width: 390, height: 844 }));
vi.mock('react-native', async () => ({
    ...(await vi.importActual<Record<string, unknown>>('react-native-web')),
    useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();

const items: readonly NavigationPlacementItem[] = Array.from({ length: 40 }, (_, index) => ({
    id: `action-${index}`,
    title: `Composer action ${index}`,
    defaultPlacement: 'pinned',
}));

function PlacementBody() {
    return <NavigationPlacementCustomizerView surfaceId="composer" items={items}
        preferences={{ orderedIds: [], placements: {} }} onChange={() => {}}
        showHeader={false} scrollsInBody testID="placements"
        renderPreview={() => <Text>Composer preview</Text>} />;
}

it('gives a phone sheet placement list a measured height and reaches its last control through the sheet scroller', async () => {
    viewport.width = 390;
    viewport.height = 844;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<CustomModal visible onClose={() => {}}
            config={{ id: 'customize', type: 'custom', component: PlacementBody, chrome: {
                kind: 'card', title: 'Customize composer', scrollHost: 'body', bodyScroll: 'auto',
                phonePresentation: 'sheet', dimensions: { size: 'lg' },
                footer: <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <RoundButton title="Reset" display="secondary" size="small" onPress={() => {}} />
                    <RoundButton title="Done" size="small" onPress={() => {}} />
                </View>,
            } }} />));
        const options = { viewport: { width: 390, height: 844 }, settle: (replay: () => Promise<void>) => act(replay) };
        const layout = await measureWebLayout(document.body, options);
        expect(layout.rect('placements').height).toBeGreaterThan(0);
        const body = layout.rect('modal-card-body-scroll');
        expect(body.height).toBeGreaterThan(0);
        expect(body.top).toBeGreaterThanOrEqual(0);
        expect(body.bottom).toBeLessThanOrEqual(options.viewport.height);
        expect(layout.rect('placements').height).toBeGreaterThan(body.height);

        // Placement choices exist without a live Account; reordering grips deliberately require its scope.
        const lastControl = 'placements.placement:action-39:hidden';
        const reached = await measureWebLayout(document.body, { ...options, focusedTestId: lastControl });
        const last = reached.rect(lastControl);
        const viewport = reached.rect('modal-card-body-scroll');
        expect(last.top).toBeGreaterThanOrEqual(viewport.top);
        expect(last.bottom).toBeLessThanOrEqual(viewport.bottom);
        expect(last.receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('leaves the composer preview in view for the first group and reveals a later group', async () => {
    viewport.width = 390;
    viewport.height = 844;
    const groups = items.map((item, index) => ({ ...item, group: index < 20 ? 'Session' : 'New session' }));
    const revealedGroups: string[] = [];
    const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
        configurable: true,
        value(this: HTMLElement) {
            const group = this.querySelector('[data-testid^="placements.group:"]')?.getAttribute('data-testid');
            if (group) revealedGroups.push(group);
        },
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        for (const activeGroup of ['Session', 'New session']) {
            await act(async () => root.render(<NavigationPlacementCustomizerView key={activeGroup}
                surfaceId="composer" items={groups} activeGroup={activeGroup} scrollsInBody showHeader={false}
                preferences={{ orderedIds: [], placements: {} }} onChange={() => {}} testID="placements"
                renderPreview={() => <Text>Composer preview</Text>} />));
            await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
            expect(host.querySelector('[data-testid="placements.preview"]')?.textContent).toBe('Composer preview');
            expect(revealedGroups.splice(0)).toEqual(activeGroup === 'Session' ? [] : ['placements.group:New session']);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
        if (previous) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', previous);
        else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
});

it('fits a desktop single-row customizer to its content within the modal bound', async () => {
    viewport.width = 1440;
    viewport.height = 900;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    function Body() {
        return <NavigationPlacementCustomizerView surfaceId="composer" items={items.slice(0, 1)}
            preferences={{ orderedIds: [], placements: {} }} onChange={() => {}}
            showHeader={false} testID="desktop-placements" />;
    }
    try {
        await act(async () => root.render(<CustomModal visible onClose={() => {}}
            config={{ id: 'desktop-customize', type: 'custom', component: Body, chrome: {
                kind: 'card', title: 'Customize composer', scrollHost: 'bounded', bodyScroll: 'none',
                dimensions: { size: 'lg' }, testID: 'desktop-card',
                footer: <RoundButton title="Done" size="small" onPress={() => {}} />,
            } }} />));
        const layout = await measureWebLayout(document.body, {
            viewport, settle: replay => act(replay),
        });
        // The reported regression consumed almost the entire 900px viewport for one row.
        expect(layout.rect('desktop-card').height).toBeLessThan(viewport.height / 2);
        expect(layout.rect('desktop-placements.placement:action-0:pinned').receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
