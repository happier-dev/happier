import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { buildBrowserAdapterCapabilities } from '@/sync/domains/browser/adapters/capabilities';
import type { BrowserControlViewState } from '@/sync/domains/browser/control';
import { applyBrowserControlEvent, createBrowserControlState } from '@/sync/domains/browser/control';
import { browserViewLifecycleEvent } from '@/sync/domains/browser/control/lifecycle';
import { createBrowserRuntimeActionExecutor } from '@/sync/domains/browser/actions/runtimeActionExecutor';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';

import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { BrowserStatusBar } from '../BrowserStatusBar';
import { ExternalUrlTarget } from './ExternalUrlTarget';

const openExternalUrlMock = vi.hoisted(() => vi.fn(async (_url: string) => true));

vi.mock('@/utils/url/openExternalUrl', () => ({
    openExternalUrl: (url: string) => openExternalUrlMock(url),
}));

function createExternalUrlView(): BrowserControlViewState {
    return {
        browserSessionId: 'browser_session_1',
        viewId: 'view_external_1',
        target: {
            kind: 'externalUrl',
            targetId: 'external_1',
            url: 'https://example.com/',
            display: { title: 'Example', addressLabel: 'example.com' },
        },
        platform: 'web',
        adapterKind: 'externalUrl',
        engineKind: 'webIframe',
        adapterCapabilities: buildBrowserAdapterCapabilities({
            adapterKind: 'externalUrl',
            supportedTargetKinds: ['externalUrl'],
            supportedRenderEngines: ['webIframe'],
        }),
        currentUrl: 'https://example.com/',
        currentUrlExpiresAt: null,
        pendingUrl: null,
        title: 'Example',
        faviconUrl: null,
        loadingState: 'ready',
        loadingProgress: 1,
        navigationGeneration: 0,
        canGoBack: false,
        canGoForward: false,
        securityOrigin: 'https://example.com/',
        lastError: null,
        openerViewId: null,
        adapterRefreshStatus: 'idle',
        adapterRefreshError: null,
    };
}

function openInSystemBrowser(view: BrowserControlViewState) {
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({
        runtimeActionExecute: createBrowserRuntimeActionExecutor({ control: {
            readState: () => ({ ...createBrowserControlState(), viewsById: { [view.viewId]: view } }),
            applyDispatchResult: () => {},
        } }),
    }));
    return () => { void executor.execute('browser.view.openExternal', {
        browserSessionId: view.browserSessionId, viewId: view.viewId, commandId: 'frame-system-browser',
    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }); };
}

describe('ExternalUrlTarget (web)', () => {
    beforeEach(() => {
        openExternalUrlMock.mockClear();
        // The app's own origin (a browser environment fact); external pages are cross-origin to it.
        vi.stubGlobal('location', { origin: 'https://app.happier.test' });
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('fails closed until a policy-backed external browsing adapter exists', async () => {
        const screen = await renderScreen(<ExternalUrlTarget testID="external-url" />);

        expect(screen.findByTestId('external-url-unavailable')).toBeTruthy();
    });

    it('renders the web iframe inline for an allowed external URL on web', async () => {
        const screen = await renderScreen(
            <ExternalUrlTarget testID="external-url" view={createExternalUrlView()} />,
        );

        // The iframe engine renders for a webIframe external URL (B-RC4) — not the "unavailable" state.
        expect(screen.findByTestId('external-url')).toBeTruthy();
    });

    it('names the host over the loading frame until the first page shows, and not again for the next ones', async () => {
        setReducedMotionPreferenceOverride(true);
        try {
            const loading = { ...createExternalUrlView(), loadingState: 'loading' as const };
            const screen = await renderScreen(<ExternalUrlTarget testID="external-url" view={loading} />);
            expect(screen.findByType('iframe')).toBeTruthy();
            expect(screen.findHostByTestId('external-url-first-picture')).toBeTruthy();
            expect(screen.getTextContent()).toContain('example.com');
            await screen.update(<ExternalUrlTarget testID="external-url" view={createExternalUrlView()} />);
            expect(screen.findHostByTestId('external-url-first-picture')).toBeNull();
            await screen.update(<ExternalUrlTarget testID="external-url" view={loading} />);
            expect(screen.findHostByTestId('external-url-first-picture')).toBeNull();
        } finally {
            setReducedMotionPreferenceOverride(null);
        }
    });

    it('uncovers a slow page that may already be painting', async () => {
        vi.useFakeTimers();
        const screen = await renderScreen(
            <ExternalUrlTarget testID="external-url" view={{ ...createExternalUrlView(), loadingState: 'loading' }} />,
        );
        expect(screen.findHostByTestId('external-url-first-picture')?.props.pointerEvents).toBe('auto');
        await act(async () => { vi.advanceTimersByTime(5000); });
        const cover = screen.findHostByTestId('external-url-first-picture');
        // Fading or gone: it takes no press from the page.
        expect(cover === null || cover.props.pointerEvents === 'none').toBe(true);
        expect(screen.findHostByTestId('external-url-slow-hint')).toBeTruthy();
    });

    it('keeps a slow page loading with a quiet hint and an escape, and drops the hint when it loads (E-OE F07)', async () => {
        vi.useFakeTimers();
        const view = createExternalUrlView();
        const screen = await renderScreen(
            <ExternalUrlTarget testID="external-url" view={view} onOpenInSystemBrowser={openInSystemBrowser(view)} />,
        );
        // Nothing covers the page while it loads normally.
        expect(screen.findHostByTestId('external-url-slow-hint')).toBeNull();

        await act(async () => {
            vi.advanceTimersByTime(5000);
        });

        // Slow is not "refuses to be embedded": the frame stays, a hint names the escape.
        expect(screen.findByType('iframe')).toBeTruthy();
        expect(screen.findByTestId('external-url-non-framable')).toBeNull();
        const escape = screen.findByTestId('external-url-slow-hint-action');
        expect(escape).toBeTruthy();
        await act(async () => {
            (escape?.props as { onPress?: () => void }).onPress?.();
        });
        await vi.waitFor(() => {
            expect(openExternalUrlMock).toHaveBeenCalledWith('https://example.com/');
        });

        await act(async () => {
            (screen.findByType('iframe').props as { onLoad?: () => void }).onLoad?.();
        });
        await act(async () => {
            await vi.runOnlyPendingTimersAsync();
        });
        expect(screen.findHostByTestId('external-url-slow-hint')).toBeNull();
    });

    it('keeps an embeddable external page inline when the app blocks object loads', async () => {
        const view = createExternalUrlView();
        const probeElement = new EventTarget();
        const screen = await renderScreen(
            <ExternalUrlTarget testID="external-url" view={view} onOpenInSystemBrowser={openInSystemBrowser(view)} />,
            { createNodeMock: (element) => (element.type === 'object' ? probeElement : null) },
        );
        const iframe = screen.findByType('iframe');
        await act(async () => {
            // Served and exported App pages prohibit objects while allowing this iframe to load.
            if (screen.findAllByType('object').length > 0) probeElement.dispatchEvent(new Event('error'));
            (iframe.props as { onLoad?: () => void }).onLoad?.();
        });

        expect(screen.findAllByType('iframe')).toHaveLength(1);
        expect(screen.findByTestId('external-url-non-framable')).toBeNull();
    });

    it('opens the pending destination when the iframe reports an error before loading', async () => {
        const destination = 'https://bnroot-missing.invalid/';
        const initialView = { ...createExternalUrlView(), pendingUrl: destination, loadingState: 'loading' as const };
        function PendingNavigation() {
            const [state, setState] = React.useState<ReturnType<typeof createBrowserControlState>>(() => ({ ...createBrowserControlState(),
                viewsById: { [initialView.viewId]: initialView } }));
            const view = state.viewsById[initialView.viewId];
            return <>
                <BrowserStatusBar testID="retained-page-status" view={view} onRetry={() => {}} />
                <ExternalUrlTarget testID="external-url" view={view}
                    onOpenInSystemBrowser={openInSystemBrowser(view)} onLifecycle={lifecycle => {
                        const event = browserViewLifecycleEvent(view, lifecycle);
                        if (event) setState(previous => applyBrowserControlEvent(previous, event));
                    }} />
            </>;
        }
        const screen = await renderScreen(<PendingNavigation />);
        await act(async () => {
            (screen.findByType('iframe').props as { onError?: () => void }).onError?.();
        });
        const action = screen.findByTestId('external-url-non-framable-action');
        expect(action).toBeTruthy();
        expect(screen.findHostByTestId('retained-page-status') !== null).toBe(false);
        await act(async () => { (action?.props as { onPress?: () => void }).onPress?.(); });
        await vi.waitFor(() => { expect(openExternalUrlMock).toHaveBeenCalledWith(destination); });
    });

    it('shows the non-framable fallback and opens the system browser when the frame reports an error', async () => {
        const view = createExternalUrlView();
        const screen = await renderScreen(
            <ExternalUrlTarget testID="external-url" view={view} onOpenInSystemBrowser={openInSystemBrowser(view)} />,
        );

        await act(async () => {
            (screen.findByType('iframe').props as { onError?: () => void }).onError?.();
        });

        const action = screen.findByTestId('external-url-non-framable-action');
        expect(action).toBeTruthy();

        await act(async () => {
            (action?.props as { onPress?: () => void }).onPress?.();
        });
        await vi.waitFor(() => {
            expect(openExternalUrlMock).toHaveBeenCalledWith('https://example.com/');
        });
    });
});
