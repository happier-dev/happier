import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LocalServicePreviewResourceV1 } from '@happier-dev/protocol/local/services/preview/v1';
import { proxyLocalServicePreviewHttpRequest } from '@happier-dev/peer-mediation/localServices/preview/httpAdapter';

import { findTestInstanceByTypeContainingText, renderScreen } from '@/dev/testkit';

import { createBrowserViewState, openBrowserTarget, resolveBrowserViewIdForTarget } from '@/sync/domains/browser/store';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { WEB_IFRAME_SLOW_HINT_MS } from '../frame/engines/useWebIframeFramability';
import { LocalPreviewTarget } from './LocalPreviewTarget.web';
import { createBrowserAutomationControlService } from '@/sync/domains/browser/automation/controlService';

afterEach(() => vi.unstubAllGlobals());

// The DOM boundary exposes the guest document and the browser's messaging API.
const createFrameWindowBoundary = () => ({ document: new EventTarget(), postMessage() {} });

describe('LocalPreviewTarget web', () => {
    it.each([
        { url: 'https://preview.example.test/', collector: true },
        { url: 'https://preview.example.test/', collector: false },
        { url: 'https://app.example.test/v1/local-services/preview/preview/', collector: false },
    ])('shows the existing unavailable state for the real proxy refusal and recovers on reload: $url (collector=$collector)', async ({ url, collector }) => {
        vi.stubGlobal('window', new EventTarget());
        const identity = { browserSessionId: 'bs', viewId: 'v', navigationGeneration: 1, collectorId: 'c', nonce: 'n' };
        const diagnostics = { ...identity, collectorVersion: '1.0.0', sourceOrigin: 'https://preview.example.test', webPostMessageTargetOrigin: 'https://app.example.test', onEvents: vi.fn() };
        const automation = { ...identity, capabilityVersion: '1.0.0', adapterKind: 'localPreview', supportedActions: [], controlService: createBrowserAutomationControlService({ nowMs: Date.now }) };
        const preview: LocalServicePreviewResourceV1 = {
            previewId: 'preview', sessionId: 'session', machineId: 'machine', owner: { kind: 'session', id: 'session' },
            target: { scheme: 'http', host: '127.0.0.1', port: 5173 }, initialPath: { pathname: '/', search: '' },
            display: { title: 'Preview', addressLabel: 'localhost' }, originMode: 'host',
        };
        const lifecycle = vi.fn();
        let transportAvailable = false;
        const fetchBoundary = vi.fn(async (href: string) => {
            const url = new URL(href);
            const body: Uint8Array[] = [];
            let status = 0;
            // The HTTP boundary retains the real proxy refusal serializer. Successful collector
            // metadata is covered through the registered server route in httpTransport.test.ts.
            if (transportAvailable) return Object.defineProperty(new Response(JSON.stringify({ state: 'collector_available' })), 'url', { value: href });
            await proxyLocalServicePreviewHttpRequest({
                preview, request: { method: 'GET', path: url.pathname, search: url.search, headers: { host: url.host, origin: diagnostics.webPostMessageTargetOrigin } },
                response: { writeHead(code) { status = code; }, write(chunk) { body.push(chunk); }, end() {}, destroy() {} },
                openTunnel: async () => { throw new Error('transport unavailable'); },
            });
            const response = new Response(Buffer.concat(body).toString('utf8'), { status });
            Object.defineProperty(response, 'url', { value: href });
            return response;
        });
        vi.stubGlobal('fetch', fetchBoundary);
        const props = { title: 'Preview', url, testID: 'local-preview', ...(collector ? { diagnostics, automation } : {}), onLifecycle: lifecycle };
        const screen = await renderScreen(<LocalPreviewTarget {...props} />, { createNodeMock: element => element.type === 'iframe' ? { contentWindow: createFrameWindowBoundary() } : null });
        await act(async () => screen.findByType('iframe').props.onLoad());
        expect(screen.findHostByTestId('local-preview-unavailable')).not.toBeNull();
        expect(screen.findAllByType('iframe')).toHaveLength(0);
        expect(lifecycle).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'loadFailed' }));
        expect(fetchBoundary.mock.calls).toHaveLength(1);

        await screen.update(<LocalPreviewTarget {...props} navigationCommand={{ commandId: 'retry', kind: 'reload' }} />);
        expect(screen.findHostByTestId('local-preview-unavailable')).toBeNull();
        expect(screen.findAllByType('iframe')).toHaveLength(1);
        transportAvailable = true;
        await act(async () => screen.findByType('iframe').props.onLoad());
        expect(screen.findHostByTestId('local-preview-unavailable')).toBeNull();
        expect(lifecycle).toHaveBeenLastCalledWith({ kind: 'loadFinished' });
    });

    it('feeds the preview documents\' own location, history and loading truth to the control lifecycle', async () => {
        const host = new EventTarget();
        vi.stubGlobal('window', host);
        const frame = createFrameWindowBoundary();
        const identity = { browserSessionId: 'bs', viewId: 'v', navigationGeneration: 1, collectorId: 'c', nonce: 'n' };
        const lifecycle = vi.fn();
        const screen = await renderScreen(<LocalPreviewTarget title="Preview" url="https://preview.example.test/" testID="local-preview" onLifecycle={lifecycle}
            diagnostics={{ ...identity, collectorVersion: '1.0.0', sourceOrigin: 'https://preview.example.test', webPostMessageTargetOrigin: 'https://app.example.test', onEvents: vi.fn() }}
            automation={{ ...identity, capabilityVersion: '1.0.0', sourceOrigin: 'https://preview.example.test', adapterKind: 'localPreview', supportedActions: [], controlService: createBrowserAutomationControlService({ nowMs: Date.now }) }} />,
        { createNodeMock: element => element.type === 'iframe' ? { contentWindow: frame } : null });
        const event = new Event('message') as MessageEvent;
        Object.defineProperties(event, {
            data: { value: JSON.stringify({ v: 1, kind: 'browser.collector.navigation', ...identity, loading: false, canGoBack: true, canGoForward: false, url: 'https://preview.example.test/other' }) },
            origin: { value: 'https://preview.example.test' }, source: { value: frame },
        });
        await act(async () => { host.dispatchEvent(event); });
        expect(lifecycle).toHaveBeenCalledWith({ kind: 'navigationStateChanged', loading: false, canGoBack: true, canGoForward: false,
            url: 'https://preview.example.test/other', navigationGeneration: 1 });
        // A native load notification cannot read the cross-origin document's address. Its
        // opening URL must not overwrite the location the document just reported.
        await act(async () => screen.findByType('iframe').props.onLoad());
        expect(lifecycle).toHaveBeenLastCalledWith({ kind: 'loadFinished' });
        const titled = new Event('message') as MessageEvent;
        Object.defineProperties(titled, {
            data: { value: JSON.stringify({ v: 1, kind: 'browser.collector.navigation', ...identity, loading: false, canGoBack: true, canGoForward: false, url: 'https://preview.example.test/c', title: 'Checkout' }) },
            origin: { value: 'https://preview.example.test' }, source: { value: frame },
        });
        await act(async () => { host.dispatchEvent(titled); });
        // The tab names the document the preview is on now, not the one it was opened at.
        expect(lifecycle).toHaveBeenLastCalledWith({ kind: 'navigationStateChanged', loading: false, canGoBack: true, canGoForward: false, title: 'Checkout',
            url: 'https://preview.example.test/c', navigationGeneration: 1 });
        await screen.unmount();
    });

    describe('while the view still counts as loading', () => {
        const url = 'https://preview.example.test/';
        const identity = { browserSessionId: 'bs', viewId: 'v', navigationGeneration: 1, collectorId: 'c', nonce: 'n' };
        const diagnostics = { ...identity, collectorVersion: '1.0.0', sourceOrigin: 'https://preview.example.test', webPostMessageTargetOrigin: 'https://app.example.test', onEvents: vi.fn() };
        const target = { kind: 'externalUrl', targetId: 'preview', url } as const;
        const view = openBrowserTarget(createBrowserViewState(), target, { platform: 'web' }).viewsById[resolveBrowserViewIdForTarget(target)]!;
        const frame = createFrameWindowBoundary();
        const open = async (reporter: boolean) => {
            setReducedMotionPreferenceOverride(true);
            const screen = await renderScreen(<LocalPreviewTarget title="Vite app" url={url} testID="local-preview" view={view}
                {...(reporter ? { diagnostics } : {})} />, { createNodeMock: element => element.type === 'iframe' ? { contentWindow: frame } : null });
            const covered = () => screen.findHostByTestId('local-preview-first-picture') !== null;
            expect(covered()).toBe(true);
            return { screen, covered };
        };
        afterEach(() => { vi.useRealTimers(); setReducedMotionPreferenceOverride(null); });

        it('shows a page that reports itself although a hanging file holds its load', async () => {
            const host = new EventTarget();
            vi.stubGlobal('window', host);
            const { screen, covered } = await open(true);
            const report = new Event('message') as MessageEvent;
            Object.defineProperties(report, {
                data: { value: JSON.stringify({ v: 1, kind: 'browser.collector.navigation', ...identity, loading: true, canGoBack: false, canGoForward: false, url }) },
                origin: { value: 'https://preview.example.test' }, source: { value: frame },
            });
            await act(async () => { host.dispatchEvent(report); });
            expect(covered()).toBe(false);
            expect(screen.findAllByType('iframe')).toHaveLength(1);
            await screen.unmount();
        });

        it('shows a page without a reporter once it counts as slow', async () => {
            vi.useFakeTimers();
            const { screen, covered } = await open(false);
            await act(async () => { vi.advanceTimersByTime(WEB_IFRAME_SLOW_HINT_MS - 1); });
            expect(covered()).toBe(true);
            await act(async () => { vi.advanceTimersByTime(1); });
            expect(covered()).toBe(false);
            await screen.unmount();
        });

        it('shows the message of a preview the proxy refuses', async () => {
            vi.stubGlobal('window', new EventTarget());
            vi.stubGlobal('fetch', vi.fn(async (href: string) => Object.defineProperty(new Response(JSON.stringify({ error: 'preview_not_found', reasonCode: 'preview_not_found' }), { status: 404 }), 'url', { value: href })));
            const { screen, covered } = await open(true);
            await act(async () => screen.findByType('iframe').props.onLoad());
            expect(screen.findHostByTestId('local-preview-unavailable')).not.toBeNull();
            expect(covered()).toBe(false);
            await screen.unmount();
        });

        it('uncovers a frame that failed', async () => {
            const { screen, covered } = await open(false);
            await act(async () => screen.findByType('iframe').props.onError());
            expect(covered()).toBe(false);
            await screen.unmount();
        });

        it('never covers a preview that is unavailable', async () => {
            const screen = await renderScreen(<LocalPreviewTarget title="Vite app" url={url} testID="local-preview" view={{ ...view, engineKind: 'desktopWebView' }} />);
            expect(screen.findHostByTestId('local-preview-unavailable')).not.toBeNull();
            expect(screen.findHostByTestId('local-preview-first-picture')).toBeNull();
        });
    });

    it('probes the frame state without spending the one-use preview admission', async () => {
        vi.stubGlobal('window', new EventTarget());
        const identity = { browserSessionId: 'bs', viewId: 'v', navigationGeneration: 1, collectorId: 'c', nonce: 'n' };
        const fetchBoundary = vi.fn(async (href: string) => Object.defineProperty(new Response(JSON.stringify({ state: 'collector_available' })), 'url', { value: href }));
        vi.stubGlobal('fetch', fetchBoundary);
        const screen = await renderScreen(<LocalPreviewTarget title="Preview" url="https://preview.example.test/app?tab=1&previewToken=one-use" testID="local-preview"
            diagnostics={{ ...identity, collectorVersion: '1.0.0', sourceOrigin: 'https://preview.example.test', webPostMessageTargetOrigin: 'https://app.example.test', onEvents: vi.fn() }}
            automation={{ ...identity, capabilityVersion: '1.0.0', sourceOrigin: 'https://preview.example.test', adapterKind: 'localPreview', supportedActions: [], controlService: createBrowserAutomationControlService({ nowMs: Date.now }) }} />,
        { createNodeMock: element => element.type === 'iframe' ? { contentWindow: createFrameWindowBoundary() } : null });
        // The frame's own first request carries the admission; the server exchanges it for the frame's cookie.
        expect(new URL(screen.findByType('iframe').props.src).searchParams.get('previewToken')).toBe('one-use');
        await act(async () => screen.findByType('iframe').props.onLoad());
        expect(fetchBoundary).toHaveBeenCalledTimes(1);
        const probe = new URL(fetchBoundary.mock.calls[0]![0]);
        expect(probe.searchParams.has('previewToken')).toBe(false);
        expect(probe.searchParams.get('tab')).toBe('1');
        await screen.unmount();
    });

    it.each([
        { status: 404, body: { error: 'preview_not_found', reasonCode: 'preview_not_found' } },
        { status: 401, body: { error: 'preview_access_denied', reasonCode: 'preview_token_missing' } },
    ])('shows one ended state when the proxy no longer serves the preview ($status)', async ({ status, body }) => {
        vi.stubGlobal('window', new EventTarget());
        const identity = { browserSessionId: 'bs', viewId: 'v', navigationGeneration: 1, collectorId: 'c', nonce: 'n' };
        vi.stubGlobal('fetch', vi.fn(async (href: string) => Object.defineProperty(new Response(JSON.stringify(body), { status }), 'url', { value: href })));
        const lifecycle = vi.fn();
        const screen = await renderScreen(<LocalPreviewTarget title="Preview" url="https://preview.example.test/" testID="local-preview" onLifecycle={lifecycle}
            diagnostics={{ ...identity, collectorVersion: '1.0.0', sourceOrigin: 'https://preview.example.test', webPostMessageTargetOrigin: 'https://app.example.test', onEvents: vi.fn() }}
            automation={{ ...identity, capabilityVersion: '1.0.0', sourceOrigin: 'https://preview.example.test', adapterKind: 'localPreview', supportedActions: [], controlService: createBrowserAutomationControlService({ nowMs: Date.now }) }} />,
        { createNodeMock: element => element.type === 'iframe' ? { contentWindow: createFrameWindowBoundary() } : null });
        await act(async () => screen.findByType('iframe').props.onLoad());
        expect(screen.findAllByType('iframe')).toHaveLength(0);
        expect(screen.findHostByTestId('local-preview-unavailable')).not.toBeNull();
        expect(lifecycle).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'loadFailed', errorCode: 'preview_ended' }));
        await screen.unmount();
    });

    it('offers Open again first while its Service runs, names the last page, and keeps Close tab beside it', async () => {
        vi.stubGlobal('window', new EventTarget());
        vi.stubGlobal('fetch', vi.fn(async (href: string) => Object.defineProperty(new Response(JSON.stringify({ error: 'preview_not_found', reasonCode: 'preview_not_found' }), { status: 404 }), 'url', { value: href })));
        const onOpenAgain = vi.fn();
        const onClose = vi.fn();
        const identity = { browserSessionId: 'bs', viewId: 'v', navigationGeneration: 1, collectorId: 'c', nonce: 'n' };
        const render = (recovery: React.ComponentProps<typeof LocalPreviewTarget>['recovery']) => (
            <LocalPreviewTarget title="Lumen" url="https://preview.example.test/" testID="local-preview" recovery={recovery}
                diagnostics={{ ...identity, collectorVersion: '1.0.0', sourceOrigin: 'https://preview.example.test', webPostMessageTargetOrigin: 'https://app.example.test', onEvents: vi.fn() }} />
        );
        const screen = await renderScreen(render({ lastPage: 'localhost:5173/dashboard', onOpenAgain, onClose }),
            { createNodeMock: element => element.type === 'iframe' ? { contentWindow: createFrameWindowBoundary() } : null });
        await act(async () => screen.findByType('iframe').props.onLoad());
        const card = screen.findHostByTestId('local-preview-unavailable');
        expect(card).not.toBeNull();
        expect(findTestInstanceByTypeContainingText(screen, 'Text', 'localhost:5173/dashboard')).toBeDefined();
        await screen.pressByTestIdAsync('local-preview-ended-open-again');
        expect(onOpenAgain).toHaveBeenCalledTimes(1);
        expect(screen.findHostByTestId('local-preview-ended-close')).not.toBeNull();

        // Nothing runs it now: no Open again; Close tab remains available.
        await screen.update(render({ lastPage: 'localhost:5173/dashboard', onClose }));
        expect(screen.findHostByTestId('local-preview-ended-open-again')).toBeNull();
        expect(screen.findHostByTestId('local-preview-ended-close')).not.toBeNull();
        await screen.unmount();
    });

    it('keeps path-mode previews sandboxed without same-origin privileges', async () => {
        const screen = await renderScreen(
            <LocalPreviewTarget
                title="Preview"
                url="https://app.happier.test/v1/local-services/preview/preview_1/"
                testID="local-preview"
            />,
        );

        const iframe = screen.findByType('iframe');
        expect(iframe.props.sandbox).toContain('allow-scripts');
        expect(iframe.props.sandbox).not.toContain('allow-same-origin');
    });

    it('allows same-origin only for dedicated host-origin previews', async () => {
        const screen = await renderScreen(
            <LocalPreviewTarget
                title="Preview"
                url="https://preview-1.preview.happier.test/dashboard"
                testID="local-preview"
            />,
        );

        const iframe = screen.findByType('iframe');
        expect(iframe.props.sandbox).toContain('allow-same-origin');
    });
});
