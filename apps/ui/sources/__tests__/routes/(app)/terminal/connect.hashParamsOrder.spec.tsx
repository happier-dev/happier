import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { standardCleanup } from '@/dev/testkit';
import { installTerminalRouteCommonModuleMocks, initializeTerminalRouteRuntimeForTests, renderTerminalRoute } from './terminalRouteTestHelpers';
import { TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY } from '@/utils/path/terminalConnectWebBootstrap';

type ReactActEnvironmentGlobal = typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
};
(globalThis as ReactActEnvironmentGlobal).IS_REACT_ACT_ENVIRONMENT = true;

const globalWindow = globalThis as unknown as { window?: Window };
const originalWindow = globalWindow.window;

installTerminalRouteCommonModuleMocks();

await initializeTerminalRouteRuntimeForTests();

describe('TerminalConnectScreen hash parsing', () => {
    beforeEach(async () => {
        const { clearPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
        clearPendingTerminalConnect();
        globalWindow.window = {
            location: {
                hash: '#server=https%3A%2F%2Fexample.test&key=abcdefghijklmnop',
                pathname: '/terminal/connect',
                search: '',
                href: 'https://ui.example.test/terminal/connect#server=https%3A%2F%2Fexample.test&key=abcdefghijklmnop',
            },
            history: { replaceState: vi.fn() },
        } as unknown as Window;
    });

    afterEach(() => {
        standardCleanup();
        if (originalWindow === undefined) {
            Reflect.deleteProperty(globalThis, 'window');
        } else {
            globalWindow.window = originalWindow;
        }
    });

    it('shows invalid-link state when hash contains no key parameter', async () => {
        globalWindow.window = {
            location: {
                hash: '#server=https%3A%2F%2Fexample.test',
                pathname: '/terminal/connect',
                search: '',
                href: 'https://ui.example.test/terminal/connect#server=https%3A%2F%2Fexample.test',
            },
            history: { replaceState: vi.fn() },
        } as unknown as Window;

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

        globalWindow.window = {
            location: {
                hash: '',
                pathname: '/terminal/connect',
                search: '',
                href: 'https://ui.example.test/terminal/connect',
            },
            history: { replaceState: vi.fn() },
        } as unknown as Window;

        const Screen = (await import('@/app/(app)/terminal/connect')).default;

        const screen = await renderTerminalRoute(Screen);
        await act(async () => {});

        expect(screen.findByTestId('terminal-connect-approve')).toBeNull();
    });

    it('does not consent to an incomplete query-string request', async () => {
        globalWindow.window = {
            location: {
                hash: '',
                pathname: '/terminal/connect',
                search: '?server=https%3A%2F%2Fexample.test&key=abcdefghijklmnop',
                href: 'https://ui.example.test/terminal/connect?server=https%3A%2F%2Fexample.test&key=abcdefghijklmnop',
            },
            history: { replaceState: vi.fn() },
        } as unknown as Window;

        const Screen = (await import('@/app/(app)/terminal/connect')).default;

        const screen = await renderTerminalRoute(Screen);
        await act(async () => {});

        expect(screen.findByTestId('terminal-connect-approve')).toBeNull();
    });

    it('parses key from bootstrapped sessionStorage when the hash was stripped before router init', async () => {

        const storage = new Map<string, string>();
        storage.set(TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY, '#server=https%3A%2F%2Fexample.test&key=abcdefghijklmnop'
            + '&pairingSecret=AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE&createdAt=1000&expiresAt=61000');

        globalWindow.window = {
            location: {
                hash: '',
                pathname: '/terminal/connect',
                search: '',
                href: 'https://ui.example.test/terminal/connect',
            },
            history: { replaceState: vi.fn() },
            sessionStorage: {
                getItem: (key: string) => storage.get(key) ?? null,
                setItem: (key: string, value: string) => storage.set(key, value),
                removeItem: (key: string) => storage.delete(key),
            } as unknown as Storage,
        } as unknown as Window;

        const Screen = (await import('@/app/(app)/terminal/connect')).default;

        const screen = await renderTerminalRoute(Screen);
        await act(async () => {});

        expect(screen.findByTestId('terminal-connect-approve')).toBeNull();
        expect(storage.has(TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY)).toBe(false);
        expect(screen.getTextContent()).toContain('terminal.olderLinkTitle');
    });
});
