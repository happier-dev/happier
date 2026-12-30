import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installNavigationCommonModuleMocks } from '@/components/ui/navigation/navigationTestHelpers';
import type { SessionMobileSurface } from './sessionCockpitState';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const persistedStorage = vi.hoisted(() => new Map<string, string>());

vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) {
            return persistedStorage.get(key);
        }

        set(key: string, value: string) {
            persistedStorage.set(key, value);
        }

        delete(key: string) {
            persistedStorage.delete(key);
        }

        getAllKeys() {
            return [...persistedStorage.keys()];
        }

        clearAll() {
            persistedStorage.clear();
        }
    }

    return { MMKV };
});

installNavigationCommonModuleMocks({
    // The cockpit tree reaches far more typography styles than the navigation panel alone,
    // so keep the real constants rather than a narrow stub.
    typography: async () => await vi.importActual('@/constants/Typography'),
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            // Boundary stub for the RN list host: `any` mirrors the untyped mock-module shape.
            FlatList: ({ data, renderItem, keyExtractor, ...rest }: any) => React.createElement(
                'FlatList',
                rest,
                (data ?? []).map((item: any, index: number) => React.createElement(
                    React.Fragment,
                    { key: keyExtractor ? keyExtractor(item, index) : String(index) },
                    renderItem?.({ item, index }),
                )),
            ),
        });
    },
    storage: (importOriginal) => importOriginal(),
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => '/session/session-1/navigation' }).module;
});

vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));

vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

vi.mock('@/components/sessions/shell/SessionView', () => ({
    SessionView: (props: Record<string, unknown> & { contentOverride?: React.ReactNode }) => React.createElement(
        'SessionView',
        props,
        props.contentOverride ?? null,
    ),
}));

// Sibling cockpit surfaces are irrelevant here and pull very large module graphs.
vi.mock('@/components/sessions/panes/SessionDetailsPanel', () => ({
    SessionDetailsPanel: (props: Record<string, unknown>) => React.createElement('SessionDetailsPanel', props),
}));
vi.mock('@/components/sessions/panes/surfaces/SessionBrowseFilesSurface', () => ({
    SessionBrowseFilesSurface: (props: Record<string, unknown>) => React.createElement('SessionBrowseFilesSurface', props),
}));
vi.mock('@/components/sessions/panes/surfaces/SessionGitSurface', () => ({
    SessionGitSurface: (props: Record<string, unknown>) => React.createElement('SessionGitSurface', props),
}));
vi.mock('@/components/sessions/panes/surfaces/SessionTerminalSurface', () => ({
    SessionTerminalSurface: (props: Record<string, unknown>) => React.createElement('SessionTerminalSurface', props),
}));

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

const SESSION_ID = 'session-1';
const ENTRY_TEST_ID = `session-transcript-navigation-entry:${SESSION_ID}:user-turn:3`;

async function seedTranscript(): Promise<void> {
    const { storage } = await import('@/sync/domains/state/storage');
    const state = storage.getState();
    state.resetSessionMessages(SESSION_ID);
    state.applyMessages(SESSION_ID, [{
        id: 'm3',
        localId: null,
        seq: 3,
        createdAt: 3000,
        isSidechain: false,
        role: 'user',
        content: { type: 'text', text: 'Run the tests' },
    }]);
    state.applyMessagesLoaded(SESSION_ID);
}

/**
 * Mirrors the cockpit tab navigator: it owns the visible surface, so a switch really does
 * unmount the navigation surface the way it does on the phone.
 *
 * Built lazily: the module mocks above are only installed once this file's body has run,
 * so the cockpit tree must not be imported from the static import list.
 */
async function loadCockpitHarness(): Promise<React.ComponentType<Readonly<{ events: string[] }>>> {
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { SessionCockpitChromeRegistryProvider } = await import('./SessionCockpitChromeRegistry');
    const { SessionCockpitSurfaceNavigationProvider } = await import('./SessionCockpitSurfaceNavigation');
    const { SessionCockpitSurfaceScreen } = await import('./SessionCockpitSurfaceScreen');

    return function CockpitHarness(props: Readonly<{ events: string[] }>) {
        const [surface, setSurface] = React.useState<SessionMobileSurface>('navigation');
        const switchSurface = React.useCallback((next: SessionMobileSurface) => {
            props.events.push(`surface:${next}`);
            setSurface(next);
        }, [props.events]);

        return (
            <AppPaneProvider>
                <SessionCockpitChromeRegistryProvider>
                    <SessionCockpitSurfaceNavigationProvider value={{ switchSurface, returnToPreviousSurface: () => switchSurface('chat') }}>
                        <SessionCockpitSurfaceScreen
                            sessionId={SESSION_ID}
                            scopeId={`session:${SESSION_ID}`}
                            surface={surface}
                            terminalTabAvailable={false}
                        />
                    </SessionCockpitSurfaceNavigationProvider>
                </SessionCockpitChromeRegistryProvider>
            </AppPaneProvider>
        );
    };
}

describe('SessionCockpitSurfaceScreen navigation surface', () => {
    beforeEach(async () => {
        standardCleanup();
        persistedStorage.clear();
        await seedTranscript();
        const { transcriptNavigationPaneStore } = await import('@/components/sessions/transcript/navigation/transcriptNavigationPaneStore');
        transcriptNavigationPaneStore.set(SESSION_ID, null);
    });

    it('reveals the chat surface before the transcript jump runs', async () => {
        const { transcriptNavigationPaneStore } = await import('@/components/sessions/transcript/navigation/transcriptNavigationPaneStore');
        const events: string[] = [];
        const jumped: Array<{ id: string; seq: number | null }> = [];
        const onEntryPress = vi.fn((entry: { id: string; seq: number | null }) => {
            events.push('jump');
            jumped.push(entry);
            return { status: 'scrolled' as const };
        });

        const CockpitHarness = await loadCockpitHarness();
        const screen = await renderScreen(<CockpitHarness events={events} />);
        expect(screen.findByTestId('session-transcript-navigation-screen')).toBeTruthy();

        await screen.pressByTestIdAsync(ENTRY_TEST_ID);

        // The surface really switched, so the navigation screen is gone and the transcript
        // scene is the visible one before anything scrolls it.
        expect(events).toEqual(['surface:chat']);
        expect(screen.findByTestId('session-transcript-navigation-screen')).toBeNull();
        expect(onEntryPress).not.toHaveBeenCalled();

        // The revealed (un-frozen) transcript host republishes its jump handler.
        await act(async () => {
            transcriptNavigationPaneStore.set(SESSION_ID, {
                onEntryPress,
            });
        });
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });

        expect(onEntryPress).toHaveBeenCalledTimes(1);
        expect(jumped[0]).toMatchObject({ id: `${SESSION_ID}:user-turn:3`, seq: 3 });
        expect(events).toEqual(['surface:chat', 'jump']);
    });

    it('exits the navigation surface through the close affordance', async () => {
        const events: string[] = [];
        const CockpitHarness = await loadCockpitHarness();
        const screen = await renderScreen(<CockpitHarness events={events} />);

        await screen.pressByTestIdAsync('session-transcript-navigation-close');

        expect(events).toEqual(['surface:chat']);
        expect(screen.findByTestId('session-transcript-navigation-screen')).toBeNull();
    });
});
