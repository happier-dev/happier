// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Dimensions, View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { HappierPageHeader, HappierPageSectionHeader, type HappierPageHeaderMetaFact } from '@happier-dev/plugin-ui/presentation';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

installWebLayoutBridge();

it.each([
    { width: 390, pane: 390, stacked: true },
    { width: 1440, pane: 1440, stacked: false },
    { width: 1440, pane: 390, stacked: true },
])('lands header actions in their final place in a $pane px pane ($width px window)', async ({ width, pane, stacked }) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ ...Dimensions.get('window'), width });
    const viewport = { width, height: 844 };
    try {
        await act(async () => root.render(
            <View style={{ width: pane }}>
                <HappierPageHeader
                    testID="machine"
                    initialFrameWidthPx={pane}
                    columnMaxWidthPx={704}
                    markSpan="title"
                    actionsLayout="hang"
                    leading={<View style={{ width: 40, height: 40 }} />}
                    title={<View testID="machine-name" style={{ width: 180, height: 28 }} />}
                    description="Calm. 2 sessions working."
                    meta={[{ key: 'platform', text: 'Linux x64' }]}
                    actions={<View testID="start-session" style={{ width: 220, height: 32 }} />}
                />
                <HappierPageSectionHeader testID="setup" title="What’s set up" insetPx={18} />
            </View>,
        ));
        const first = await measureWebLayout(host, { viewport });
        const settled = await measureWebLayout(host, { viewport, settle: replay => act(replay) });
        for (const id of ['machine-name', 'machine-meta', 'start-session', 'setup']) {
            const position = ({ top, left }: { top: number; left: number }) => ({ top, left });
            expect(position(settled.rect(id)), id).toEqual(position(first.rect(id)));
        }
        if (stacked) {
            // Stacked, the controls follow the name's line directly: what arrives late under the name never sits above them.
            expect(first.rect('start-session').bottom).toBeLessThanOrEqual(first.rect('machine-meta').top);
            expect(first.rect('start-session').top).toBeGreaterThanOrEqual(first.rect('machine-name').bottom);
            expect(first.rect('start-session').left).toBe(first.rect('machine-meta').left);
        } else {
            expect(first.rect('start-session').top).toBeLessThan(first.rect('machine-name').bottom);
            expect(first.rect('start-session').left).toBeGreaterThanOrEqual(first.rect('machine-name').right);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
        dimensions.mockRestore();
    }
});

it.each([390, 1440])('holds the actions where they first drew when the sentence and facts arrive later at %s px', async width => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const viewport = { width, height: 844 };
    // First paint: the purpose line and the facts known with the name. Later: the Machine's health sentence (two lines on a
    // phone) and its presence, roles and uptime, as the delta-25 cold loads saw them arrive.
    const render = (late: boolean) => act(async () => root.render(
        <View style={{ width }}>
            <HappierPageHeader
                testID="machine"
                initialFrameWidthPx={width}
                columnMaxWidthPx={704}
                markSpan="title"
                actionsLayout="hang"
                leading={<View style={{ width: 40, height: 40 }} />}
                title="NODE3-5-36-33"
                description={late ? 'System disk nearly full. Since 33 min ago. No sessions working.' : 'Start sessions here.'}
                meta={late ? [
                    { key: 'presence', text: 'Online' },
                    { key: 'role-deploys', text: 'Controls deploys' },
                    { key: 'role-builds', text: 'Builds' },
                    { key: 'platform', text: 'Linux x64' },
                    { key: 'host-size', text: '64 cores · 192 GB memory' },
                    { key: 'uptime', text: 'Up 7 d' },
                    { key: 'encryption', text: 'End-to-end encrypted' },
                    { key: 'cli', text: 'CLI 0.3.0' },
                ] : [
                    { key: 'platform', text: 'Linux x64' },
                    { key: 'host-size', text: '16 cores · 64 GB memory', pending: true },
                    { key: 'encryption', text: 'End-to-end encrypted' },
                ]}
                reserveNarrowMetaLines={2}
                actions={<View testID="start-session" style={{ width: 220, height: 32 }} />}
            />
        </View>,
    ));
    try {
        await render(false);
        const first = await measureWebLayout(host, { viewport });
        await render(true);
        const settled = await measureWebLayout(host, { viewport, settle: replay => act(replay) });
        const position = ({ top, left }: { top: number; left: number }) => ({ top, left });
        expect(position(settled.rect('start-session'))).toEqual(position(first.rect('start-session')));
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it.each([390, 1440])('keeps the start of the facts and Setup in place when facts open at %s px', async width => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const viewport = { width, height: 844 };
    const facts = (open: boolean): HappierPageHeaderMetaFact[] => [
        { key: 'presence', text: 'Online', testID: 'presence' },
        { key: 'platform', text: 'Linux x64' },
        { key: 'host-size', text: open ? '64 cores · 192 GB memory' : '8 cores', pending: !open },
        { key: 'encryption', text: 'End-to-end encrypted', testID: 'encryption' },
    ];
    const render = (open: boolean) => act(async () => root.render(
        <View style={{ width }}>
            <HappierPageHeader
                testID="machine"
                title="Build machine"
                markSpan="title"
                initialFrameWidthPx={width}
                columnMaxWidthPx={704}
                leading={<View style={{ width: 40, height: 40 }} />}
                meta={facts(open)}
                reserveNarrowMetaLines={2}
            />
            <HappierPageSectionHeader testID="setup" title="What’s set up" insetPx={18} />
        </View>,
    ));
    try {
        await render(false);
        const pending = await measureWebLayout(host, { viewport, settle: replay => act(replay) });
        await render(true);
        const opened = await measureWebLayout(host, { viewport, settle: replay => act(replay) });
        expect(opened.rect('machine-meta').top).toBe(pending.rect('machine-meta').top);
        expect(opened.rect('presence').top).toBe(pending.rect('presence').top);
        expect(opened.rect('setup').top).toBe(pending.rect('setup').top);
        if (width === 390) {
            expect(opened.rect('encryption').top).toBeGreaterThan(opened.rect('presence').top);
        } else {
            expect(opened.rect('encryption').top).toBe(opened.rect('presence').top);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it.each([
    { name: 'a plain title', markSpan: undefined, leading: false },
    { name: 'a mark beside the whole identity', markSpan: undefined, leading: true },
    { name: 'a mark beside the title only', markSpan: 'title' as const, leading: true },
])('stands wrapped actions right under the facts and above the page, whatever box was reported last ($name)', async ({ markSpan, leading }) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const viewport = { width: 1112, height: 844 };
    try {
        await act(async () => root.render(
            <View style={{ width: 1112 }}>
                <HappierPageHeader
                    testID="view"
                    columnMaxWidthPx={864}
                    markSpan={markSpan}
                    actionsLayout={markSpan === 'title' ? 'hang' : undefined}
                    leading={leading ? <View testID="mark" style={{ width: 64, height: 64 }} /> : undefined}
                    title={<View testID="name" style={{ width: 320, height: 28 }} />}
                    meta={[{ key: 'source', text: 'Draft query' }]}
                    actions={<View testID="controls" style={{ width: 747, height: 32 }} />}
                />
                <View testID="first-line" style={{ height: 18 }} />
            </View>,
        ));
        await measureWebLayout(host, { viewport, settle: replay => act(replay) });
        // The identity was read while its controls still wrapped inside it, and took that size back before the browser
        // looked again: no further report comes, because the box is the one the browser reported before.
        const identity = [...host.querySelectorAll('*')].filter(node => node.contains(host.querySelector('[data-testid="name"]')) && node.contains(host.querySelector('[data-testid="controls"]')))
            .map(node => ({ node, report: Reflect.get(node, '__reactLayoutHandler') as ((event: unknown) => void) | undefined }))
            .filter(({ node, report }) => report !== undefined && (node as HTMLElement).dataset.testid !== 'view');
        expect(identity).not.toHaveLength(0);
        await act(async () => identity.forEach(({ node, report }) => report!({ nativeEvent: { layout: {
            x: 0, y: 0, width: (node as HTMLElement).offsetWidth, height: (node as HTMLElement).offsetHeight + 44,
        } } })));
        const shown = await measureWebLayout(host, { viewport });
        const identityBottom = Math.max(shown.rect('view-meta').bottom, leading && markSpan === undefined ? shown.rect('mark').bottom : 0);
        expect(shown.rect('controls').top).toBe(identityBottom + 12);
        expect(shown.rect('controls').left).toBe(shown.rect(leading ? 'mark' : 'name').left);
        expect(shown.rect('first-line').top).toBeGreaterThanOrEqual(shown.rect('controls').bottom);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
