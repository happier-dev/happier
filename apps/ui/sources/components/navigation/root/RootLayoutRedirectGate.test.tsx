// @vitest-environment jsdom
import * as React from 'react';
import { useSyncExternalStore } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { renderScreen } from '@/dev/testkit';
import { createSignInServiceFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
// Controllable navigation store so that only components calling the navigation hooks
// (via useSyncExternalStore) re-render when the route changes — faithfully modelling
// how expo-router's usePathname/useSegments subscribe the calling component in the app.
const navState: { pathname: string; segments: string[]; params: Record<string, string>; listeners: Set<() => void> } = {
    params: {},
    pathname: '/',
    segments: [],
    listeners: new Set(),
};

function subscribeNav(callback: () => void): () => void {
    navState.listeners.add(callback);
    return () => navState.listeners.delete(callback);
}

function setNav(pathname: string, segments: string[], params: Record<string, string> = {}): void {
    navState.pathname = pathname;
    navState.params = params;
    navState.segments = segments;
    navState.listeners.forEach((listener) => listener());
}

vi.mock('expo-router', async () => ({
    ...(await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        params: {}, router: { replace: replaceSpy },
    }).module,
    useSegments: () => useSyncExternalStore(subscribeNav, () => navState.segments),
    usePathname: () => useSyncExternalStore(subscribeNav, () => navState.pathname),
    useGlobalSearchParams: () => useSyncExternalStore(subscribeNav, () => navState.params),
    Redirect: (props: { href: string }) => React.createElement('Redirect', props),
}));

const replaceSpy = vi.hoisted(() => vi.fn());

const authState = {
    isAuthenticated: true,
};
const runtimeFetchSpy = vi.hoisted(() => vi.fn(async (_input: unknown, _init: unknown) => new Response('', { status: 503 })));
vi.mock('@/utils/system/runtimeFetch', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/system/runtimeFetch')>(),
    runtimeFetch: runtimeFetchSpy,
    runtimeFetchManualResponse: (input: unknown, init: unknown, onIssued?: () => void) => {
        onIssued?.();
        return runtimeFetchSpy(input, init);
    },
}));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: false }).module;
});

import { useSegments } from 'expo-router';
import { buildWorkflowImportLink, takeWorkflowImportLink } from '@/components/workflows/preview/workflowImportLink';
import { clearPendingTerminalConnect, setPendingTerminalConnect } from '@/sync/domains/pending/pendingTerminalConnect';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { RootLayoutRedirectGate, WebServerOverrideGate } from './RootLayoutRedirectGate';

await initializeAuthRouteRuntimeForTests();

function renderGateScreen(children: React.ReactNode) {
    const credentials = authState.isAuthenticated ? { token: 'e30.eyJzdWIiOiJhY2NvdW50LWEifQ.signature' } : null;
    return renderScreen(<InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>);
}

type Counter = { n: number };

function ShellProbe({ counter }: { counter: Counter }): null {
    counter.n += 1;
    return null;
}

function NavProbe({ counter }: { counter: Counter }): null {
    useSegments();
    counter.n += 1;
    return null;
}

describe('RootLayoutRedirectGate', () => {
    it('mounts the exact Source setup landing on a signed-out device', async () => {
        authState.isAuthenticated = false;
        setNav('/projects/setup', ['(app)', 'projects', 'setup']);
        const screen = await renderGateScreen(<RootLayoutRedirectGate><div data-testid="source-setup" /></RootLayoutRedirectGate>);
        try {
            expect(screen.findAll(node => node.props['data-testid'] === 'source-setup')).toHaveLength(1);
            expect(screen.findAllByType('Redirect' as never)).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('mounts the signed-in Artifact landing while signed out so the route can retain its transient fragment', async () => {
        authState.isAuthenticated = false;
        setNav('/share/artifact/invite', ['(app)', 'share', 'artifact', '[lookupId]']);
        const screen = await renderGateScreen(<RootLayoutRedirectGate><div data-testid="signed-artifact-landing" /></RootLayoutRedirectGate>);
        try {
            expect(screen.findAll(node => node.props['data-testid'] === 'signed-artifact-landing')).toHaveLength(1);
            expect(screen.findAllByType('Redirect' as never)).toHaveLength(0);
        } finally { await screen.unmount(); }
    });
    let locks: ReturnType<typeof installWebLockManagerMock>;
    beforeEach(() => {
        authState.isAuthenticated = true;
        replaceSpy.mockClear();
        runtimeFetchSpy.mockClear();
        vi.unstubAllGlobals();
        locks = installWebLockManagerMock();
        navState.listeners.clear();
        navState.pathname = '/';
        navState.params = {};
        navState.segments = [];
    });

    afterEach(() => { locks.restore(); });

    it('lets the signed-out desktop opening presenter mount without redirecting to welcome', async () => {
        authState.isAuthenticated = false;
        setNav('/desktop/opening', ['(app)', 'desktop', 'opening']);
        const screen = await renderGateScreen(<RootLayoutRedirectGate><div data-testid="opening-presenter" /></RootLayoutRedirectGate>);
        try {
            expect(screen.findAll(node => node.props['data-testid'] === 'opening-presenter')).toHaveLength(1);
            expect(screen.findAllByType('Redirect' as never)).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('preserves the explicit Home when redirecting a protected route to sign-in', async () => {
        authState.isAuthenticated = false;
        setNav('/settings', ['settings']);
        const serverUrl = 'https://selected-entry.example.test';
        vi.stubGlobal('window', { location: { href: `https://app.example.test/settings?server=${encodeURIComponent(serverUrl)}` } });
        const screen = await renderGateScreen(<RootLayoutRedirectGate><></></RootLayoutRedirectGate>);
        try {
            const redirect = new URL(screen.findByType('Redirect').props.href, 'https://app.example.test');
            expect(redirect.pathname).toBe('/');
            expect(redirect.searchParams.get('server')).toBe(serverUrl);
        }
        finally { await screen.unmount(); }
    });

    it('leaves sign-in to a terminal link in hand instead of returning to the scanner', async () => {
        authState.isAuthenticated = false;
        setNav('/scan/terminal', ['(app)', 'scan', 'terminal']);
        setPendingTerminalConnect({
            publicKeyB64Url: 'A'.repeat(43),
            serverUrl: getActiveServerSnapshot().serverUrl,
            serverIdentityId: 'srv_terminal_home',
            pairing: { secretB64Url: 'B'.repeat(43), createdAtMs: Date.now(), expiresAtMs: Date.now() + 60_000 },
        });
        const screen = await renderGateScreen(<RootLayoutRedirectGate><></></RootLayoutRedirectGate>);
        try {
            const redirect = new URL(screen.findByType('Redirect').props.href, 'https://app.example.test');
            expect(redirect.pathname).toBe('/');
            expect(redirect.searchParams.get('onboardingDestination')).toBeNull();
        } finally {
            clearPendingTerminalConnect();
            await screen.unmount();
        }
    });

    it('resumes a signed-out referral at Plans after sign-in', async () => {
        const code = '11111111-1111-4111-8111-111111111101';
        authState.isAuthenticated = false;
        setNav('/settings/plan', ['settings', 'plan'], { via: code, offer: 'unexpected' });
        const shell = <RootLayoutRedirectGate><></></RootLayoutRedirectGate>;
        const screen = await renderGateScreen(shell);
        try {
            const redirect = new URL(screen.findByType('Redirect').props.href, 'https://cloud.happier.dev');
            const destination = redirect.searchParams.get('onboardingDestination');
            expect(destination).not.toBeNull();
            authState.isAuthenticated = true;
            setNav('/', ['index'], { onboardingDestination: destination! });
            await screen.update(<InjectedAuthProvider credentials={{ token: 'e30.eyJzdWIiOiJhY2NvdW50LWEifQ.signature' }}>{shell}</InjectedAuthProvider>);
            await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledWith(`/settings/plan?via=${code}`));
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        { path: '/settings/machines/add', segments: ['settings', 'machines', 'add'], param: 'path', value: 'ssh' },
        { path: '/settings/machines/add', segments: ['settings', 'machines', 'add'], param: 'path', value: 'thisComputer' },
        { path: '/artifacts/doc-a', segments: ['artifacts', '[id]'], param: 'thread', value: 'passage-a' },
        { path: '/reviews/review-a', segments: ['reviews', '[id]'], param: 'thread', value: 'finding-a' },
    ])('resumes $path at the requested $value after sign-in', async ({ path, segments, param, value }) => {
        authState.isAuthenticated = false;
        setNav(path, ['(app)', ...segments], { [param]: value, offer: 'unexpected' });
        const shell = <RootLayoutRedirectGate><></></RootLayoutRedirectGate>;
        const screen = await renderGateScreen(shell);
        try {
            const redirect = new URL(screen.findByType('Redirect').props.href, 'https://cloud.happier.dev');
            const destination = redirect.searchParams.get('onboardingDestination');
            expect(destination).not.toBeNull();
            authState.isAuthenticated = true;
            setNav('/', ['index'], { onboardingDestination: destination! });
            await screen.update(<InjectedAuthProvider credentials={{ token: 'e30.eyJzdWIiOiJhY2NvdW50LWEifQ.signature' }}>{shell}</InjectedAuthProvider>);
            await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledWith(`${path}?${param}=${value}`));
        } finally {
            await screen.unmount();
        }
    });

    it('hands a Workflow from a public page through sign-in, without writing it into an address', async () => {
        const document = '{"kind":"happier.workflow"}';
        const link = new URL(buildWorkflowImportLink('https://app.example.test', document));
        authState.isAuthenticated = false;
        setNav('/workflows/new', ['(app)', 'workflows', 'new'], { importJson: 'link' });
        const stored = new Map<string, string>();
        vi.stubGlobal('sessionStorage', {
            getItem: (key: string) => stored.get(key) ?? null,
            setItem: (key: string, value: string) => { stored.set(key, value); },
            removeItem: (key: string) => { stored.delete(key); },
        });
        vi.stubGlobal('location', { pathname: link.pathname, search: link.search, hash: link.hash });
        const shell = <RootLayoutRedirectGate><></></RootLayoutRedirectGate>;
        const screen = await renderGateScreen(shell);
        try {
            const href: string = screen.findByType('Redirect').props.href;
            expect(href).not.toContain(link.hash.slice('#workflow='.length));
            vi.stubGlobal('location', { pathname: '/', search: '', hash: '' });
            authState.isAuthenticated = true;
            setNav('/', ['index'], { onboardingDestination: new URL(href, 'https://app.example.test').searchParams.get('onboardingDestination')! });
            await screen.update(<InjectedAuthProvider credentials={{ token: 'e30.eyJzdWIiOiJhY2NvdW50LWEifQ.signature' }}>{shell}</InjectedAuthProvider>);
            await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/workflows/new?importJson=link'));
            expect(takeWorkflowImportLink()).toBe(document);
            expect(takeWorkflowImportLink()).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('lets a newer Workflow link retire one whose sign-in was abandoned, so a reload cannot open the older one', async () => {
        const abandoned = '{"kind":"happier.workflow","name":"A"}';
        const opened = '{"kind":"happier.workflow","name":"B"}';
        const first = new URL(buildWorkflowImportLink('https://app.example.test', abandoned));
        const second = new URL(buildWorkflowImportLink('https://app.example.test', opened));
        authState.isAuthenticated = false;
        setNav('/workflows/new', ['(app)', 'workflows', 'new'], { importJson: 'link' });
        const stored = new Map<string, string>();
        vi.stubGlobal('sessionStorage', {
            getItem: (key: string) => stored.get(key) ?? null,
            setItem: (key: string, value: string) => { stored.set(key, value); },
            removeItem: (key: string) => { stored.delete(key); },
        });
        vi.stubGlobal('location', { pathname: first.pathname, search: first.search, hash: first.hash });
        const screen = await renderGateScreen(<RootLayoutRedirectGate><></></RootLayoutRedirectGate>);
        await screen.unmount();
        // The person abandons that sign-in, then opens a second link while signed in.
        const address = { pathname: second.pathname, search: second.search, hash: second.hash };
        vi.stubGlobal('location', address);
        vi.stubGlobal('history', { state: null, replaceState: (_state: unknown, _title: string, url: string) => {
            const next = new URL(url, 'https://app.example.test');
            Object.assign(address, { pathname: next.pathname, search: next.search, hash: next.hash });
        } });
        expect(takeWorkflowImportLink()).toBe(opened);
        // Reloading the second link's page keeps ?importJson=link but no longer carries a Workflow.
        expect(address.hash).toBe('');
        expect(takeWorkflowImportLink()).toBeNull();
    });

    it('does not re-render its children (Stack subtree) on a pathname/segments-only change', async () => {
        authState.isAuthenticated = true;
        setNav('/', ['index']);

        const shell: Counter = { n: 0 };
        const nav: Counter = { n: 0 };
        const stableChild = React.createElement(ShellProbe, { counter: shell });

        const screen = await renderGateScreen(
            React.createElement(
                React.Fragment,
                null,
                React.createElement(NavProbe, { counter: nav }),
                React.createElement(RootLayoutRedirectGate, null, stableChild),
            ),
        );

        try {
            expect(shell.n).toBe(1);
            const navBefore = nav.n;

            await act(async () => {
                setNav('/settings', ['(app)', 'settings']);
            });

            // The navigation consumer re-rendered (proving the route change propagated)…
            expect(nav.n).toBe(navBefore + 1);
            // …but the gate preserved its stable child element, so the Stack subtree did NOT re-render.
            expect(shell.n).toBe(1);
        } finally {
            await screen.unmount();
        }
    });

    it('does not mutate the active server when the gate mounts without a URL override', async () => {
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverProfiles');
        const before = getActiveServerSnapshot().serverId;
        const screen = await renderGateScreen(
            React.createElement(
                RootLayoutRedirectGate,
                null,
                React.createElement(React.Fragment, null),
            ),
        );

        try {
            expect(getActiveServerSnapshot().serverId).toBe(before);
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        { pathname: '/settings', segments: ['(app)', 'settings'] },
        { pathname: '/settings/plugins/happier.connected-accounts/accounts', segments: ['(app)', 'settings', 'plugins', '[pluginId]', '[pageId]'] },
        { pathname: '/plugins/happier.triage-board/board', segments: ['(app)', 'plugins', '[pluginId]', '[localId]'] },
    ])('redirects a signed-out cold deep link to sign-in rather than rendering a blank protected page ($pathname)', async ({ pathname, segments }) => {
        authState.isAuthenticated = false;
        setNav(pathname, segments);

        const shell: Counter = { n: 0 };
        const screen = await renderGateScreen(
            React.createElement(
                RootLayoutRedirectGate,
                null,
                React.createElement(ShellProbe, { counter: shell }),
            ),
        );

        try {
            expect(screen.findAllByType('Redirect' as never).length).toBe(1);
            expect(new URL(screen.findByType('Redirect').props.href, 'https://app.example.test').pathname).toBe('/');
            expect(shell.n).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps the redirected Home chooser and connection draft mounted after sign-out', async () => {
        authState.isAuthenticated = false;
        setNav('/server', ['(app)', 'server']);
        const screen = await renderGateScreen(
            <RootLayoutRedirectGate><div data-testid="home-connection-screen" /></RootLayoutRedirectGate>,
        );
        try {
            for (const [pathname, segments] of [
                ['/settings/server', ['(app)', 'settings', 'server']],
                ['/settings/server/add', ['(app)', 'settings', 'server', 'add']],
                ['/settings/server/saved-home', ['(app)', 'settings', 'server', '[homeId]']],
            ] as const) {
                await act(async () => setNav(pathname, [...segments]));
                expect(screen.findByTestId('home-connection-screen')).not.toBeNull();
                expect(screen.findAllByType('Redirect' as never)).toHaveLength(0);
            }
            await act(async () => setNav('/settings/account', ['(app)', 'settings', 'account']));
            expect(screen.findByTestId('home-connection-screen')).toBeNull();
            expect(screen.findAllByType('Redirect' as never)).toHaveLength(1);
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        ['index'],
        ['setup'],
        ['setup', 'index'],
        ['setup', 'wizard'],
        ['server'],
        ['settings', 'server'],
        ['settings', 'server', 'add'],
        ['settings', 'server', '[homeId]'],
        ['settings', 'server', 'device'],
        ['settings', 'server', 'groups', 'draft', 'new'],
        ['settings', 'server', 'groups', '[groupId]'],
        ['terminal'],
        ['terminal', 'connect'],
        ['account'],
        ['restore'],
        ['restore', 'lost-access'],
        ['restore', 'manual'],
        ['restore', 'show-qr'],
        ['oauth', '[provider]'],
        ['oauth', 'connected-account', 'callback'],
        ['oauth', 'mcp', 'callback'],
        ['homes', 'sign-in'],
        ['join', '[token]'],
        ['teams', '[teamId]', 'sign-in'],
        ['auth', 'email', 'verify', '[token]'],
        ['auth', 'password', 'reset', '[token]'],
        ['auth', 'password', 'recover'],
        ['share', '[token]'],
        ['preview-link', '[exposureId]'],
        ['desktop', 'activity-overlay'],
        ['desktop', 'capture'],
        ['desktop', 'capture-selection'],
    ].map(segments => ({ segments, pathname: segments[0] === 'index' ? '/' : `/${segments.join('/')}` })))('mounts a signed-out public route ($pathname)', async ({ pathname, segments }) => {
        authState.isAuthenticated = false;
        setNav(pathname, ['(app)', ...segments]);

        const shell: Counter = { n: 0 };
        const screen = await renderGateScreen(
            React.createElement(
                RootLayoutRedirectGate,
                null,
                React.createElement(ShellProbe, { counter: shell }),
            ),
        );

        try {
            expect(screen.findAllByType('Redirect' as never).length).toBe(0);
            expect(shell.n).toBe(1);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps a supplied unsaved Home URL out of the switch path when reachability fails', async () => {
        const { getActiveServerSnapshot, listServerProfiles } = await import('@/sync/domains/server/serverProfiles');
        vi.stubGlobal('window', {
            location: { href: 'https://app.example.test/session/new?server=https%3A%2F%2Funreachable.example.test' },
            history: { replaceState: vi.fn() },
        });
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        await upsertAndActivateServer({ serverUrl: 'https://saved.example.test', source: 'manual', scope: 'device' });
        const activeBefore = getActiveServerSnapshot().serverId;
        const screen = await renderGateScreen(
            <WebServerOverrideGate><RootLayoutRedirectGate><React.Fragment /></RootLayoutRedirectGate></WebServerOverrideGate>,
        );
        try {
            await vi.waitFor(() => expect(screen.findAllByTestId('home-unreachable').length).toBeGreaterThan(0));
            expect(runtimeFetchSpy).toHaveBeenCalledWith('https://unreachable.example.test/health', expect.any(Object));
            expect(listServerProfiles().some((profile) => profile.serverUrl === 'https://unreachable.example.test')).toBe(false);
            expect(getActiveServerSnapshot().serverId).toBe(activeBefore);
            expect(replaceSpy).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });

    it('adopts a supplied Directory-capable Home without replacing the selected sign-in service', async () => {
        const address = 'https://accounts.example.test';
        runtimeFetchSpy.mockImplementation(async (...args: unknown[]) => {
            const url = String(args[0]);
            return new Response(JSON.stringify(url.endsWith('/health') ? { status: 'ok' } : createSignInServiceFeaturesResponse(address)), {
                status: url.endsWith('/health') || url.endsWith('/v1/features') ? 200 : 404, headers: { 'content-type': 'application/json' },
            });
        });
        const profiles = await import('@/sync/domains/server/serverProfiles');
        vi.stubGlobal('window', {
            location: { href: `https://app.example.test/?server=${encodeURIComponent(address)}` },
            history: { replaceState: vi.fn() },
        });
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        await upsertAndActivateServer({ serverUrl: 'https://saved.example.test', source: 'manual', scope: 'device' });
        const beforeService = profiles.resolveSelectedAccountServiceEndpoint();
        const screen = await renderGateScreen(<WebServerOverrideGate><React.Fragment /></WebServerOverrideGate>);
        try {
            await vi.waitFor(() => expect(profiles.getActiveServerSnapshot().serverUrl).toBe(address));
            expect(profiles.resolveSelectedAccountServiceEndpoint()).toEqual(beforeService);
            expect(profiles.listServerProfiles().some((profile) => profile.serverUrl === address)).toBe(true);
            expect(replaceSpy).not.toHaveBeenCalledWith(expect.stringContaining('path=other_service'));
        } finally { await screen.unmount(); }
    });
});
