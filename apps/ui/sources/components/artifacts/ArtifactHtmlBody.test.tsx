import * as React from 'react';
import { Platform, StyleSheet } from 'react-native';
import { prepareArtifactVisualSnapshotV1 } from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import type { ArtifactHtmlPreview } from '@/sync/domains/artifacts/artifactTypes';
import { HappyError } from '@/utils/errors/errors';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, flushHookEffects, renderScreen } from '@/dev/testkit';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

import { installHostedHtmlSandbox } from '@/dev/testkit/harness/hostedHtmlSandbox';
import { lightTheme } from '@/theme';
import { ArtifactBodyActionsProvider } from './artifactBodyActions';
import { ArtifactHtmlBody } from './ArtifactHtmlBody';

const platform = Platform.OS;
afterEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

function setPlatform(value: 'web' | 'android') {
    Object.defineProperty(Platform, 'OS', { configurable: true, value });
}

const preview = { bundle: artifactHtmlBundleFromBodyV1('<h1>Report</h1>') };
const props = { artifactId: 'artifact-1', headerVersion: 1, bodyVersion: 1, body: '<h1>Report</h1>', name: 'Report' };

let sandbox: ReturnType<typeof installHostedHtmlSandbox>;
beforeEach(() => { sandbox = installHostedHtmlSandbox(); });
const renderBody = (element: React.ReactElement) => renderScreen(element, sandbox.renderOptions);
const openGuest = (screen: Awaited<ReturnType<typeof renderScreen>>) => sandbox.open(screen.root, 'artifact:htmlPreview');

describe('ArtifactHtmlBody', () => {
    it('uses the saved Artifact network policy rather than a viewer preference or implicit open default', async () => {
        setPlatform('web');
        const policies = [
            { requestedCapabilities: { network: 'open' as const }, connect: 'data: https:' },
            { requestedCapabilities: { network: 'none' as const }, connect: 'data:' },
            { requestedCapabilities: { networkOrigins: ['https://api.example.test'] }, connect: 'data: https://api.example.test' },
        ];
        for (const { requestedCapabilities, connect } of policies) {
            const screen = await renderBody(<ArtifactHtmlBody {...props} readPreview={async () => ({ ...preview,
                bundle: { ...preview.bundle, requestedCapabilities },
            })} />);
            const { received } = await openGuest(screen);
            expect(received.html).toContain(`connect-src ${connect};`);
            expect(received.html).not.toContain("connect-src 'self'");
            await screen.unmount();
        }
    });
    it('gives a page without its own background paper to stand on, for the frame itself paints none', async () => {
        setPlatform('web');
        const screen = await renderBody(<ArtifactHtmlBody {...props} readPreview={async () => preview} />);
        await openGuest(screen);
        const paintOf = (testID: string) => StyleSheet.flatten(screen.findHostByTestId(testID)?.props.style).backgroundColor;
        expect(paintOf('artifact:htmlBody')).toBe(lightTheme.colors.surface.base);
        expect(paintOf('artifact:htmlPreview-container')).toBeUndefined();
    });
    it('loads private opened bytes in the shared opaque bundle frame without a data URL or host bridge', async () => {
        setPlatform('web');
        const screen = await renderBody(<ArtifactHtmlBody {...props} readPreview={async () => preview} />);
        const { frame, received } = await openGuest(screen);
        expect(frame.props).toMatchObject({ sandbox: 'allow-scripts',
            referrerPolicy: 'no-referrer', title: 'Report' });
        // The frame's address is the empty sandbox page; the private bytes reach it only as a message.
        expect(new URL(frame.props.src).pathname).toBe('/mcp-app-sandbox.html');
        expect(frame.props.src).not.toContain('Report');
        expect(received).toMatchObject({ mode: 'hosted-html', sandbox: 'allow-scripts', html: expect.stringContaining('<h1>Report</h1>') });
        await act(async () => { frame.props.onError(); });
        expect(screen.findByTestId('artifact:htmlPreviewFailed')).not.toBeNull();
        expect(screen.tree.root.findAllByType('iframe')).toHaveLength(0);
        await screen.pressByTestIdAsync('artifact:htmlPreviewRetry');
        expect((await openGuest(screen)).received.html).toContain('<h1>Report</h1>');
    });

    it('shows the page when a picture it names is not among its files', async () => {
        setPlatform('web');
        const bundle = artifactHtmlBundleFromBodyV1('<h1>Report</h1><img src="img/chart.png" alt="Sales by month">');
        const screen = await renderBody(<ArtifactHtmlBody {...props} readPreview={async () => ({ bundle })} />);
        const { received } = await openGuest(screen);
        expect(screen.findByTestId('artifact:htmlPreviewFailed')).toBeNull();
        expect(received.html).toContain('<h1>Report</h1>');
        expect(received.html).toContain('alt="Sales by month"');
    });

    it('shows a page snapshot as words and links where the page cannot be drawn', async () => {
        setPlatform('web');
        const bundle = prepareArtifactVisualSnapshotV1('<h1>Stock</h1><p>2 bags left</p><a href="https://shop.example.test/clay">Clay shop</a>');
        const screen = await renderBody(<ArtifactHtmlBody {...props} readPreview={async () => ({ bundle })} />);
        const { frame } = await openGuest(screen);
        await act(async () => { frame.props.onError(); });
        expect(screen.findByTestId('artifact:htmlPreviewFailed')).toBeNull();
        expect(screen.getTextContent()).toContain('2 bags left');
        expect(screen.getTextContent()).toContain('https://shop.example.test/clay');
    });

    it('tells its page what the snapshot said about itself that day', async () => {
        setPlatform('web');
        const said: (string | undefined)[] = [];
        const body = (html: string) => <ArtifactBodyActionsProvider value={actions => { if (actions) said.push(actions.sentence); }}>
            <ArtifactHtmlBody {...props} readPreview={async () => ({ bundle: prepareArtifactVisualSnapshotV1(html) })} />
        </ArtifactBodyActionsProvider>;
        await openGuest(await renderBody(body('<meta name="description" content="Stock and orders"><h1>Stock</h1>')));
        expect(said.at(-1)).toBe('Stock and orders');
        await openGuest(await renderBody(body('<h1>Stock</h1>')));
        expect(said.at(-1)).toBeUndefined();
    });

    it('goes back to the page when its full screen copy does not arrive', async () => {
        setPlatform('web');
        let openFullScreen: (() => void) | null = null;
        const screen = await renderBody(<ArtifactBodyActionsProvider value={actions => { openFullScreen = actions?.openFullScreen ?? null; }}>
            <ArtifactHtmlBody {...props} readPreview={async () => preview} />
        </ArtifactBodyActionsProvider>);
        const { frame } = await openGuest(screen);
        await act(async () => openFullScreen?.());
        await act(async () => screen.tree.root.findAll(node => node.type === 'View' && typeof node.props.onLayout === 'function'
            && node.parent !== null && screen.findByTestId('artifact:openedPage-screen') !== null)
            .forEach(node => node.props.onLayout({ nativeEvent: { layout: { width: 900, height: 700 } } })));
        const opened = screen.tree.root.findAllByType('iframe').find(candidate => candidate.props['data-testid'] === 'artifact:openedPage-frame');
        expect(opened).toBeDefined();
        await act(async () => { opened!.props.onError(); });
        expect(screen.findByTestId('artifact:openedPage-screen')).toBeNull();
        expect(screen.findByTestId('artifact:htmlPreviewFailed')).toBeNull();
        expect(screen.tree.root.findAllByType('iframe').map(candidate => candidate.props.src)).toEqual([frame.props.src]);
        await screen.unmount();
    });

    it('shows a failed private read without mounting a guest', async () => {
        setPlatform('web');
        const screen = await renderBody(<ArtifactHtmlBody {...props} readPreview={async () => { throw new Error('Private read unavailable'); }} />);
        await flushHookEffects();
        expect(screen.tree.root.findAllByType('iframe')).toHaveLength(0);
        expect(screen.findByTestId('artifact:htmlPreviewFailed')).not.toBeNull();
        await screen.unmount();
    });

    it('presents the authenticated read cause while keeping frame failures distinct', async () => {
        setPlatform('web');
        const screen = await renderBody(<ArtifactHtmlBody {...props} readPreview={async () => {
            throw new HappyError('Foreign diagnostic prose', false, { code: 'artifact_access_forbidden' });
        }} />);
        await flushHookEffects();
        expect(screen.getTextContent()).toContain('errors.permissionDenied');
        expect(screen.getTextContent()).not.toContain('Foreign diagnostic prose');
        await screen.update(<ArtifactHtmlBody {...props} readPreview={async () => preview} />);
        const { frame } = await openGuest(screen);
        await act(async () => { frame.props.onError(); });
        expect(screen.getTextContent()).toContain('artifacts.browser.loadFailedBody');
        expect(screen.getTextContent()).not.toContain('errors.permissionDenied');
    });

    it('cancels obsolete previews when content, version or selection changes and ignores late results', async () => {
        setPlatform('web');
        const pending = createDeferred<ArtifactHtmlPreview>();
        const signals: AbortSignal[] = [];
        let nextUrl = pending.promise;
        const readPreview = async (_id: string, signal?: AbortSignal) => {
            signals.push(signal!);
            return nextUrl;
        };
        const screen = await renderBody(<ArtifactHtmlBody {...props} readPreview={readPreview} />);
        nextUrl = Promise.resolve(preview);
        await screen.update(<ArtifactHtmlBody {...props} body="<h1>New report</h1>" readPreview={readPreview} />);
        await openGuest(screen);
        expect(signals[0]!.aborted).toBe(true);
        pending.resolve(preview);
        await flushHookEffects();
        expect((await openGuest(screen)).received.html).toContain('<h1>Report</h1>');
        const revision = createDeferred<ArtifactHtmlPreview>();
        nextUrl = revision.promise;
        await screen.update(<ArtifactHtmlBody {...props} bodyVersion={2} readPreview={readPreview} />);
        expect(screen.tree.root.findAllByType('iframe')).toHaveLength(0);
        expect(signals[1]!.aborted).toBe(true);
        nextUrl = Promise.resolve({ bundle: artifactHtmlBundleFromBodyV1('<h1>Second</h1>') });
        await screen.update(<ArtifactHtmlBody {...props} artifactId="artifact-2" readPreview={readPreview} />);
        revision.reject(new Error('Obsolete read failed'));
        const second = await openGuest(screen);
        expect(signals[2]!.aborted).toBe(true);
        expect(screen.findByTestId('artifact:htmlPreviewFailed')).toBeNull();
        expect(second.received.html).toContain('<h1>Second</h1>');
        await screen.unmount();
        expect(signals[3]!.aborted).toBe(true);
    });

    it('preserves valid expanded private content beyond the HTML-string transport boundary', async () => {
        setPlatform('web');
        const html = `<main>${'valid'.repeat(420_000)}</main>`;
        const screen = await renderBody(<ArtifactHtmlBody {...props} readPreview={async () => ({
            bundle: artifactHtmlBundleFromBodyV1(html),
        })} />);
        const { frame, received } = await openGuest(screen);
        expect(received.html).toContain(html);
        expect(new TextEncoder().encode(received.html).byteLength).toBeGreaterThan(2 * 1024 * 1024);
        expect(frame.props.src.length).toBeLessThan(200);
    });

    it('ignores a delayed frame failure after another artifact has opened', async () => {
        setPlatform('web');
        const readPreview = async (id: string) => ({ bundle: artifactHtmlBundleFromBodyV1(`<h1>${id}</h1>`) });
        const screen = await renderBody(<ArtifactHtmlBody {...props} readPreview={readPreview} />);
        const oldFrameFailure = (await openGuest(screen)).frame.props.onError;
        await screen.update(<ArtifactHtmlBody {...props} artifactId="artifact-2" readPreview={readPreview} />);
        const next = await openGuest(screen);
        await act(async () => { oldFrameFailure(); });
        expect(screen.findByTestId('artifact:htmlPreviewFailed')).toBeNull();
        expect(next.received.html).toContain('<h1>artifact-2</h1>');
    });
});
