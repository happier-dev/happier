import * as React from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';

import { BrowserViewFrame } from './BrowserViewFrame.web';

describe('BrowserViewFrame web', () => {
    it.each(['', '/app'])('hands inline documents to the opaque frame at the export base %j', async (basePath) => {
        vi.stubEnv('EXPO_BASE_URL', basePath);
        onTestFinished(() => { vi.unstubAllEnvs(); });
        const browser = await installBrowserRuntimeForTests({ url: `https://app.example.test${basePath}/sessions/example` });
        onTestFinished(() => browser.restore());
        const html = '<!doctype html><html><body><button>Local document</button></body></html>';
        const screen = await renderScreen(
            <BrowserViewFrame
                engine={{
                    kind: 'webIframe',
                    title: 'Inline surface',
                    html,
                    sandbox: 'allow-scripts',
                    testID: 'inline-frame',
                }}
            />,
        );

        const iframe = screen.findByType('iframe');
        expect(iframe.props.srcDoc).toBeUndefined();
        expect(new URL(iframe.props.src).pathname).toBe(`${basePath}/mcp-app-sandbox.html`);
        expect(iframe.props.src).not.toContain('Local');
        expect(iframe.props.sandbox).toBe('allow-scripts');
    });

    it('renders a shared iframe engine with the supplied sandbox policy', async () => {
        const screen = await renderScreen(
            <BrowserViewFrame
                engine={{
                    kind: 'webIframe',
                    title: 'Preview',
                    url: 'https://preview.example.test/',
                    sandbox: 'allow-scripts',
                    testID: 'browser-frame',
                }}
            />,
        );

        const iframe = screen.findByType('iframe');
        expect(iframe.props.src).toBe('https://preview.example.test/');
        expect(iframe.props.sandbox).toBe('allow-scripts');
        expect(iframe.props.referrerPolicy).toBe('no-referrer');
        expect(iframe.props['data-testid']).toBe('browser-frame');
        expect(iframe.props.testID).toBeUndefined();
    });

    it('fails closed with a visible unavailable state for unsupported engines', async () => {
        const screen = await renderScreen(
            <BrowserViewFrame
                engine={{
                    kind: 'unavailable',
                    reasonCode: 'external_url_unavailable',
                    testID: 'browser-frame',
                }}
            />,
        );

        expect(screen.findByTestId('browser-frame-unavailable')).toBeTruthy();
    });

    it('renders frame errors as recoverable shared state cards with a reload CTA', async () => {
        const onReload = vi.fn();
        const screen = await renderScreen(
            <BrowserViewFrame
                engine={{
                    kind: 'error',
                    errorCode: 'webview_load_failed',
                    testID: 'browser-frame',
                    onReload,
                }}
            />,
        );

        expect(screen.findByTestId('browser-frame-error-card')).toBeTruthy();
        expect(screen.getTextContent()).not.toContain('webview_load_failed');

        await screen.pressByTestIdAsync('browser-frame-error-action');

        expect(onReload).toHaveBeenCalledTimes(1);
    });
});
