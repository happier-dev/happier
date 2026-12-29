// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { chromium } from 'playwright';
import { expect, it, vi } from 'vitest';
import { BROWSER_HOVERED_LINK_BINDING, buildBrowserHoveredLinkScript } from '@happier-dev/peer-mediation/browser/collector/build';

import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { installWebLayoutBridge, measureWebLayout, resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { BrowserStreamedTarget, type BrowserStreamedSurfaceRuntime } from './BrowserStreamedTarget';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/components/stream/renderers/MjpegImageRenderer', async () => import('@/components/stream/renderers/MjpegImageRenderer.web'));
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

installWebLayoutBridge();

const frame: NonNullable<BrowserStreamedSurfaceRuntime['playerState']> = {
    phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
    lastFrameUrl: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
    lastFrameAtMs: 1, decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0,
};

it('lays the isolated Chromium hover destination over the managed picture through link, leave and navigation changes', async () => {
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(pointer: fine)' || query === '(hover: hover)' || query === '(prefers-reduced-motion: reduce)',
        media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
        dispatchEvent: () => true,
    }));
    try {
        const origin = 'http://hover.test';
        const longPath = '/b/' + 'long-path-segment'.repeat(30);
        const worldName = 'HappierBrowserHover';
        async function openGuest(enableRuntime: boolean) {
            const page = await browser.newPage();
            await page.route(origin + '/**', route => route.fulfill({ contentType: 'text/html', body:
                route.request().url().endsWith('/child') ? '<a href="/inside">Inside</a>'
                    : `<a href="/a">A</a> <a href="${longPath}">B</a><p>Outside</p><iframe src="/child"></iframe>`,
            }));
            await page.goto(origin + '/');
            const cdp = await page.context().newCDPSession(page);
            const observed: Array<string | null> = [];
            cdp.on('Runtime.bindingCalled', event => {
                if (event.name === BROWSER_HOVERED_LINK_BINDING) observed.push(JSON.parse(event.payload));
            });
            await cdp.send('Page.enable');
            await cdp.send('Page.getFrameTree');
            if (enableRuntime) await cdp.send('Runtime.enable');
            await cdp.send('Runtime.addBinding', { name: BROWSER_HOVERED_LINK_BINDING, executionContextName: worldName });
            await cdp.send('Page.addScriptToEvaluateOnNewDocument', { worldName, runImmediately: true,
                source: buildBrowserHoveredLinkScript(`value => globalThis[${JSON.stringify(BROWSER_HOVERED_LINK_BINDING)}]?.(JSON.stringify(value))`) });
            return { page, cdp, observed };
        }

        const disabled = await openGuest(false);
        await disabled.page.getByRole('link', { name: 'A', exact: true }).hover();
        const { frameTree } = await disabled.cdp.send('Page.getFrameTree');
        const { executionContextId } = await disabled.cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName });
        const source = `[typeof globalThis[${JSON.stringify(BROWSER_HOVERED_LINK_BINDING)}], typeof globalThis.__happierStopHoveredLink]`;
        const { result } = await disabled.cdp.send('Runtime.evaluate', { contextId: executionContextId, expression: source, returnByValue: true });
        expect(result.value).toEqual(['undefined', 'function']);
        expect(disabled.observed).toEqual([]);
        await disabled.page.close();

        const { page, cdp, observed } = await openGuest(true);
        const enabledTree = await cdp.send('Page.getFrameTree');
        const enabledWorld = await cdp.send('Page.createIsolatedWorld', { frameId: enabledTree.frameTree.frame.id, worldName });
        const enabledStatus = await cdp.send('Runtime.evaluate', { contextId: enabledWorld.executionContextId, expression: source, returnByValue: true });
        expect(enabledStatus.result.value).toEqual(['function', 'function']);
        expect(await page.evaluate(name => typeof Reflect.get(globalThis, name), BROWSER_HOVERED_LINK_BINDING)).toBe('undefined');
        const a = page.getByRole('link', { name: 'A', exact: true });
        const outside = page.getByText('Outside');
        const b = page.getByRole('link', { name: 'B', exact: true });
        const observe = async (value: string | null) => {
            await expect.poll(() => observed.at(-1)).toBe(value);
            return observed.at(-1)!;
        };
        await a.hover();
        const firstLink = await observe(origin + '/a');
        await b.hover();
        const secondLink = await observe(origin + longPath);
        await outside.hover();
        const leftLink = await observe(null);

        await a.hover();
        const beforeNavigation = await observe(origin + '/a');
        expect(observed).toEqual([origin + '/a', origin + longPath, null, origin + '/a']);
        const navigations: string[] = [];
        cdp.on('Page.frameNavigated', ({ frame }) => {
            if (!frame.parentId) navigations.push(frame.url);
        });
        await page.goto(origin + '/next');
        // A renderer swap can destroy the old context before pagehide reports. The
        // streamed runtime clears its input on the new top-level navigation generation
        // (also exercised in useBrowserStreamedSurfaceRuntime.composed.test.tsx).
        expect(navigations).toEqual([origin + '/next']);
        const afterNavigation = null;
        await page.frameLocator('iframe').getByRole('link', { name: 'Inside' }).hover();
        const frameLink = await observe(origin + '/inside');
        expect(observed.slice(4).filter(value => value !== null)).toEqual([origin + '/inside']);
        console.info(`Chromium ${browser.version()}: Runtime disabled yielded 0 events and no isolated binding. Runtime enabled yielded ${JSON.stringify(observed.map(value => value === origin + longPath ? origin + '/b/…' : value))}, with top-level navigation to ${navigations[0]}.`);

        async function render(hoveredLink: string | null, size: 'details' | 'phone' = 'details') {
            await act(async () => root.render(
                <View style={{ width: 480, height: 320 }}>
                    <SurfaceStateSizeProvider size={size}>
                        <BrowserStreamedTarget testID="managed" agentName="Agent" runtime={{
                            machineName: 'Machine',
                            playerState: frame,
                            input: { sourceId: 'source', streamId: 'stream', send() {}, hoveredLink,
                                viewport: { width: 480, height: 320, deviceScaleFactor: 1 },
                                viewerInput: { controlling: true, controlEpoch: 1 } },
                        }} />
                    </SurfaceStateSizeProvider>
                </View>,
            ));
            return measureWebLayout(host, { browser, viewport: { width: 480, height: 320 }, settle: replay => act(replay) });
        }

        const labelId = 'managed-hovered-link';
        const initial = await render(null);
        const initialPicture = initial.rect('managed-player');
        expect(initial.rects.has(labelId)).toBe(false);
        await act(async () => {
            host.querySelector('[data-testid="managed-live"]')!.dispatchEvent(
                Object.assign(new MouseEvent('pointerover', { bubbles: true }), { pointerType: 'mouse' }),
            );
        });
        for (const value of [firstLink, secondLink, leftLink, beforeNavigation, afterNavigation, frameLink]) {
            const layout = await render(value);
            const picture = layout.rect('managed-player');
            expect([picture.left, picture.top, picture.width, picture.height])
                .toEqual([initialPicture.left, initialPicture.top, initialPicture.width, initialPicture.height]);
            if (value === null) {
                expect(layout.rects.has(labelId)).toBe(false);
            } else {
                expect(host.querySelector(`[data-testid="${labelId}"]`)?.textContent).toBe(value);
                const label = layout.rect(labelId);
                expect(label.left).toBeCloseTo(initialPicture.left);
                expect(label.bottom).toBeCloseTo(initialPicture.bottom);
                expect(label.right).toBeLessThanOrEqual(initialPicture.right);
                expect(label.receivesPointer).toBe(false);
            }
        }
        expect((await render(frameLink, 'phone')).rects.has(labelId)).toBe(false);
    } finally {
        vi.unstubAllGlobals();
        await act(async () => root.unmount());
        host.remove();
        await browser.close();
    }
}, 60_000);
