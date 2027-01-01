import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { act } from 'react-test-renderer';
import { flushHookEffects, standardCleanup } from '@/dev/testkit';
import { initializeRootLayoutRuntimeForTests, renderRootLayoutRoute, rootLayoutRouteElement, installRootLayoutRouteCommonModuleMocks } from './rootLayoutRouteTestHelpers';

type ReactActEnvironmentGlobal = typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
};
(globalThis as ReactActEnvironmentGlobal).IS_REACT_ACT_ENVIRONMENT = true;

const routeState = vi.hoisted(() => ({
    platform: 'web' as 'web' | 'ios',
    pathname: '/terminal/connect',
    segments: ['(app)', 'terminal', 'connect'],
}));

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

installRootLayoutRouteCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                get OS() { return routeState.platform; },
                select: <T,>(choices: { web?: T; default?: T }) => choices?.web ?? choices?.default,
            },
            AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            pathname: () => routeState.pathname,
            segments: () => routeState.segments,
            router: {
                push: vi.fn(),
                replace: vi.fn(),
                back: vi.fn(),
                setParams: vi.fn(),
            },
        }).module;
    },
});

await initializeRootLayoutRuntimeForTests();
const { ActivityBadgeRuntime } = await import('@/activity/badges/ActivityBadgeRuntime');
const { publishPresentationNotice, readPresentationNotices } = await import('@/components/sessions/presentation/presentationNotices');
const { AuthenticatedAppRuntimeMounts } = await import('@/components/appShell/runtime/AuthenticatedAppRuntimeMounts');

afterEach(() => {
    routeState.platform = 'web';
    routeState.pathname = '/terminal/connect';
    routeState.segments = ['(app)', 'terminal', 'connect'];
    vi.restoreAllMocks();
    standardCleanup();
});

async function renderRootLayout(credentials?: null) {
    const RootLayout = (await import('@/app/(app)/_layout')).default;
    const screen = await renderRootLayoutRoute(RootLayout, credentials);
    await flushHookEffects();
    return screen;
}

describe('RootLayout shell runtimes', () => {
    it('mounts the authenticated shell runtimes on an ordinary route', async () => {
        routeState.pathname = '/';
        routeState.segments = ['(app)'];
        const screen = await renderRootLayout();
        expect(screen.tree.root.findAllByType(AuthenticatedAppRuntimeMounts.type)).toHaveLength(1);
        expect(screen.tree.root.findAllByType(ActivityBadgeRuntime)).toHaveLength(1);
    });

    it('shows a notice to a person who is not signed in, such as a cancelled sign-in', async () => {
        routeState.pathname = '/';
        routeState.segments = ['(app)'];
        const screen = await renderRootLayout(null);
        await act(async () => {
            publishPresentationNotice({ key: 'oauth-return', severity: 'info', message: 'Sign-in was cancelled.' });
            await vi.dynamicImportSettled();
        });
        expect(screen.getTextContent()).toContain('Sign-in was cancelled.');
    });

    it('takes a notice the Account had open away when it signs out', async () => {
        routeState.pathname = '/';
        routeState.segments = ['(app)'];
        const screen = await renderRootLayout();
        await act(async () => {
            publishPresentationNotice({ key: 'kept', severity: 'info', message: 'Discarded notes.md', sticky: true });
            await vi.dynamicImportSettled();
        });
        expect(screen.getTextContent()).toContain('Discarded notes.md');
        const RootLayout = (await import('@/app/(app)/_layout')).default;
        await act(async () => { screen.tree.update(await rootLayoutRouteElement(RootLayout, null)); });
        await flushHookEffects();
        expect(readPresentationNotices()).toEqual([]);
    });

    it('settles an opted-out iPhone Shortcut before leaving the terminal route', async () => {
        routeState.platform = 'ios';
        const { redirectSystemPath } = await import('@/app/+native-intent');
        const { readNativeVoiceShortcut, resolveNativeVoiceShortcutUrl } = await import('@/voice/session/nativeVoiceShortcut');
        const { storage } = await import('@/sync/domains/state/storage');
        const before = storage.getState().localSettings;
        storage.setState({ localSettings: { ...before, voiceShortcutEnabled: false } });
        try {
            const screen = await renderRootLayout();
            await act(async () => {
                expect(redirectSystemPath({ path: resolveNativeVoiceShortcutUrl(), initial: false })).toBeNull();
                await vi.dynamicImportSettled();
            });
            await flushHookEffects();
            const settledOnTerminal = readNativeVoiceShortcut() === null;

            await act(async () => {
                storage.setState({ localSettings: { ...before, voiceShortcutEnabled: true } });
                routeState.pathname = '/';
                routeState.segments = ['(app)'];
                const RootLayout = (await import('@/app/(app)/_layout')).default;
                screen.tree.update(await rootLayoutRouteElement(RootLayout));
            });
            await flushHookEffects();
            expect(settledOnTerminal).toBe(true);
            expect(readNativeVoiceShortcut()).toBeNull();
        } finally {
            readNativeVoiceShortcut()?.finish();
            storage.setState({ localSettings: before });
        }
    });

    it('does not mount shell runtimes on plain web terminal-connect routes', async () => {
        const screen = await renderRootLayout();
        expect(screen.tree.root.findAllByType(AuthenticatedAppRuntimeMounts.type)).toHaveLength(0);
        expect(screen.tree.root.findAllByType(ActivityBadgeRuntime)).toHaveLength(0);
    });
});
