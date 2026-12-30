import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { KeyboardShortcutHandlers } from '@/keyboard';
import type { Settings } from '@/sync/domains/settings/settings';

const testState = vi.hoisted(() => ({
    routerPush: vi.fn(),
    keyboardHandlers: null as KeyboardShortcutHandlers | null,
    sessions: {} as Record<string, unknown>,
    enabledFeatures: new Set<string>(['voice']),
    settings: {
        keyboardSingleKeyShortcutsEnabled: false,
        keyboardShortcutOverridesV1: {},
        keyboardShortcutDisabledCommandIdsV1: [],
    } as Partial<Settings>,
    loadedPresentation: undefined as Record<string, unknown> | undefined,
    settingsListeners: new Set<() => void>(),
    resolveSettingsLoad: null as ((value: Record<string, unknown>) => void) | null,
    loadSettingsCalls: 0,
    sessionDemandCalls: 0,
    sessionDemandReleases: 0,
}));

// Keep runner transformation outside the operation deadline.
await import('@/components/appShell/search/UniversalSearchModal');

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

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('@/components/settings/catalog/loadSettingsPagePresentation', () => ({
    readSettingsPagePresentation: () => testState.loadedPresentation,
    subscribeSettingsPagePresentation: (listener: () => void) => {
        testState.settingsListeners.add(listener);
        return () => { testState.settingsListeners.delete(listener); };
    },
    loadSettingsPagePresentation: () => {
        testState.loadSettingsCalls += 1;
        return new Promise<Record<string, unknown>>(resolve => {
            testState.resolveSettingsLoad = (value) => {
                testState.loadedPresentation = value;
                for (const listener of [...testState.settingsListeners]) listener();
                resolve(value);
            };
        });
    },
}));

vi.mock('./sessionCommands', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./sessionCommands')>();
    return {
        ...actual,
        setSessionCommandPalettePresented: vi.fn(() => {
            testState.sessionDemandCalls += 1;
            const release = Object.assign(() => {
                testState.sessionDemandReleases += 1;
            }, {
                setModalId: vi.fn(),
            });
            return release;
        }),
    };
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    const readSnapshot = () => ({
        sessions: testState.sessions,
        settings: {
            ...settingsDefaults,
            ...testState.settings,
        },
    });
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

vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({ logout: vi.fn(async () => {}) }),
}));

vi.mock('@/hooks/session/useNavigateToSession', () => ({
    useNavigateToSession: () => vi.fn(),
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string) => testState.enabledFeatures.has(featureId),
}));

vi.mock('@/hooks/server/useFeatureDecision', async () => {
    const { createServerFeatureDecisionMock } = await import('@/dev/testkit/mocks/serverFeatureDecisions');
    return createServerFeatureDecisionMock((featureId) => testState.enabledFeatures.has(featureId));
});

vi.mock('@/sync/ops/actions/defaultActionExecutor', () => ({
    createDefaultActionExecutor: () => ({
        execute: vi.fn(async () => ({ ok: true, result: {} })),
    }),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId', () => ({
    resolvePreferredServerIdForSessionId: () => null,
}));

vi.mock('@/utils/platform/desktopHost', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
    isDesktopHost: () => false,
}));

vi.mock('@/activity/adapters/desktop/runtime/desktopActivityOverlayBridge', () => ({
    resetDesktopActivityOverlayPosition: vi.fn(async () => {}),
}));

vi.mock('@/components/settings/pets/petSettingsCommandEvents', () => ({
    requestCodexPetRefresh: vi.fn(),
}));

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

describe('CommandPaletteProvider independent cold-open milestones', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        standardCleanup();
        testState.routerPush.mockClear();
        testState.keyboardHandlers = null;
        testState.sessions = {};
        testState.enabledFeatures = new Set(['voice']);
        testState.loadedPresentation = undefined;
        testState.settingsListeners.clear();
        testState.resolveSettingsLoad = null;
        testState.loadSettingsCalls = 0;
        testState.sessionDemandCalls = 0;
        testState.sessionDemandReleases = 0;
    });

    it('mounts the palette modal and starts Session command demand before optional Settings declarations settle, then inserts late commands cleanly', async () => {
        const { Modal } = await import('@/modal');
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');

        const screen = await renderScreen(<CommandPaletteProvider><React.Fragment /></CommandPaletteProvider>);
        try {
            let openPromise: unknown;
            await act(async () => {
                openPromise = testState.keyboardHandlers?.['commandPalette.open']?.();
                // Allow the UniversalSearchModal import to resolve while loadSettingsPagePresentation remains pending.
                await Promise.resolve();
                await Promise.resolve();
                await Promise.resolve();
            });

            // Settings declarations are still pending, yet the modal must already be shown and Session demand active.
            expect(testState.loadSettingsCalls).toBe(1);
            expect(testState.resolveSettingsLoad).not.toBeNull();
            expect(testState.sessionDemandCalls).toBe(1);
            expect(Modal.show).toHaveBeenCalledTimes(1);

            await act(async () => {
                await openPromise;
            });

            const updateCallsBeforeSettle = vi.mocked(Modal.update).mock.calls.length;

            // Now let the optional Settings page declarations settle; the open modal must receive updated commands.
            await act(async () => {
                testState.resolveSettingsLoad?.({ getSettingsPageDeclarations: () => [] });
                await Promise.resolve();
            });
            expect(vi.mocked(Modal.update).mock.calls.length).toBeGreaterThan(updateCallsBeforeSettle);

            // Closing the modal releases Session command demand.
            const showConfig = vi.mocked(Modal.show).mock.calls[0]?.[0] as { onRequestClose?: () => void } | undefined;
            await act(async () => {
                showConfig?.onRequestClose?.();
            });
            expect(testState.sessionDemandReleases).toBe(1);
        } finally {
            await screen.unmount();
        }
    });
});
