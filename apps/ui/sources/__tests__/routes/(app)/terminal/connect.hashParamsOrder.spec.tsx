import React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';
import { standardCleanup } from '@/dev/testkit';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installTerminalRouteCommonModuleMocks, initializeTerminalRouteRuntimeForTests, renderTerminalRoute } from './terminalRouteTestHelpers';
import { TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY } from '@/utils/path/terminalConnectWebBootstrap';

type ReactActEnvironmentGlobal = typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
};
(globalThis as ReactActEnvironmentGlobal).IS_REACT_ACT_ENVIRONMENT = true;

const connectUrl = 'https://ui.example.test/terminal/connect';
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>>;

installTerminalRouteCommonModuleMocks();

await initializeTerminalRouteRuntimeForTests();

describe('TerminalConnectScreen hash parsing', () => {
    beforeEach(async () => {
        const { clearPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
        clearPendingTerminalConnect();
        browser = await installBrowserRuntimeForTests({ url: connectUrl });
    });

    afterEach(() => {
        standardCleanup();
        browser.restore();
    });

    it('shows invalid-link state when hash contains no key parameter', async () => {
        browser.reconfigureUrl(`${connectUrl}#server=https%3A%2F%2Fexample.test`);

        const Screen = (await import('@/app/(app)/terminal/connect')).default;
        const screen = await renderTerminalRoute(Screen);
        await act(async () => {});

        const textContent = screen.getTextContent();
        expect(textContent).toContain('terminal.invalidConnectionLink');
        // Said once on the page; the polite announcer repeats it for screen readers.
        expect(screen.findAllHostsByTestId('terminal-connect-surface-subtitle').map(node => node.props.children)).toEqual(['terminal.incompleteLinkBody']);
    });

    it('does not consent to an incomplete retained request', async () => {
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        await upsertAndActivateServer({ serverUrl: 'https://example.test', source: 'manual' });
        const { setPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
        setPendingTerminalConnect({
            publicKeyB64Url: 'abcdefghijklmnop',
            serverUrl: 'https://example.test',
            serverIdentityId: 'srv_example_test',
        });

        const Screen = (await import('@/app/(app)/terminal/connect')).default;

        const screen = await renderTerminalRoute(Screen);
        await act(async () => {});

        expect(screen.findByTestId('terminal-connect-approve')).toBeNull();
    });

    it('does not consent to an incomplete query-string request', async () => {
        browser.reconfigureUrl(`${connectUrl}?server=https%3A%2F%2Fexample.test&key=abcdefghijklmnop`);

        const Screen = (await import('@/app/(app)/terminal/connect')).default;

        const screen = await renderTerminalRoute(Screen);
        await act(async () => {});

        expect(screen.findByTestId('terminal-connect-approve')).toBeNull();
    });

    it('parses key from bootstrapped sessionStorage when the hash was stripped before router init', async () => {

        const storage = browser.window.sessionStorage;
        storage.setItem(TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY, '#server=https%3A%2F%2Fexample.test&key=abcdefghijklmnop'
            + '&pairingSecret=AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE&createdAt=1000&expiresAt=61000');

        const Screen = (await import('@/app/(app)/terminal/connect')).default;

        const screen = await renderTerminalRoute(Screen);
        await act(async () => {});

        expect(screen.findByTestId('terminal-connect-approve')).toBeNull();
        expect(storage.getItem(TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY)).toBeNull();
        expect(screen.getTextContent()).toContain('terminal.olderLinkTitle');
    });
});
