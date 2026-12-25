import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { encodeTerminalConnectLinkV4Payload } from '@happier-dev/protocol/auth/terminalConnectLinkV4';
import { standardCleanup } from '@/dev/testkit';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installTerminalRouteCommonModuleMocks, initializeTerminalRouteRuntimeForTests, renderTerminalRoute } from './terminalRouteTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const replaceMock = vi.fn();
const modalAlertAsyncMock = vi.fn(async () => {});
let searchParamsValue: Record<string, string | undefined> = {};
const routerMock = createExpoRouterMock({
    router: { back: vi.fn(), replace: replaceMock },
    params: () => searchParamsValue,
});

installTerminalRouteCommonModuleMocks({ router: () => routerMock.module });

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { alertAsync: modalAlertAsyncMock } }).module;
});

const browser = await installBrowserRuntimeForTests({ url: 'https://ui.example.test/terminal' });
await initializeTerminalRouteRuntimeForTests();
afterAll(() => browser.restore());

function createV4Params(serverUrl: string, serverIdentityId: string) {
    const descriptor = {
        v: 1 as const,
        homeServerIdentityId: serverIdentityId,
        canonicalServerUrl: serverUrl,
        revision: 1,
        endpoints: serverUrl.startsWith('https://')
            ? [{ kind: 'https' as const, url: serverUrl }]
            : [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64) }],
    };
    return {
        descriptor,
        params: {
            v4: encodeTerminalConnectLinkV4Payload({
                v: 4,
                publicKeyB64Url: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
                pairing: {
                    v: 3,
                    secretB64Url: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE',
                    createdAtMs: 1_900_000_000_000,
                    expiresAtMs: 1_900_000_060_000,
                    homeServerIdentityId: serverIdentityId,
                    supportsTokenOnly: false,
                },
                homeConnectionDescriptor: descriptor,
            }),
        },
    };
}

async function activateServer(serverUrl: string) {
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    return upsertAndActivateServer({ serverUrl, source: 'manual', scope: 'device', replaceEquivalentStoredUrl: true });
}

describe('TerminalScreen unauthenticated redirect', () => {
    beforeEach(async () => {
        browser.activate();
        browser.window.sessionStorage.clear();
        replaceMock.mockClear();
        modalAlertAsyncMock.mockClear();
        searchParamsValue = {};
        await activateServer('https://api.happier.dev');
        const { clearPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
        clearPendingTerminalConnect();
    });

    afterEach(async () => {
        const { clearPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
        clearPendingTerminalConnect();
        standardCleanup();
    });

    it('keeps the link of an unreachable Home for that Home, without redirecting or moving there', async () => {
        await activateServer('http://localhost:53288');
        const link = createV4Params('http://127.0.0.1:3005', 'srv_loopback_home');
        searchParamsValue = link.params;
        const Screen = (await import('@/app/(app)/terminal/index')).default;

        const screen = await renderTerminalRoute(Screen, null);
        await act(async () => {});

        expect(replaceMock).not.toHaveBeenCalled();
        expect(JSON.stringify(screen.tree.toJSON())).toContain('welcome.serverUnavailableTitle');
        expect(JSON.stringify(screen.tree.toJSON())).toContain('welcome.serverUnavailableBody');
        const { getPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
        // The Home in use knows nothing of it; its own Home continues it.
        expect(getPendingTerminalConnect()).toBeNull();
        await activateServer('http://127.0.0.1:3005');
        expect(getPendingTerminalConnect()).toMatchObject({
            serverIdentityId: 'srv_loopback_home', homeConnectionDescriptor: link.descriptor,
        });
    });

    it('uses the real compatibility admission to prompt for an update without persisting approval', async () => {
        searchParamsValue = {
            key: 'abc123',
            server: 'https://example.test',
            pairingSecret: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE',
            createdAt: '1800000000000',
            expiresAt: '1800000060000',
        };
        const Screen = (await import('@/app/(app)/terminal/index')).default;

        const screen = await renderTerminalRoute(Screen, null);
        await act(async () => {});

        // The update prompt is the page's own link-problem surface, not a dialog over the route.
        const rendered = JSON.stringify(screen.tree.toJSON());
        expect(rendered).toContain('terminal.olderLinkTitle');
        expect(rendered).toContain('terminal.olderLinkBody');
        expect(modalAlertAsyncMock).not.toHaveBeenCalled();
        await activateServer('https://example.test');
        const { getPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
        expect(getPendingTerminalConnect()).toBeNull();
        expect(replaceMock).not.toHaveBeenCalled();
        expect(screen.findByTestId('terminal-connect-approve')).toBeNull();
    });
});
