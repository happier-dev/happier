// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { HappierListDetailLayout } from '@happier-dev/plugin-ui/presentation';
import { afterEach, expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));

afterEach(() => vi.restoreAllMocks());

it.each([
    { width: 1040, listWidth: 288 },
    { width: 390, listWidth: 0 },
])('starts with the settled detail geometry in a $width px host', async ({ width, listWidth }) => {
    installWebLayoutBridge();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const viewport = { width, height: 720 };
    const readWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!.get!;
    // Browser geometry is available during mounting, while the observer's first notification is held.
    const mountMeasurement = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.dataset.testid === 'settings-teams-layout' ? width : readWidth.call(this);
    });
    try {
        await act(async () => root.render(
            <div style={{ display: 'flex', width, height: 600 }}>
                <HappierListDetailLayout
                    testID="settings-teams-layout"
                    list={<span>Teams</span>}
                    detail={<h1>Team overview</h1>}
                    detailTestID="settings-teams-detail-pane"
                    minListWidth={220}
                    minDetailWidth={480}
                    preferredListRatio={0.5}
                    listWidthPx={288}
                />
            </div>,
        ));
        mountMeasurement.mockRestore();
        const initial = await measureWebLayout(host, { viewport });
        const settled = await measureWebLayout(host, { viewport, settle: (replay) => act(replay) });
        const detail = (layout: typeof initial) => {
            const pane = layout.rect('settings-teams-detail-pane');
            return { offset: pane.left - layout.rect('settings-teams-layout').left, width: pane.width };
        };
        expect(detail(settled)).toEqual({ offset: listWidth, width: width - listWidth });
        expect(detail(initial)).toEqual(detail(settled));
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('keeps the detail at its readable width when the host narrows before the panes are measured again', async () => {
    installWebLayoutBridge();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const viewport = { width: 1104, height: 720 };
    try {
        await act(async () => root.render(
            <div data-testid="host" style={{ display: 'flex', width: 1104, height: 600 }}>
                <HappierListDetailLayout
                    testID="layout"
                    list={<span>Tables</span>}
                    detail={<h1>Rows</h1>}
                    detailTestID="detail"
                    minListWidth={232}
                    minDetailWidth={360}
                    preferredListRatio={0.24}
                />
            </div>,
        ));
        await measureWebLayout(host, { viewport, settle: (replay) => act(replay) });
        // Another pane takes the room: the browser lays this frame out before the observer has answered.
        host.querySelector<HTMLElement>('[data-testid=host]')!.style.width = '420px';
        const narrowed = await measureWebLayout(host, { viewport });
        expect(narrowed.rect('detail').width).toBe(360);
        const settled = await measureWebLayout(host, { viewport, settle: (replay) => act(replay) });
        expect(settled.rect('detail').width).toBe(420);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('keeps the detail inside a host narrower than its readable width before the panes are measured again', async () => {
    installWebLayoutBridge();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const viewport = { width: 1112, height: 720 };
    try {
        // A collection that is its own page (Machines) has no list beside its detail.
        await act(async () => root.render(
            <div data-testid="host" style={{ display: 'flex', width: 1112, height: 600 }}>
                <HappierListDetailLayout
                    testID="layout"
                    list={null}
                    detail={<h1>Machine</h1>}
                    detailTestID="detail"
                    minListWidth={0}
                    minDetailWidth={480}
                    preferredListRatio={0.5}
                    listWidthPx={0}
                />
            </div>,
        ));
        await measureWebLayout(host, { viewport, settle: (replay) => act(replay) });
        host.querySelector<HTMLElement>('[data-testid=host]')!.style.width = '390px';
        const narrowed = await measureWebLayout(host, { viewport });
        expect(narrowed.rect('detail').width).toBe(390);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
