import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { KeyboardShortcutHandlers } from '@/keyboard';
import type { Settings } from '@/sync/domains/settings/settings';

const testState = vi.hoisted(() => ({
    routerPush: vi.fn(),
    modalShow: vi.fn(),
    keyboardHandlers: null as KeyboardShortcutHandlers | null,
    settings: {
        keyboardSingleKeyShortcutsEnabled: false,
        keyboardShortcutOverridesV1: {},
        keyboardShortcutDisabledCommandIdsV1: [],
    } as Partial<Settings>,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'web' } });
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        router: { push: testState.routerPush },
        segments: [],
    }).module;
});

vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({ logout: vi.fn(async () => {}) }),
}));

vi.mock('@/sync/domains/state/storage', async () => {
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    const { createStorageModuleStub, createStableStorageReader } = await import('@/dev/testkit/mocks/storage');
    const readSnapshot = createStableStorageReader(() => ({
        sessions: {},
        settings: {
            ...settingsDefaults,
            ...testState.settings,
        },
    }));
    const storage = Object.assign(
        ((selector?: (value: ReturnType<typeof readSnapshot>) => unknown) => {
            const snapshot = readSnapshot();
            return typeof selector === 'function' ? selector(snapshot) : snapshot;
        }),
        {
            getState: readSnapshot,
            getInitialState: readSnapshot,
            setState: () => undefined,
            subscribe: () => () => undefined,
            destroy: () => undefined,
        },
    );
    return createStorageModuleStub({ storage, useSetting: (key: keyof Settings) => readSnapshot().settings[key] });
});

vi.mock('@/hooks/session/useNavigateToSession', () => ({
    useNavigateToSession: () => vi.fn(),
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => false,
}));
vi.mock('@/hooks/server/useFeatureDecision', async () => {
    const { createServerFeatureDecisionMock } = await import('@/dev/testkit/mocks/serverFeatureDecisions');
    return createServerFeatureDecisionMock();
});

vi.mock('@/utils/platform/desktopHost', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/platform/desktopHost')>()),
    isDesktopHost: () => false,
    desktopHostKind: () => null,
}));

vi.mock('@/activity/adapters/desktop/runtime/desktopActivityOverlayBridge', () => ({
    resetDesktopActivityOverlayPosition: vi.fn(async () => {}),
}));

vi.mock('@/components/settings/pets/petSettingsCommandEvents', () => ({
    requestCodexPetRefresh: vi.fn(),
}));

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { show: testState.modalShow } }).module;
});

vi.mock('@/keyboard', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/keyboard')>();
    return {
        ...actual,
        KeyboardShortcutProvider: ({ children, handlers }: React.PropsWithChildren<{
            handlers: KeyboardShortcutHandlers;
        }>) => {
            testState.keyboardHandlers = handlers;
            return React.createElement('KeyboardShortcutProvider', null, children);
        },
    };
});

vi.mock('@/sync/ops/actions/defaultActionExecutor', () => ({
    createDefaultActionExecutor: () => ({
        execute: vi.fn(async () => ({ ok: true, result: {} })),
    }),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId', () => ({
    resolvePreferredServerIdForSessionId: () => null,
}));

// Runner transformation is not a user operation; the owner graph test covers cold imports.
await import('@/components/appShell/search/UniversalSearchModal');

describe('CommandPaletteProvider keyboard shortcuts', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        testState.keyboardHandlers = null;
        testState.modalShow.mockReset();
        testState.settings = {
            keyboardSingleKeyShortcutsEnabled: false,
            keyboardShortcutOverridesV1: {
                'settings.open': [{ binding: 'Alt+S' }],
                'session.new': [{ binding: 'Alt+N' }],
            },
            keyboardShortcutDisabledCommandIdsV1: [],
        };
    });

    afterEach(() => {
        standardCleanup();
    });

    it('routes configured settings and new-session shortcuts through root handlers', async () => {
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');

        await renderScreen(<CommandPaletteProvider><React.Fragment /></CommandPaletteProvider>);

        testState.keyboardHandlers?.['settings.open']?.();
        testState.keyboardHandlers?.['session.new']?.();

        expect(testState.routerPush).toHaveBeenCalledWith('/settings');
        expect(testState.routerPush).toHaveBeenCalledWith({
            pathname: '/new',
            params: {
                draftId: expect.any(String),
                draftOrigin: 'ordinary',
            },
        });
    });

    it('registers the arrangement switch only where the focused page follows an arrangement', async () => {
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');
        const { notifyShellColumnActionOwnersChanged, registerShellColumnActionOwner } = await import('@/sync/ops/actions/scopeActionFamily');
        // A phone's page: one column, no arrangement to switch.
        let owner = { present: true, visible: true, available: true, arrangementAvailable: false, setVisible: vi.fn() };
        const unregister = registerShellColumnActionOwner('main', () => owner);
        try {
            await renderScreen(<CommandPaletteProvider><React.Fragment /></CommandPaletteProvider>);
            expect(testState.keyboardHandlers?.['panes.arrangement.toggle']).toBeUndefined();

            await act(async () => { owner = { ...owner, arrangementAvailable: true }; notifyShellColumnActionOwnersChanged(); });
            expect(testState.keyboardHandlers?.['panes.arrangement.toggle']).toBeTypeOf('function');
        } finally { unregister(); }
    });

    it('claims no Escape layer while no open is pending, so a page below it keeps its own keys', async () => {
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');
        // The module registry is reset per test: read the stack the provider registered into.
        const { ESCAPE_LAYER_PRIORITIES, getMaxEscapeKeyBlockerPriority } = await import('@/keyboard/escape');
        await renderScreen(<CommandPaletteProvider><React.Fragment /></CommandPaletteProvider>);
        // The Inbox moves its selection only while nothing above a pane holds Escape (useInboxItemNavigation).
        expect(getMaxEscapeKeyBlockerPriority()).toBeLessThanOrEqual(ESCAPE_LAYER_PRIORITIES.pane);
    });

    it('opens the same Search surface in text-in-files scope through its keyboard command', async () => {
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');
        await renderScreen(<CommandPaletteProvider><React.Fragment /></CommandPaletteProvider>);
        await act(async () => { await testState.keyboardHandlers?.['search.textInFiles']?.(); });
        expect(testState.modalShow).toHaveBeenCalledWith(expect.objectContaining({
            props: expect.objectContaining({ initialSource: 'fileContent' }),
        }));
    });

    it('keeps Search and its command available when the retired palette setting is false', async () => {
        testState.settings = {
            ...testState.settings,
            ...{ commandPaletteEnabled: false },
        };
        const { useUniversalSearchRuntime } = await import('@/components/appShell/search/UniversalSearchRuntimeContext');
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');

        function OpenSearch(): React.ReactElement {
            const search = useUniversalSearchRuntime();
            return React.createElement('OpenSearch', { onPress: () => search.open('needle') });
        }

        const screen = await renderScreen(
            <CommandPaletteProvider><OpenSearch /></CommandPaletteProvider>,
        );
        await act(async () => { await screen.findByType('OpenSearch')?.props.onPress(); });

        expect(testState.keyboardHandlers?.['commandPalette.open']).toBeTypeOf('function');
        expect(testState.modalShow).toHaveBeenCalledWith(expect.objectContaining({
            props: expect.objectContaining({ initialQuery: 'needle' }),
            webPlacement: 'top',
        }));
    });
});
