import { afterEach, expect, it, vi } from 'vitest';

import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

installTokenStorageWebPlatformMocks();
installDisconnectedServerSocketBoundary();
// Select the browser persistence adapter while retaining its real custody owner.
vi.mock('@/sync/domains/pending/pendingTerminalConnect', async () =>
    await import('@/sync/domains/pending/pendingTerminalConnect.web'));

await loadSyncSingletonForTests();
const { useTerminalConnectWebRequest } = await import('./useTerminalConnectWebRequest');
const pending = await import('@/sync/domains/pending/pendingTerminalConnect.web');
const connections: Array<Awaited<ReturnType<typeof restoreServerAccountForTest>>> = [];
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | null = null;

afterEach(async () => {
    standardCleanup();
    pending.clearPendingTerminalConnect();
    for (const connection of connections.splice(0).reverse()) await connection.dispose();
    browser?.restore();
    browser = null;
});

it('distinguishes malformed direct input from a browser address without a link', async () => {
    const address = 'https://app.happier.dev/terminal/connect';
    browser = await installBrowserRuntimeForTests({ url: address });
    const resume = await renderHook(() => useTerminalConnectWebRequest(undefined));
    expect(resume.getCurrent()).toMatchObject({ hashProcessed: true, request: undefined });
    await resume.unmount();

    const { bootstrapTerminalConnectWebHash } = await import('@/utils/path/terminalConnectWebBootstrap');
    for (const source of ['route', 'visible', 'query', 'bootstrap'] as const) {
        const url = new URL(source === 'query' ? address + '?v4=malformed' : address + '#v4=malformed');
        browser.window.history.replaceState(null, '', source === 'route' ? address : url.href);
        if (source === 'bootstrap') bootstrapTerminalConnectWebHash({
            url, sessionStorage: browser.window.sessionStorage, history: browser.window.history,
        });
        const invalid = await renderHook(() => useTerminalConnectWebRequest(source === 'route' ? 'v4=malformed' : undefined));
        expect(invalid.getCurrent()).toMatchObject({ hashProcessed: true, request: null });
        await invalid.unmount();
    }
});

it('keeps a second browser link when a delayed capture finishes for the first link', async () => {
    const { buildTerminalConnectWebHref } = await import('@/utils/path/terminalConnectUrl');
    const account = { serverUrl: 'https://terminal-home.example.test', serverIdentityId: 'srv_terminal_hash_race', accountId: 'terminal-account' };
    const now = Date.now();
    const pairing = { secretB64Url: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE', createdAtMs: now, expiresAtMs: now + 60_000 };
    const firstKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const secondKey = 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI';
    const href = (publicKeyB64Url: string) => new URL(buildTerminalConnectWebHref({
        ...account, publicKeyB64Url, pairing, supportsTokenOnly: true,
    }), 'https://app.happier.dev');
    const first = href(firstKey);
    const second = href(secondKey);
    browser = await installBrowserRuntimeForTests({ url: first.href });
    connections.push(await restoreServerAccountForTest(account));
    const hook = await renderHook(() => useTerminalConnectWebRequest(undefined));
    const { request, scrubIfResumable } = hook.getCurrent();

    if (!request) throw new Error('Expected the first terminal link');
    expect(request.publicKeyB64Url).toBe(firstKey);
    pending.setPendingTerminalConnect({ ...account, publicKeyB64Url: firstKey, pairing });
    browser.window.history.replaceState(null, '', second.href);
    await act(async () => scrubIfResumable(request));

    expect(browser.window.location.hash).toBe(second.hash);
    const { window } = browser;
    await act(async () => { window.dispatchEvent(new window.Event('hashchange')); });
    const opened = hook.getCurrent().request;
    if (!opened) throw new Error('Expected the second terminal link');
    expect(opened.publicKeyB64Url).toBe(secondKey);

    pending.setPendingTerminalConnect({ ...account, publicKeyB64Url: secondKey, pairing });
    await act(async () => scrubIfResumable(opened));
    expect(browser.window.location.hash).toBe('');
    expect(hook.getCurrent().request).toBeUndefined();
});
