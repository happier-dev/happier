import * as React from 'react';
import { act } from 'react-test-renderer';

import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createDeferred, createMachineFixture, createMachineMetadataFixture, createSessionFixture, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { collectUnexpectedRawTextNodes } from '@/dev/testkit/render/renderScreen';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { getStorage } from '@/sync/domains/state/storage';
import { setFocusedSessionId } from '@/sync/domains/session/sessionSurfaceVisibility';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { normalizeVoiceSettingsLocalDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { AppShellPluginUiProjectionValueProvider, type AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { createPluginUiTranslationRuntime, PluginUiTranslationRuntimeProvider } from '@/sync/domains/plugins/ui/i18n';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel, type PluginUiSurfacePlacementProjection,
    type PluginUiTranslationsProjection } from '@/sync/domains/plugins/ui/projection';
import { commitPreferredLanguage, getPreferredLanguage } from '@/text/preferredLanguage';

const nativeAppState = vi.hoisted(() => ({
    currentState: 'active' as string,
    platformOS: 'ios' as string,
    listeners: new Set<(state: string) => void>(),
    backListeners: new Set<() => boolean>(),
}));

const hostView = vi.hoisted(() => ({
    visibility: 'visible' as 'visible' | 'hidden',
    focused: true,
    listeners: new Set<() => void>(),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            get OS() {
                return nativeAppState.platformOS;
            },
        },
        AppState: {
            get currentState() {
                return nativeAppState.currentState;
            },
            addEventListener: (_event: string, listener: (state: string) => void) => {
                nativeAppState.listeners.add(listener);
                return { remove: () => nativeAppState.listeners.delete(listener) };
            },
        },
        BackHandler: {
            addEventListener: (_event: string, listener: () => boolean) => {
                nativeAppState.backListeners.add(listener);
                return { remove: () => nativeAppState.backListeners.delete(listener) };
            },
        },
    });
});

// These provider tests verify how the composer reacts to a lifecycle fact.
// The lifecycle fact itself is exercised through real browser/native
// boundaries in useHostActivelyViewed.test.tsx; this is not integration proof
// of that owner.
vi.mock('@/utils/runtime/useHostActivelyViewed', async (importOriginal) => {
    const ReactModule = await import('react');
    const readHostActivelyViewed = (): boolean => (
        nativeAppState.currentState === 'active'
        && hostView.visibility === 'visible'
        && hostView.focused
    );
    const subscribeToHostActivelyViewed = (listener: () => void): (() => void) => {
        hostView.listeners.add(listener);
        return () => {
            hostView.listeners.delete(listener);
        };
    };
    return {
        ...await importOriginal<typeof import('@/utils/runtime/useHostActivelyViewed')>(),
        readHostActivelyViewed,
        subscribeToHostActivelyViewed,
        useHostActivelyViewed: (): boolean => ReactModule.useSyncExternalStore(
            subscribeToHostActivelyViewed,
            readHostActivelyViewed,
            () => true,
        ),
    };
});

const providerState = vi.hoisted(() => ({
    routeParams: { id: 'session-a' } as Record<string, string | string[] | undefined>,
    routeSegments: ['(app)', 'session', '[id]'] as string[],
    visibleModalKind: null as string | null,
    focusedDetailsWorkspace: false,
    settingsTitle: null as string | null,
    pathname: '/',
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ params: () => providerState.routeParams,
        segments: () => providerState.routeSegments, pathname: () => providerState.pathname }).module;
});

vi.mock('@/modal/ModalProvider', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/modal/ModalProvider')>(),
    useVisibleModalKind: () => providerState.visibleModalKind,
}));

vi.mock('@/components/appShell/panes/AppPaneProvider', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/appShell/panes/AppPaneProvider')>(),
    // The provider reads one pane fact through the owner's selector form.
    useAppPaneContext: (select?: (value: unknown) => unknown) => (value => select ? select(value) : value)({
        getDriver: () => null,
        state: providerState.focusedDetailsWorkspace
            ? {
                activeScopeId: 'details',
                scopes: {
                    details: {
                        details: { isOpen: true, focusedGroupId: 'current' },
                    },
                },
            }
            : {
                activeScopeId: null,
                scopes: {},
            },
    }),
}));

type SettingsCatalogHooks = typeof import('@/components/settings/catalog/runtime/useResolvedSettingsPageIdentity');
let realSettingsCatalog: SettingsCatalogHooks | null = null;

vi.mock('@/components/settings/catalog/runtime/useResolvedSettingsPageIdentity', () => {
    const settingsTitleFixture = () => providerState.settingsTitle === null
        ? { activePageId: null, tree: [] }
        : {
            activePageId: 'voice' as const,
            tree: [{ id: 'voice' as const, title: providerState.settingsTitle, keywords: [] }],
        };
    return {
        useResolvedSettingsPageNavigation: () => realSettingsCatalog ? realSettingsCatalog.useResolvedSettingsPageNavigation() : settingsTitleFixture(),
    };
});

vi.mock('@/components/navigation/mobile/chrome/MainAppTabStateProvider', () => ({
    useMainAppTabState: () => ({ activeTab: null }),
}));

import {
    type CurrentUiContextMountedEnrichment,
    type CurrentUiContextMountedCommand,
} from './currentUiContextModel';
import {
    CurrentUiContextProvider,
    CurrentUiContextWorkspaceBoundary,
    type CurrentUiContextReader,
    useCurrentUiContextMountPublisher,
    useOptionalCurrentUiContextReader,
    usePublishCurrentUiContext,
} from './CurrentUiContextProvider';
import { useCurrentUiContextLocalCommands } from './CurrentUiContextCommands';
import { createCurrentUiContextVoiceToolPort } from './currentUiContextVoiceToolPort';
import { CurrentRouteLocationProvider } from '@/components/appShell/workspace/currentRouteLocation';


(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Keep cold transforms out of the phone journey's interaction budget. The
// real shell still mounts these entries through its normal lazy boundaries.
await Promise.all([
    import('@/components/sessions/sideChat/SideChatHost'),
    import('@/components/sessions/panes/SessionInPane'),
    import('@/components/sessions/sideChat/SideChatSwitcher'),
    import('@/components/sessions/sideChat/SideChatDraft'),
    import('@/components/sessions/new/NewSessionScreen'),
]);

let currentUiHome: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
let currentUiCredentials: AuthCredentials;

function applyVoicePrivacy(privacy: Partial<VoiceSettings['privacy']>): void {
    const state = getStorage().getState();
    state.applySettingsLocal(normalizeVoiceSettingsLocalDelta({
        voice: { ...state.settings.voice, privacy: { ...state.settings.voice.privacy, ...privacy } },
    }, state.settings));
}

function CurrentUiContextTestProvider(props: React.PropsWithChildren): React.ReactElement {
    return React.createElement(InjectedAuthProvider, { credentials: currentUiCredentials,
        children: React.createElement(CurrentUiContextProvider, null, props.children) });
}

function StrictCurrentUiContextTestProvider(props: React.PropsWithChildren): React.ReactElement {
    return React.createElement(
        React.StrictMode,
        null,
        React.createElement(CurrentUiContextTestProvider, null, props.children),
    );
}

function CurrentUiContextReaderProbe(props: Readonly<{
    onReader: (reader: CurrentUiContextReader | null) => void;
}>): null {
    props.onReader(useOptionalCurrentUiContextReader());
    return null;
}

function BuiltInCurrentUiContextSurface(props: Readonly<{
    enrichment: CurrentUiContextMountedEnrichment | null;
}>): null {
    usePublishCurrentUiContext(props.enrichment);
    return null;
}

function requireCurrentUiContextReader(reader: CurrentUiContextReader | null): CurrentUiContextReader {
    if (reader === null) throw new Error('Current UI context reader was not mounted');
    return reader;
}

function setNativeAppState(nextState: string): void {
    nativeAppState.currentState = nextState;
    for (const listener of [...nativeAppState.listeners]) {
        listener(nextState);
    }
    for (const listener of [...hostView.listeners]) {
        listener();
    }
}

function setDesktopHost(enabled: boolean): void {
    const globals = globalThis as Record<string, unknown>;
    if (enabled) {
        globals.__TAURI_INTERNALS__ = { invoke: () => undefined };
    } else {
        delete globals.__TAURI_INTERNALS__;
    }
}

function setHostVisibility(visibility: 'visible' | 'hidden'): void {
    hostView.visibility = visibility;
    for (const listener of [...hostView.listeners]) {
        listener();
    }
}

afterAll(() => {
    hostView.listeners.clear();
    nativeAppState.listeners.clear();
});

beforeEach(async () => {
    nativeAppState.currentState = 'active';
    nativeAppState.platformOS = 'ios';
    hostView.visibility = 'visible';
    hostView.focused = true;
    setDesktopHost(false);
    providerState.routeParams = { id: 'session-a' };
    providerState.routeSegments = ['(app)', 'session', '[id]'];
    providerState.visibleModalKind = null;
    providerState.focusedDetailsWorkspace = false;
    providerState.settingsTitle = null;
    providerState.pathname = '/';
    realSettingsCatalog = null;
    currentUiHome = await serveActionHomes({ homes: [{ key: 'context',
        serverUrl: 'https://current-ui-context.test', accountId: 'context-account', currentAccount: true }],
        route: request => request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined });
    const credentials = await TokenStorage.getCredentialsForServerUrl(currentUiHome.homes.context!.serverUrl);
    if (!credentials) throw new Error('Current UI context Home credentials unavailable');
    currentUiCredentials = credentials;
    setFocusedSessionId('session-b', currentUiHome.homes.context!.id);
});

afterEach(async () => {
    standardCleanup();
    nativeAppState.currentState = 'active';
    nativeAppState.platformOS = 'ios';
    hostView.visibility = 'visible';
    hostView.focused = true;
    setDesktopHost(false);
    setHostVisibility('visible');
    await currentUiHome?.dispose();
    currentUiHome = undefined;
});

describe('CurrentUiContextProvider', () => {
    it('publishes selected typed identities privately and withdraws them with their focused mount', async () => {
        const hook = await renderHook(() => ({ publisher: useCurrentUiContextMountPublisher(), reader: useOptionalCurrentUiContextReader() }),
            { wrapper: CurrentUiContextTestProvider });
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        const publication = hook.getCurrent().publisher!.createMount();
        const selectedActionTargets = [{ kind: 'machine' as const, id: 'machine-a', serverId: 'home-a', label: 'Build machine' }];
        try {
            await act(async () => { publication.publish({ selectedActionTargets }); });
            expect(reader.readSelectedActionTargets?.()).toBe(selectedActionTargets);
            expect(reader.readCurrentUiContext()).not.toHaveProperty('selectedActionTargets');
            await act(async () => { publication.clear(); });
            expect(reader.readSelectedActionTargets?.()).toEqual([]);
        } finally { publication.dispose(); await hook.unmount(); }
    });

    it('reuses the committed descriptor projection while resolving commands from one publication', async () => {
        const hook = await renderHook(() => ({ publisher: useCurrentUiContextMountPublisher(), reader: useOptionalCurrentUiContextReader() }),
            { wrapper: CurrentUiContextTestProvider });
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        const publication = hook.getCurrent().publisher!.createMount();
        const commands = Array.from({ length: 128 }, (_, index) => ({ title: `Filter ${index}`,
            command: { kind: 'hostLocal' as const, invoke: () => ({ ok: true as const }) } }));
        try {
            await act(async () => { publication.publish({ entity: { kind: 'usage_summary', label: 'Usage' }, commands }); });
            const admitted = reader.readCurrentUiContext()!;
            for (const descriptor of admitted.commands) {
                expect(reader.resolveCurrentUiCommand(descriptor.id)?.command).toBe(commands.find(command => command.title === descriptor.title)!.command);
            }
            expect(reader.readCurrentUiContext()).toBe(admitted);
            // Withdrawal takes effect before React commits its next projection.
            await act(async () => {
                publication.clear();
                expect(reader.readCurrentUiContext()!.commands).toEqual([]);
                expect(reader.resolveCurrentUiCommand(admitted.commands[0]!.id)).toBeNull();
            });
        } finally { await hook.unmount(); }
    });

    it.each([false, true])('matches a reordered publication in proportion to its commands (same title: %s)', async (sameTitle) => {
        const hook = await renderHook(() => ({ publisher: useCurrentUiContextMountPublisher(), reader: useOptionalCurrentUiContextReader() }),
            { wrapper: CurrentUiContextTestProvider });
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        const publication = hook.getCurrent().publisher!.createMount();
        const refreshCost = async (count: number) => {
            const commands = Array.from({ length: count }, (_, index) => ({
                title: sameTitle ? 'Run' : `Filter ${index}`,
                command: { kind: 'hostLocal' as const, invoke: () => ({ ok: true as const }) },
            }));
            const publish = (entries: typeof commands) => publication.publish({ entity: { kind: 'usage_summary', label: 'Usage' }, commands: entries });
            await act(async () => { publish(commands); });
            const addresses = reader.readCurrentUiContext()!.commands.map(command => command.id);
            // Count actual candidate-membership probes through the native Set;
            // retained candidates short-circuit before reading their titles.
            const probes = vi.spyOn(Set.prototype, 'has');
            let cost: number;
            try {
                await act(async () => { publish([...commands].reverse()); });
                cost = probes.mock.calls.length;
            } finally { probes.mockRestore(); }
            expect(reader.readCurrentUiContext()!.commands.map(command => command.id)).toEqual(addresses.reverse());
            return cost;
        };
        try {
            const small = await refreshCost(128);
            const large = await refreshCost(256);
            expect(large, 'doubling commands doubles publication matching work').toBeLessThanOrEqual(small * 2);
        } finally { await hook.unmount(); }
    });

    it('retains unchanged author commands across refresh, reorder and sibling changes, retiring only changed meanings', async () => {
        const hook = await renderHook(() => ({ publisher: useCurrentUiContextMountPublisher(), reader: useOptionalCurrentUiContextReader() }),
            { wrapper: CurrentUiContextTestProvider });
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        const publication = hook.getCurrent().publisher!.createMount();
        const publish = async (issue: number, sibling = true) => {
            await act(async () => { publication.publish({
                entity: { kind: 'issue', label: 'Issue A' },
                detail: { refresh: issue },
                commands: [
                    ...(sibling ? [{ title: 'Open related', command: { kind: 'openSurface' as const,
                        destination: { pluginId: 'triage', localId: 'issues' }, input: { issueNumber: issue } } }] : []),
                    { title: 'File update', command: { kind: 'executeAction',
                        action: { pluginId: 'triage', localId: 'file-remote-update' }, input: { issueNumber: 1 } } },
                ],
            }); });
        };
        await publish(2);
        const original = reader.readCurrentUiContext()!.commands;
        const related = reader.resolveCurrentUiCommand(original[0]!.id)!;
        const update = reader.resolveCurrentUiCommand(original[1]!.id)!;
        await publish(2);
        expect(reader.readCurrentUiContext()!.commands).toEqual(original);
        expect(related.retirementSignal.aborted).toBe(false);
        expect(update.retirementSignal.aborted).toBe(false);
        await publish(3);
        expect(related.retirementSignal.aborted).toBe(true);
        expect(reader.resolveCurrentUiCommand(related.id)).toBeNull();
        expect(reader.resolveCurrentUiCommand(update.id)?.command).toEqual(update.command);
        expect(update.retirementSignal.aborted).toBe(false);
        await publish(3, false);
        expect(reader.readCurrentUiContext()!.commands.map(command => command.id)).toEqual([update.id]);
        await hook.unmount();
        expect(update.retirementSignal.aborted).toBe(true);
    });

    it('retains the exact host-local command across descriptive entity changes while retiring replaced author commands', async () => {
        const hook = await renderHook(() => ({ publisher: useCurrentUiContextMountPublisher(), reader: useOptionalCurrentUiContextReader() }),
            { wrapper: CurrentUiContextTestProvider });
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        const publication = hook.getCurrent().publisher!.createMount();
        const local: CurrentUiContextMountedCommand = { kind: 'hostLocal', invoke: () => ({ ok: true as const }) };
        const author = { kind: 'executeAction' as const, action: { pluginId: 'triage', localId: 'file-remote-update' } };
        const publish = (summary: string) => publication.publish({ entity: { kind: 'usage_summary', label: 'Usage', summary },
            commands: [{ title: 'Today', command: local }, { title: 'File update', command: author }] });
        await act(async () => { publish('Last 7 days'); });
        const [localDescriptor, authorDescriptor] = reader.readCurrentUiContext()!.commands;
        const localSignal = reader.resolveCurrentUiCommand(localDescriptor!.id)!.retirementSignal;
        const authorSignal = reader.resolveCurrentUiCommand(authorDescriptor!.id)!.retirementSignal;
        await act(async () => { publish('Today'); });
        expect(reader.readCurrentUiContext()!.entity?.summary).toBe('Today');
        expect(reader.readCurrentUiContext()!.commands[0]!.id).toBe(localDescriptor!.id);
        expect(localSignal.aborted).toBe(false);
        expect(authorSignal.aborted).toBe(true);
        expect(reader.resolveCurrentUiCommand(authorDescriptor!.id)).toBeNull();
        await hook.unmount();
        expect(localSignal.aborted).toBe(true);
    });

    it('executes a private mounted host command and refuses its retired descriptor', async () => {
        const hook = await renderHook(() => ({
            publisher: useCurrentUiContextMountPublisher(),
            reader: useOptionalCurrentUiContextReader(),
        }), { wrapper: CurrentUiContextTestProvider });
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        const publication = hook.getCurrent().publisher!.createMount();
        let selectedPeriod = '7days';
        const enrichment: CurrentUiContextMountedEnrichment = {
            entity: { kind: 'usage_summary', label: 'Usage' },
            commands: [{ title: 'Today', command: { kind: 'hostLocal', invoke: ({ signal }) => {
                if (signal.aborted) return { ok: false, code: 'stale_surface' };
                selectedPeriod = 'today';
                return { ok: true, result: { period: selectedPeriod } };
            } } }],
        };
        await act(async () => { publication.publish(enrichment); });
        const port = createCurrentUiContextVoiceToolPort({ reader, readProjection: () => null, readNavigationBinding: () => null });
        const commandId = reader.readCurrentUiContext()!.commands[0]!.id;
        expect(JSON.stringify(reader.readCurrentUiContext())).not.toContain('hostLocal');
        const cancelled = new AbortController();
        cancelled.abort();
        await expect(port.invokeCurrentUiCommand!({ commandId, signal: cancelled.signal })).resolves.toEqual({ ok: false, code: 'unavailable' });
        expect(selectedPeriod).toBe('7days');
        await expect(port.invokeCurrentUiCommand!({ commandId })).resolves.toEqual({ ok: true, result: { period: 'today' } });
        expect(selectedPeriod).toBe('today');
        await act(async () => { publication.publish({ ...enrichment, commands: [] }); });
        selectedPeriod = '7days';
        await expect(port.invokeCurrentUiCommand!({ commandId })).resolves.toEqual({ ok: false, code: 'unavailable', errorCode: 'unsupported_action' });
        expect(selectedPeriod).toBe('7days');
        await hook.unmount();
    });

    it('refuses an old opaque command after provider unmount and remount without invoking the replacement', async () => {
        const readPorts = () => ({
            publisher: useCurrentUiContextMountPublisher(),
            reader: useOptionalCurrentUiContextReader(),
        });
        const original = await renderHook(readPorts, { wrapper: CurrentUiContextTestProvider });
        const originalReader = requireCurrentUiContextReader(original.getCurrent().reader);
        const originalPublication = original.getCurrent().publisher!.createMount();
        let selectedPeriod = '7days';
        await act(async () => {
            originalPublication.publish({ commands: [{ title: 'Today', command: {
                kind: 'hostLocal', invoke: () => {
                    selectedPeriod = 'today';
                    return { ok: true, result: { period: selectedPeriod } };
                },
            } }] });
        });
        const oldCommandId = originalReader.readCurrentUiContext()!.commands[0]!.id;
        const oldRetirement = originalReader.resolveCurrentUiCommand(oldCommandId)!.retirementSignal;
        await original.unmount();
        expect(oldRetirement.aborted).toBe(true);

        const replacement = await renderHook(readPorts, { wrapper: CurrentUiContextTestProvider });
        try {
            const reader = requireCurrentUiContextReader(replacement.getCurrent().reader);
            const publication = replacement.getCurrent().publisher!.createMount();
            await act(async () => {
                publication.publish({ commands: [{ title: 'This month', command: {
                    kind: 'hostLocal', invoke: () => {
                        selectedPeriod = 'month';
                        return { ok: true, result: { period: selectedPeriod } };
                    },
                } }] });
            });
            const port = createCurrentUiContextVoiceToolPort({ reader, readProjection: () => null, readNavigationBinding: () => null });
            await expect(port.invokeCurrentUiCommand!({ commandId: oldCommandId })).resolves.toEqual({ ok: false, code: 'unavailable', errorCode: 'unsupported_action' });
            expect(selectedPeriod).toBe('7days');
            expect(reader.resolveCurrentUiCommand(oldCommandId)).toBeNull();

            const currentCommandId = reader.readCurrentUiContext()!.commands[0]!.id;
            await expect(port.invokeCurrentUiCommand!({ commandId: currentCommandId })).resolves.toEqual({ ok: true, result: { period: 'month' } });
            expect(selectedPeriod).toBe('month');
        } finally {
            await replacement.unmount();
        }
    });

    it('aborts an in-flight private host command when its exact mount retires', async () => {
        const hook = await renderHook(() => ({ publisher: useCurrentUiContextMountPublisher(), reader: useOptionalCurrentUiContextReader() }),
            { wrapper: CurrentUiContextTestProvider });
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        const publication = hook.getCurrent().publisher!.createMount();
        let release!: () => void;
        const held = new Promise<void>((resolve) => { release = resolve; });
        let changed = false;
        const invocationState: { signal: AbortSignal | null } = { signal: null };
        await act(async () => { publication.publish({ commands: [{ title: 'Select view', command: { kind: 'hostLocal', invoke: async ({ signal }) => {
            invocationState.signal = signal;
            await held;
            if (signal.aborted) return { ok: false, code: 'stale_surface' };
            changed = true;
            return { ok: true };
        } } }] }); });
        const port = createCurrentUiContextVoiceToolPort({ reader, readProjection: () => null, readNavigationBinding: () => null });
        const commandId = reader.readCurrentUiContext()!.commands[0]!.id;
        const invocation = port.invokeCurrentUiCommand!({ commandId });
        await act(async () => { publication.dispose(); });
        expect(invocationState.signal?.aborted).toBe(true);
        release();
        await expect(invocation).resolves.toEqual({ ok: false, code: 'stale_surface' });
        expect(changed).toBe(false);
        await hook.unmount();
    });

    it('preserves a known host-local success when its own update replaces the command', async () => {
        const hook = await renderHook(() => ({ publisher: useCurrentUiContextMountPublisher(), reader: useOptionalCurrentUiContextReader() }),
            { wrapper: CurrentUiContextTestProvider });
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        const publication = hook.getCurrent().publisher!.createMount();
        let selectedPeriod = '7days';
        await act(async () => { publication.publish({ commands: [{ title: 'Today', command: { kind: 'hostLocal', invoke: () => {
            selectedPeriod = 'today';
            publication.publish({ commands: [] });
            return { ok: true, result: { period: selectedPeriod } };
        } } }] }); });
        const port = createCurrentUiContextVoiceToolPort({ reader, readProjection: () => null, readNavigationBinding: () => null });
        const commandId = reader.readCurrentUiContext()!.commands[0]!.id;
        await act(async () => {
            await expect(port.invokeCurrentUiCommand!({ commandId })).resolves.toEqual({ ok: true, result: { period: 'today' } });
        });
        expect(selectedPeriod).toBe('today');
        expect(reader.resolveCurrentUiCommand(commandId)).toBeNull();
        await hook.unmount();
    });

    it('retains a Tauri record when the provider lifecycle seam withdraws hidden reads, then retires it on unmount', async () => {
        setDesktopHost(true);
        setHostVisibility('visible');
        const hook = await renderHook(() => ({
            publisher: useCurrentUiContextMountPublisher(),
            reader: useOptionalCurrentUiContextReader(),
        }), {
            wrapper: CurrentUiContextTestProvider,
        });
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        const publisher = hook.getCurrent().publisher;
        expect(publisher).not.toBeNull();
        const publication = publisher!.createMount();
        await act(async () => {
            expect(publication.publish({
                entity: { kind: 'issue', label: 'Issue A' },
                commands: [{
                    title: 'Open B',
                    command: {
                        kind: 'openSurface',
                        destination: { pluginId: 'triage', localId: 'issues' },
                        input: { issueNumber: 2 },
                    },
                }],
            })).toBe(true);
        });
        const retiredCommandId = reader.readCurrentUiContext()?.commands[0]?.id ?? '';
        expect(retiredCommandId).not.toBe('');
        const retainedSignal = reader.resolveCurrentUiCommand(retiredCommandId)?.retirementSignal;
        expect(retainedSignal).toBeInstanceOf(AbortSignal);
        expect(retainedSignal?.aborted).toBe(false);
        const port = createCurrentUiContextVoiceToolPort({
            reader,
            readProjection: () => null,
            readNavigationBinding: () => null,
        });
        await act(async () => {
            setHostVisibility('hidden');
        });
        expect(reader.readCurrentUiContext()).toBeNull();
        expect(reader.resolveCurrentUiCommand(retiredCommandId)).toBeNull();
        await expect(port.invokeCurrentUiCommand?.({ commandId: retiredCommandId })).resolves.toEqual({
            ok: false,
            code: 'unavailable',
        });

        await act(async () => {
            setHostVisibility('visible');
        });
        // Refocus only re-enables the reader. The existing mount record has
        // not republished, so its exact descriptor and opaque command ID must
        // be restored without publisher churn.
        expect(reader.readCurrentUiContext()?.entity).toEqual({ kind: 'issue', label: 'Issue A' });
        expect(reader.readCurrentUiContext()?.commands.map((entry) => entry.id)).toEqual([retiredCommandId]);
        expect(reader.resolveCurrentUiCommand(retiredCommandId)).not.toBeNull();
        expect(retainedSignal?.aborted).toBe(false);

        await hook.unmount();
        expect(retainedSignal?.aborted).toBe(true);
        expect(reader.readCurrentUiContext()).toBeNull();
        expect(reader.resolveCurrentUiCommand(retiredCommandId)).toBeNull();
    });

    it('retires an imperative native mount record instead of resurrecting its command on foreground', async () => {
        const hook = await renderHook(() => ({
            publisher: useCurrentUiContextMountPublisher(),
            reader: useOptionalCurrentUiContextReader(),
        }), {
            wrapper: CurrentUiContextTestProvider,
        });
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        const publisher = hook.getCurrent().publisher;
        expect(publisher).not.toBeNull();
        const publication = publisher!.createMount();
        await act(async () => {
            expect(publication.publish({
                entity: { kind: 'issue', label: 'Issue A' },
                commands: [{
                    title: 'Open B',
                    command: {
                        kind: 'openSurface',
                        destination: { pluginId: 'triage', localId: 'issues' },
                        input: { issueNumber: 2 },
                    },
                }],
            })).toBe(true);
        });
        const commandId = reader.readCurrentUiContext()?.commands[0]?.id ?? '';
        const retirementSignal = reader.resolveCurrentUiCommand(commandId)?.retirementSignal;
        expect(commandId).not.toBe('');
        expect(retirementSignal?.aborted).toBe(false);

        await act(async () => {
            setNativeAppState('background');
        });
        expect(retirementSignal?.aborted).toBe(true);
        expect(reader.resolveCurrentUiCommand(commandId)).toBeNull();

        await act(async () => {
            setNativeAppState('active');
        });
        expect(reader.readCurrentUiContext()?.entity).toBeUndefined();
        expect(reader.resolveCurrentUiCommand(commandId)).toBeNull();
        await hook.unmount();
    });

    it('restores web current UI when the provider lifecycle seam reports active again', async () => {
        nativeAppState.platformOS = 'web';
        setHostVisibility('visible');
        const hook = await renderHook(() => ({
            publisher: useCurrentUiContextMountPublisher(),
            reader: useOptionalCurrentUiContextReader(),
        }), {
            wrapper: CurrentUiContextTestProvider,
        });
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        const publisher = hook.getCurrent().publisher;
        expect(publisher).not.toBeNull();
        const publication = publisher!.createMount();
        await act(async () => {
            expect(publication.publish({
                entity: { kind: 'issue', label: 'Issue A' },
                commands: [{
                    title: 'Open B',
                    command: {
                        kind: 'openSurface',
                        destination: { pluginId: 'triage', localId: 'issues' },
                        input: { issueNumber: 2 },
                    },
                }],
            })).toBe(true);
        });
        const commandId = reader.readCurrentUiContext()?.commands[0]?.id ?? '';
        await act(async () => {
            setHostVisibility('hidden');
        });
        expect(reader.readCurrentUiContext()).toBeNull();
        expect(reader.resolveCurrentUiCommand(commandId)).toBeNull();

        await act(async () => {
            setHostVisibility('visible');
        });
        expect(reader.readCurrentUiContext()?.entity).toEqual({ kind: 'issue', label: 'Issue A' });
        expect(reader.resolveCurrentUiCommand(commandId)).not.toBeNull();
    });

    it('withdraws and restores web reads across a hide by notifying readers, without rendering the provider', async () => {
        nativeAppState.platformOS = 'web';
        setHostVisibility('visible');
        let commits = 0;
        let reader: CurrentUiContextReader | null = null;
        await renderScreen(React.createElement(React.Profiler, { id: 'provider', onRender: () => { commits += 1; } },
            React.createElement(CurrentUiContextTestProvider, null,
                React.createElement(CurrentUiContextReaderProbe, { onReader: (next) => { reader = next; } }))));
        const current = requireCurrentUiContextReader(reader);
        const reads: Array<boolean> = [];
        current.subscribe(() => { reads.push(current.readCurrentUiContext() !== null); });
        commits = 0;
        await act(async () => { setHostVisibility('hidden'); });
        await act(async () => { setHostVisibility('visible'); });
        expect(reads).toEqual([false, true]);
        expect(commits).toBe(0);
    });

    it('provides VoiceSessionRuntime its non-null reader through the AppShell provider wiring', async () => {
        nativeAppState.platformOS = 'web';
        applyVoicePrivacy({ currentUiContextMode: 'on_demand' });
        const { VoiceSessionRuntime } = await import('@/voice/session/VoiceSessionRuntime');
        const { getCurrentBundledConversationRuntimeHost } = await import('@/voice/registry/bundledConversationRuntimeHost');
        let reader: CurrentUiContextReader | null = null;
        await renderScreen(React.createElement(CurrentUiContextTestProvider, null,
            React.createElement(CurrentUiContextReaderProbe, { onReader: next => { reader = next; } }),
            React.createElement(BuiltInCurrentUiContextSurface, { enrichment: {
                entity: { kind: 'usage_summary', label: 'Usage' },
                commands: [{ title: 'Refresh', command: { kind: 'hostLocal', invoke: () => ({ ok: true as const }) } }],
            } }),
            React.createElement(VoiceSessionRuntime)));
        const current = requireCurrentUiContextReader(reader);
        const snapshot = current.readCurrentUiContext();
        expect(snapshot).not.toBeNull();
        const host = getCurrentBundledConversationRuntimeHost();
        expect(host).not.toBeNull();
        const readToolName = getActionSpec('ui.current_context.read').bindings?.voiceClientToolName;
        const readTool = host!.getRealtimeClientToolDefinitions({ exposure: 'current_ui_only' })
            .find(tool => tool.name === readToolName);
        expect(readTool).toBeDefined();
        expect(await readTool!.execute({})).toEqual(snapshot);
    });

    it('lets a reader observe the current snapshot without granting a stale focused Session route', async () => {
        const hook = await renderHook(() => useOptionalCurrentUiContextReader(), {
            wrapper: CurrentUiContextTestProvider,
        });

        expect(hook.getCurrent()?.readCurrentUiContext()?.navigation.area).toBe('app');
        expect(hook.getCurrent()?.readCurrentSessionId?.()).toBeNull();

        await act(async () => { setFocusedSessionId('session-a', currentUiHome!.homes.context!.id); });
        await hook.rerender();
        expect(hook.getCurrent()?.readCurrentUiContext()?.navigation.area).toBe('session');
        expect(hook.getCurrent()?.readCurrentSessionId?.()).toBe('session-a');
        expect(JSON.stringify(hook.getCurrent()?.readCurrentUiContext())).not.toContain('session-a');

        providerState.visibleModalKind = 'confirm';
        await hook.rerender();
        expect(hook.getCurrent()?.readCurrentUiContext()?.navigation).toMatchObject({
            area: 'modal',
            presentation: 'modal',
            screen: 'confirm',
        });
        providerState.routeParams = { id: 'session-b' };
        await act(async () => { setFocusedSessionId('session-b', currentUiHome!.homes.context!.id); });
        await hook.rerender();
        expect(hook.getCurrent()?.readCurrentSessionId?.()).toBe('session-b');
        const retainedReader = hook.getCurrent();
        await hook.unmount();
        expect(retainedReader?.readCurrentSessionId?.()).toBeNull();
    });

    it('follows the workspace URL to the switched Session while Expo still mirrors the previous one', async () => {
        // Expo's mirror keeps /session/session-a; the workspace switched the same route pattern to session-b.
        setFocusedSessionId('session-b', currentUiHome!.homes.context!.id);
        providerState.routeParams = { id: 'session-a' };
        const location = { pathname: '/session/session-b', params: { id: 'session-b' } };
        const hook = await renderHook(() => useOptionalCurrentUiContextReader(), {
            wrapper: (props: React.PropsWithChildren) => React.createElement(CurrentRouteLocationProvider, { value: location },
                React.createElement(CurrentUiContextTestProvider, null, props.children)),
        });

        expect(hook.getCurrent()?.readCurrentSessionId?.()).toBe('session-b');
    });

    it('reads copy only for the Plugin page that names the current route', async () => {
        const previousLanguage = getPreferredLanguage();
        onTestFinished(() => commitPreferredLanguage(previousLanguage));
        commitPreferredLanguage('en');
        const plugins = ['acme.review', 'acme.deploy'];
        const projection: PluginUiProjectionModel = {
            ...EMPTY_PLUGIN_UI_PROJECTION,
            surfacePlacementsById: Object.fromEntries(plugins.map(pluginId => {
                const binding = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: 'inspect',
                    rendererId: 'main', container: 'appPage', target: { kind: 'app' } });
                if (!binding) throw new Error('Invalid Plugin page fixture');
                return [pluginId, { id: pluginId, pluginId, contributionKind: 'surfacePlacement', descriptorId: 'inspect',
                    target: binding.target, binding, renderer: { kind: 'reactNative', contributionId: 'main' }, headerActions: [],
                    display: { titleKey: 'inspect.title', developerFallback: 'Inspect' },
                    availability: { state: 'available', reason: 'available', diagnostics: [] } } satisfies PluginUiSurfacePlacementProjection];
            })),
            translationsByPluginId: Object.fromEntries(plugins.map(pluginId => [pluginId, {
                id: `translations:${pluginId}`, pluginId, contributionKind: 'translations',
                locales: ['en'], resourceIdsByLocale: { en: 'copy-en' },
            } satisfies PluginUiTranslationsProjection])),
        };
        const readResourceBytes = vi.fn(async (_projection: PluginUiProjectionModel, pluginId: string) =>
            new TextEncoder().encode(JSON.stringify({ 'inspect.title': `Inspect ${pluginId}` })));
        const runtime = createPluginUiTranslationRuntime({ projection, readResourceBytes });
        onTestFinished(() => runtime.dispose());
        const value: AppShellPluginUiProjectionValue = { pluginUiProjection: projection, pluginBrowserProjection: null,
            phase: 'current', interactionEnabled: true, machineId: null, serverId: null, platform: 'web',
            accountLifetime: captureActiveServerAccountScopeLifetime(), connectedAccountProjectionRevision: 1,
            reloadConnectedAccountProjection: () => {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {},
        };
        let updateProjection: ((next: PluginUiProjectionModel) => void) | undefined;
        function ProjectionOwner({ children }: React.PropsWithChildren) {
            const [current, setCurrent] = React.useState(projection);
            React.useLayoutEffect(() => { updateProjection = setCurrent; return () => { updateProjection = undefined; }; }, []);
            return React.createElement(AppShellPluginUiProjectionValueProvider, {
                value: { ...value, pluginUiProjection: current }, children,
            });
        }
        let reader: CurrentUiContextReader | null = null;
        let contextCommits = 0;
        const render = (pathname: string, params: Record<string, string>) =>
            React.createElement(CurrentRouteLocationProvider, { value: { pathname, params } },
                React.createElement(ProjectionOwner, null,
                    React.createElement(PluginUiTranslationRuntimeProvider, { runtime },
                        React.createElement(React.Profiler, { id: 'current-ui-context', onRender: () => { contextCommits += 1; } },
                            React.createElement(CurrentUiContextTestProvider, null,
                                React.createElement(CurrentUiContextReaderProbe, { onReader: next => { reader = next; } }))))));
        const screen = await renderScreen(render('/inbox', {}));
        await flushHookEffects();
        const inboxCommits = contextCommits;
        await act(async () => updateProjection?.({ ...projection, surfacePlacementsById: { ...projection.surfacePlacementsById } }));
        expect(contextCommits - inboxCommits).toBe(0);
        expect(readResourceBytes).not.toHaveBeenCalled();
        await screen.update(render('/plugins/acme.review/inspect', { pluginId: 'acme.review', localId: 'inspect' }));
        await flushHookEffects();
        expect(readResourceBytes.mock.calls.map(([, pluginId]) => pluginId)).toEqual(['acme.review']);
        expect(requireCurrentUiContextReader(reader).readCurrentUiContext()?.navigation.title).toBe('Inspect acme.review');
        await screen.unmount();
    });

    it('observes Settings preferences and feature policy only while presenting a Settings route', async () => {
        realSettingsCatalog = await vi.importActual<SettingsCatalogHooks>(
            '@/components/settings/catalog/runtime/useResolvedSettingsPageIdentity',
        );
        let contextCommits = 0;
        let reader: CurrentUiContextReader | null = null;
        const render = (pathname: string) => React.createElement(CurrentRouteLocationProvider, { value: { pathname, params: {} } },
            React.createElement(React.Profiler, { id: 'current-ui-context', onRender: () => { contextCommits += 1; } },
                React.createElement(CurrentUiContextTestProvider, null,
                    React.createElement(CurrentUiContextReaderProbe, { onReader: next => { reader = next; } }))));
        const storage = getStorage();
        const { featureToggles } = storage.getState().settings;
        const apply = (pets: boolean) => act(async () => {
            storage.setState(state => ({ settings: { ...state.settings, featureToggles: { ...featureToggles, 'pets.companion': pets } } }));
        });
        providerState.pathname = '/inbox';
        const screen = await renderScreen(render('/inbox'));
        try {
            await flushHookEffects();
            const baseline = contextCommits;
            await apply(false);
            await apply(true);
            expect(contextCommits - baseline).toBe(0);

            providerState.pathname = '/settings/pets';
            await screen.update(render(providerState.pathname));
            await apply(true);
            const title = requireCurrentUiContextReader(reader).readCurrentUiContext()?.navigation.title;
            expect(title).toBeTruthy();
            await apply(false);
            expect(requireCurrentUiContextReader(reader).readCurrentUiContext()?.navigation.title).not.toBe(title);
        } finally {
            await screen.unmount();
            await act(async () => {
                storage.setState(state => ({ settings: { ...state.settings, featureToggles } }));
            });
        }
    });

    it('does not notify current-context readers for a foreground Session activity update that preserves display metadata', async () => {
        setFocusedSessionId('session-a', currentUiHome!.homes.context!.id);
        const session = createSessionFixture({
            id: 'session-a', serverId: currentUiHome!.homes.context!.id,
            metadata: { ...createSessionFixture().metadata!, summary: { text: 'Stable title', updatedAt: 1 } }, active: true, thinking: false,
        });
        getStorage().getState().applySessions([session]);
        await act(async () => { applyVoicePrivacy({
                shareSessionSummary: true,
                shareFilePaths: false,
                shareDeviceInventory: false,
        }); });

        let reader: CurrentUiContextReader | null = null;
        const renderProvider = () => React.createElement(
            CurrentUiContextTestProvider,
            null,
            React.createElement(CurrentUiContextReaderProbe, { onReader: (next) => { reader = next; } }),
        );
        const screen = await renderScreen(renderProvider());
        const currentReader = requireCurrentUiContextReader(reader);
        const onSnapshotChange = vi.fn();
        const unsubscribe = currentReader.subscribe(onSnapshotChange);

        await act(async () => { getStorage().getState().applySessions([{ ...session, thinking: true }]); });
        await screen.update(renderProvider());

        expect(currentReader.readCurrentUiContext()?.navigation).toMatchObject({
            area: 'session',
            title: 'Stable title',
        });
        expect(onSnapshotChange).not.toHaveBeenCalled();
        unsubscribe();
    });

    it('enriches only the exact foreground Session or machine with privacy-approved incumbent labels', async () => {
        setFocusedSessionId('session-a', currentUiHome!.homes.context!.id);
        getStorage().getState().applySessions([createSessionFixture({
            id: 'session-a', serverId: currentUiHome!.homes.context!.id,
            metadata: {
                ...createSessionFixture().metadata!,
                summary: { text: 'FOCUSED_SESSION_TITLE', updatedAt: 1 },
                path: '/Users/alice/SECRET_PROVIDER_WORKSPACE',
            },
        })]);
        await act(async () => { applyVoicePrivacy({
                shareSessionSummary: true,
                shareFilePaths: false,
                shareDeviceInventory: false,
        }); });

        const hook = await renderHook(() => useOptionalCurrentUiContextReader(), {
            wrapper: CurrentUiContextTestProvider,
        });
        expect(hook.getCurrent()?.readCurrentUiContext()?.navigation).toMatchObject({
            area: 'session',
            title: 'FOCUSED_SESSION_TITLE',
        });
        expect(JSON.stringify(hook.getCurrent()?.readCurrentUiContext())).not.toContain('SECRET_PROVIDER_WORKSPACE');

        // The provider must use the canonical fail-closed reader, rather than
        // treating a truthy raw settings value as disclosure authority.
        await act(async () => {
            const state = getStorage().getState();
            const invalidVoice = { ...state.settings.voice, privacy: { ...state.settings.voice.privacy } };
            // Deliberately corrupt persisted disclosure data; the reader must fail closed.
            // @ts-expect-error A non-boolean persisted value must not grant disclosure.
            invalidVoice.privacy.shareSessionSummary = 'true';
            getStorage().setState({ settings: { ...state.settings, voice: invalidVoice } });
        });
        await hook.rerender();
        expect(hook.getCurrent()?.readCurrentUiContext()?.navigation).not.toHaveProperty('title');

        await act(async () => { applyVoicePrivacy({
                shareSessionSummary: false,
                shareFilePaths: false,
                shareDeviceInventory: false,
        }); });
        await hook.rerender();
        expect(hook.getCurrent()?.readCurrentUiContext()?.navigation).not.toHaveProperty('title');

        providerState.routeSegments = ['(app)', 'machine', '[id]'];
        providerState.routeParams = { id: 'machine-a' };
        await act(async () => {
            setFocusedSessionId(null);
            getStorage().getState().applyMachines([createMachineFixture({ id: 'machine-a',
                metadata: createMachineMetadataFixture({ displayName: 'FOCUSED_MACHINE_LABEL' }) })]);
        });
        await act(async () => { applyVoicePrivacy({
                shareSessionSummary: false,
                shareFilePaths: false,
                shareDeviceInventory: true,
        }); });
        await hook.rerender();
        expect(hook.getCurrent()?.readCurrentUiContext()?.navigation).toMatchObject({
            area: 'machine',
            title: 'FOCUSED_MACHINE_LABEL',
        });

        await act(async () => { applyVoicePrivacy({
                shareSessionSummary: false,
                shareFilePaths: false,
                shareDeviceInventory: false,
        }); });
        await hook.rerender();
        expect(hook.getCurrent()?.readCurrentUiContext()?.navigation).not.toHaveProperty('title');
    });

    it('has no mount publisher outside the AppShell provider', async () => {
        const hook = await renderHook(() => useCurrentUiContextMountPublisher());

        expect(hook.getCurrent()).toBeNull();
    });

    it('offers one provider-local reader that projects descriptors only and rejects stale command ids immediately', async () => {
        const hook = await renderHook(() => ({
            publisher: useCurrentUiContextMountPublisher(),
            reader: useOptionalCurrentUiContextReader(),
        }), {
            wrapper: CurrentUiContextTestProvider,
        });
        const reader = hook.getCurrent().reader;
        const publisher = hook.getCurrent().publisher;
        expect(reader).not.toBeNull();
        expect(publisher).not.toBeNull();

        const a = publisher!.createMount();
        let commandId = '';
        await act(async () => {
            expect(a.publish({
                entity: { kind: 'issue', label: 'Issue A' },
                commands: [{
                    title: 'Open private issue',
                    command: {
                        kind: 'openSurface',
                        destination: { pluginId: 'triage', localId: 'issues' },
                        input: { issueNumber: 2, privateQuery: 'must-not-reach-voice-read' },
                    },
                }],
            })).toBe(true);
        });

        const snapshot = reader!.readCurrentUiContext();
        expect(snapshot?.commands).toHaveLength(1);
        commandId = snapshot?.commands[0]?.id ?? '';
        expect(commandId).toMatch(/^current-ui-command:/);
        expect(JSON.stringify(snapshot)).not.toContain('privateQuery');
        expect(reader!.resolveCurrentUiCommand(commandId)?.command).toMatchObject({
            kind: 'openSurface',
            input: { issueNumber: 2, privateQuery: 'must-not-reach-voice-read' },
        });

        await act(async () => {
            a.clear();
            const immediatelyClearedSnapshot = reader!.readCurrentUiContext();
            expect(immediatelyClearedSnapshot?.entity).toBeUndefined();
            expect(immediatelyClearedSnapshot?.commands).toEqual([]);
        });
        expect(reader!.resolveCurrentUiCommand(commandId)).toBeNull();

        const b = publisher!.createMount();
        await act(async () => {
            expect(b.publish({
                entity: { kind: 'issue', label: 'Issue B' },
                commands: [{
                    title: 'New command',
                    command: {
                        kind: 'openSurface',
                        destination: { pluginId: 'triage', localId: 'issues' },
                        input: { issueNumber: 3 },
                    },
                }],
            })).toBe(true);
            const immediateReplacementSnapshot = reader!.readCurrentUiContext();
            expect(immediateReplacementSnapshot?.entity?.label).toBe('Issue B');
            expect(immediateReplacementSnapshot?.commands).toHaveLength(1);
        });
        expect(reader!.resolveCurrentUiCommand(commandId)).toBeNull();

        await act(async () => {
            b.dispose();
        });
        expect(reader!.resolveCurrentUiCommand(commandId)).toBeNull();
    });

    it('retires each private command signal synchronously on replacement, clear, disposal, and provider teardown', async () => {
        const hook = await renderHook(() => ({
            publisher: useCurrentUiContextMountPublisher(),
            reader: useOptionalCurrentUiContextReader(),
        }), {
            wrapper: CurrentUiContextTestProvider,
        });
        const publisher = hook.getCurrent().publisher;
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        expect(publisher).not.toBeNull();

        const publication = publisher!.createMount();
        const publish = async (label: string) => {
            await act(async () => {
                expect(publication.publish({
                    entity: { kind: 'issue', label },
                    commands: [{
                        title: 'File remote update',
                        command: {
                            kind: 'executeAction',
                            action: { pluginId: 'triage', localId: 'file-remote-update' },
                        },
                    }],
                })).toBe(true);
            });
            const commandId = reader.readCurrentUiContext()?.commands[0]?.id ?? '';
            const retirementSignal = reader.resolveCurrentUiCommand(commandId)?.retirementSignal;
            expect(commandId).not.toBe('');
            expect(retirementSignal).toBeInstanceOf(AbortSignal);
            expect(retirementSignal?.aborted).toBe(false);
            return retirementSignal!;
        };

        const replaced = await publish('Issue A');
        const current = await publish('Issue B');
        expect(replaced.aborted).toBe(true);

        await act(async () => {
            publication.clear();
        });
        expect(current.aborted).toBe(true);

        const disposed = await publish('Issue C');
        await act(async () => {
            publication.dispose();
        });
        expect(disposed.aborted).toBe(true);

        const teardownPublication = publisher!.createMount();
        await act(async () => {
            expect(teardownPublication.publish({
                entity: { kind: 'issue', label: 'Issue D' },
                commands: [{
                    title: 'File remote update',
                    command: {
                        kind: 'executeAction',
                        action: { pluginId: 'triage', localId: 'file-remote-update' },
                    },
                }],
            })).toBe(true);
        });
        const teardownCommandId = reader.readCurrentUiContext()?.commands[0]?.id ?? '';
        const tornDown = reader.resolveCurrentUiCommand(teardownCommandId)?.retirementSignal;
        expect(tornDown).toBeInstanceOf(AbortSignal);
        await hook.unmount();
        expect(tornDown?.aborted).toBe(true);
    });

    // TL-C (READY156, 390): PR63's detail hosted in Session Details acquired the record, yet area=workspace withheld it.
    it('keeps a surface hosted in the focused Details workspace current, entity and commands alike', async () => {
        const hook = await renderHook(() => ({ publisher: useCurrentUiContextMountPublisher(), reader: useOptionalCurrentUiContextReader() }), {
            wrapper: (props: React.PropsWithChildren) => React.createElement(CurrentUiContextTestProvider, null,
                React.createElement(CurrentUiContextWorkspaceBoundary, null, props.children)),
        });
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        const publication = hook.getCurrent().publisher!.createMount();
        await act(async () => {
            expect(publication.publish({ entity: { kind: 'pull-request', label: 'PR 63' }, commands: [{
                title: 'Refresh', command: { kind: 'executeAction', action: { pluginId: 'triage', localId: 'refresh' } },
            }] })).toBe(true);
        });
        providerState.focusedDetailsWorkspace = true;
        await hook.rerender();
        const snapshot = reader.readCurrentUiContext()!;
        expect(snapshot.navigation.area).toBe('workspace');
        expect(snapshot.entity?.label).toBe('PR 63');
        expect(snapshot.commands.map(command => command.title)).toEqual(['Refresh']);
        expect(reader.resolveCurrentUiCommand(snapshot.commands[0]!.id)).not.toBeNull();
        await hook.unmount();
    });

    it('withholds the page host controls beneath the focused Details workspace', async () => {
        expect(captureActiveServerAccountScopeLifetime()?.isCurrent()).toBe(true);
        const pageControls = [{ key: 'send', title: 'Send draft', invoke: () => true }];
        function PageControls() { useCurrentUiContextLocalCommands(pageControls); return null; }
        const hook = await renderHook(() => {
            return { publisher: useCurrentUiContextMountPublisher(), reader: useOptionalCurrentUiContextReader() };
        }, { wrapper: (props: React.PropsWithChildren) => React.createElement(CurrentUiContextTestProvider, null,
            React.createElement(PageControls),
            React.createElement(CurrentUiContextWorkspaceBoundary, null, props.children)) });
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        const publication = hook.getCurrent().publisher!.createMount();
        await act(async () => {
            publication.publish({ commands: [{ title: 'Refresh', command: { kind: 'hostLocal', invoke: () => ({ ok: true as const }) } }] });
        });
        expect(reader.readCurrentUiContext()!.commands.map(command => command.title)).toEqual(['Refresh', 'Send draft']);
        providerState.focusedDetailsWorkspace = true;
        await hook.rerender();
        expect(reader.readCurrentUiContext()!.commands.map(command => command.title)).toEqual(['Refresh']);
        await hook.unmount();
    });

    it('resolves only commands advertised by the current composed snapshot', async () => {
        const hook = await renderHook(() => ({
            publisher: useCurrentUiContextMountPublisher(),
            reader: useOptionalCurrentUiContextReader(),
        }), {
            wrapper: CurrentUiContextTestProvider,
        });
        const publisher = hook.getCurrent().publisher;
        const reader = requireCurrentUiContextReader(hook.getCurrent().reader);
        expect(publisher).not.toBeNull();

        const publication = publisher!.createMount();
        await act(async () => {
            expect(publication.publish({
                entity: { kind: 'issue', label: 'Issue A' },
                commands: [{
                    title: 'Open issue B',
                    command: {
                        kind: 'openSurface',
                        destination: { pluginId: 'triage', localId: 'issues' },
                        input: { issueNumber: 2 },
                    },
                }],
            })).toBe(true);
        });
        const commandId = reader.readCurrentUiContext()?.commands[0]?.id ?? '';
        expect(commandId).not.toBe('');
        expect(reader.resolveCurrentUiCommand(commandId)).not.toBeNull();

        providerState.visibleModalKind = 'confirm';
        await hook.rerender();
        expect(reader.readCurrentUiContext()?.navigation.area).toBe('modal');
        expect(reader.readCurrentUiContext()?.commands).toEqual([]);
        expect(reader.resolveCurrentUiCommand(commandId)).toBeNull();

        providerState.visibleModalKind = null;
        providerState.focusedDetailsWorkspace = true;
        await hook.rerender();
        expect(reader.readCurrentUiContext()?.navigation.area).toBe('workspace');
        expect(reader.readCurrentUiContext()?.commands).toEqual([]);
        expect(reader.resolveCurrentUiCommand(commandId)).toBeNull();

        providerState.focusedDetailsWorkspace = false;
        await hook.rerender();
        expect(reader.resolveCurrentUiCommand(commandId)).not.toBeNull();

        providerState.routeSegments = ['(app)', 'settings', 'voice'];
        providerState.settingsTitle = 'x'.repeat(10_000);
        await hook.rerender();
        expect(reader.readCurrentUiContext()?.navigation.title).toBe(providerState.settingsTitle);
        expect(reader.resolveCurrentUiCommand(commandId)).not.toBeNull();

        await act(async () => {
            publication.publish({ detail: { callback: () => undefined }, commands: [{
                title: 'Invalid surface command', command: { kind: 'openSurface',
                    destination: { pluginId: 'triage', localId: 'issues' } },
            }] } as never);
        });
        expect(reader.readCurrentUiContext()).toMatchObject({
            detail: { incomplete: true },
            commands: [],
        });
        expect(reader.resolveCurrentUiCommand(commandId)).toBeNull();
    });

    it('keeps its committed mount capability usable across StrictMode effect replay', async () => {
        const hook = await renderHook(() => ({
            publisher: useCurrentUiContextMountPublisher(),
            reader: useOptionalCurrentUiContextReader(),
        }), {
            wrapper: StrictCurrentUiContextTestProvider,
        });
        const publication = hook.getCurrent().publisher!.createMount();

        await act(async () => {
            expect(publication.publish({
                entity: { kind: 'entry', label: 'Strict entry' },
            })).toBe(true);
        });

        expect(hook.getCurrent().reader?.readCurrentUiContext()?.entity).toEqual({ kind: 'entry', label: 'Strict entry' });
    });

    it('keeps a layout-effect publisher current across StrictMode effect replay', async () => {
        let reader: CurrentUiContextReader | null = null;
        const enrichment: CurrentUiContextMountedEnrichment = {
            entity: { kind: 'entry', label: 'Strict mounted entry' },
            commands: [{
                title: 'Open strict entry',
                command: {
                    kind: 'openSurface',
                    destination: { pluginId: 'triage', localId: 'entries' },
                },
            }],
        };
        const screen = await renderScreen(
            React.createElement(
                React.StrictMode,
                null,
                React.createElement(
                    CurrentUiContextTestProvider,
                    null,
                    React.createElement(
                        PluginSurfaceFocusEligibilityProvider,
                        {
                            active: true,
                            currentUiContextActive: true,
                            children: React.createElement(BuiltInCurrentUiContextSurface, { enrichment }),
                        },
                    ),
                    React.createElement(CurrentUiContextReaderProbe, { onReader: (next) => { reader = next; } }),
                ),
            ),
        );

        const currentReader = requireCurrentUiContextReader(reader);
        expect(currentReader.readCurrentUiContext()?.entity).toEqual({
            kind: 'entry',
            label: 'Strict mounted entry',
        });
        const commandId = currentReader.readCurrentUiContext()?.commands[0]?.id ?? '';
        expect(commandId).not.toBe('');
        expect(currentReader.resolveCurrentUiCommand(commandId)?.retirementSignal.aborted).toBe(false);

        await screen.unmount();
    });

    it('withholds pinned context and mounted commands after the active record changes', async () => {
        const hook = await renderHook(() => ({
            publisher: useCurrentUiContextMountPublisher(),
            reader: useOptionalCurrentUiContextReader(),
        }), { wrapper: CurrentUiContextTestProvider });
        const { publisher, reader } = hook.getCurrent();
        const mount = publisher!.createMount();
        const pin = { kind: 'workflow', id: 'one' };
        const publish = (recordRef: typeof pin) => mount.publish({
            recordRef,
            entity: { kind: 'workflow', label: recordRef.id },
            commands: [{ title: 'Open workflow', command: { kind: 'openSurface', destination: { pluginId: 'triage', localId: 'entries' } } }],
        });
        await act(async () => { expect(publish(pin)).toBe(true); });
        const commandId = reader!.readCurrentUiContext(pin)?.commands[0]?.id ?? '';
        const command = reader!.resolveCurrentUiCommand(commandId, pin);
        expect(command).not.toBeNull();
        await act(async () => {
            mount.clear();
            expect(command?.retirementSignal.aborted).toBe(true);
            expect(publish({ ...pin, id: 'two' })).toBe(true);
            expect(reader!.readCurrentUiContext(pin)).toBeNull();
            expect(reader!.resolveCurrentUiCommand(commandId, pin)).toBeNull();
        });
        expect(reader!.readCurrentUiContext()?.entity?.label).toBe('two');
        const newCommandId = reader!.readCurrentUiContext()?.commands[0]?.id ?? '';
        expect(reader!.resolveCurrentUiCommand(newCommandId, pin)).toBeNull();
        const secondPin = { ...pin, id: 'two' };
        const secondCommand = reader!.resolveCurrentUiCommand(newCommandId, secondPin);
        expect(secondCommand).not.toBeNull();

        // A route may change identity while a mounted controller is retained.
        providerState.routeParams = { id: 'a-different-route-record' };
        await hook.rerender();
        expect(secondCommand?.retirementSignal.aborted).toBe(true);
        expect(reader!.readCurrentUiContext(secondPin)).toBeNull();
        expect(reader!.resolveCurrentUiCommand(newCommandId, secondPin)).toBeNull();
    });

    it('does not navigate from a Side Chat after its pinned page is replaced during settings reveal', async () => {
        const [{ executeCurrentUiContextAction }, { CURRENT_UI_CONTEXT_REVEAL_ACTION_ID }, { VOICE_CONVERSATIONS_SETTINGS },
            { apiSocket }, { router }] = await Promise.all([
            import('./currentUiContextActionRuntime'), import('@happier-dev/protocol/actions/actionIds'),
            import('@/voice/settings/voiceSettingsDeclarations'), import('@/sync/api/session/apiSocket'), import('expo-router'),
        ]);
        const rendererId = 'side-chat-window';
        const socket = vi.spyOn(apiSocket, 'getSocketId').mockReturnValue(rendererId);
        onTestFinished(() => { socket.mockRestore(); });
        const push = vi.mocked(router.push);
        push.mockClear();
        const hook = await renderHook(() => ({
            publisher: useCurrentUiContextMountPublisher(), reader: useOptionalCurrentUiContextReader(),
        }), { wrapper: CurrentUiContextTestProvider });
        const { publisher, reader } = hook.getCurrent();
        if (!publisher || !reader) throw new Error('Current UI context is not mounted');
        const { id: serverId } = currentUiHome!.homes.context!;
        const recordScope = { serverId, accountId: 'context-account' };
        const mount = publisher.createMount();
        const publish = (id: string) => mount.publish({
            recordRef: { kind: 'workflow', id }, recordScope, entity: { kind: 'workflow', label: id },
        });
        const port = createCurrentUiContextVoiceToolPort({ reader, invocationSurface: 'agent',
            readProjection: () => null, readNavigationBinding: () => null });
        const { anchor } = VOICE_CONVERSATIONS_SETTINGS.settings.spokenReplies;
        const revealFromCurrentPage = () => {
            const recordPin = reader.readCurrentRecordRef?.(recordScope);
            if (!recordPin) throw new Error('Side Chat page is not mounted');
            return executeCurrentUiContextAction({
                actionId: CURRENT_UI_CONTEXT_REVEAL_ACTION_ID, input: { settingAnchor: anchor },
                context: { surface: 'agent', serverId, expectedAccountId: recordScope.accountId,
                    sideChatUiRouteV1: { rendererId, recordPin } },
            }, undefined, port);
        };

        await act(async () => { expect(publish('first-workflow')).toBe(true); });
        await act(async () => {
            const pendingReveal = revealFromCurrentPage();
            mount.clear();
            expect(publish('second-workflow')).toBe(true);
            expect(reader.readCurrentRecordRef?.(recordScope)?.id).toBe('second-workflow');
            const outcome = await pendingReveal;
            expect(push).not.toHaveBeenCalled();
            expect(outcome).toMatchObject({ ok: false, errorCode: 'client_not_available' });
        });

        await expect(revealFromCurrentPage()).resolves.toEqual({ ok: true, result: { opening: true } });
        expect(push).toHaveBeenCalledExactlyOnceWith(`/settings/voice/conversations?setting=${encodeURIComponent(anchor)}`);
    });

    it('refuses Home A Side Chat reads, commands, and record history pins for a Workflow mounted under Home B scope', async () => {
        const { executeCurrentUiContextAction } = await import('./currentUiContextActionRuntime');
        const { createCurrentUiContextVoiceToolPort } = await import('./currentUiContextVoiceToolPort');
        const { apiSocket } = await import('@/sync/api/session/apiSocket');
        const socketSpy = vi.spyOn(apiSocket, 'getSocketId').mockReturnValue('renderer-home-a');

        const hook = await renderHook(() => ({
            publisher: useCurrentUiContextMountPublisher(),
            reader: useOptionalCurrentUiContextReader(),
        }), { wrapper: CurrentUiContextTestProvider });
        const { publisher, reader } = hook.getCurrent();
        const mount = publisher!.createMount();
        const homeAScope = { serverId: 'home-a', accountId: 'account-a' };
        const homeBScope = { serverId: 'home-b', accountId: 'account-b' };
        const pin = { kind: 'workflow', id: 'wf-shared-id' };
        const invoked = vi.fn(() => ({ ok: true as const }));

        await act(async () => {
            expect(mount.publish({
                recordRef: pin,
                recordScope: homeBScope,
                entity: {
                    kind: 'workflow',
                    label: 'Secret Home B Workflow',
                    reference: { scope: homeBScope, workflowId: pin.id },
                },
                commands: [{
                    title: 'Edit Home B workflow',
                    command: { kind: 'hostLocal', invoke: invoked },
                }],
            })).toBe(true);
        });

        try {
            // Home B scope can read the mounted Home B workflow, its recordRef, and its command.
            const homeBSnapshot = reader!.readCurrentUiContext(pin, homeBScope);
            expect(homeBSnapshot?.entity?.label).toBe('Secret Home B Workflow');
            expect(reader!.readCurrentRecordRef?.(homeBScope)).toEqual(pin);
            const commandId = homeBSnapshot?.commands[0]?.id ?? '';
            expect(commandId).not.toBe('');
            expect(reader!.resolveCurrentUiCommand(commandId, pin, homeBScope)).not.toBeNull();

            // Home A scope MUST NOT read Home B's workflow metadata, commands, or recordRef (for SideChatSwitcher history).
            expect(reader!.readCurrentUiContext(pin, homeAScope)).toBeNull();
            expect(reader!.readCurrentUiContext(undefined, homeAScope)).toBeNull();
            expect(reader!.resolveCurrentUiCommand(commandId, pin, homeAScope)).toBeNull();
            expect(reader!.resolveCurrentUiCommand(commandId, undefined, homeAScope)).toBeNull();
            expect(reader!.readCurrentRecordRef?.(homeAScope)).toBeNull();

            // Reverse-dispatched Side Chat action from Home A is refused with client_not_available.
            const port = createCurrentUiContextVoiceToolPort({
                reader: reader!,
                invocationSurface: 'agent',
                readProjection: () => null,
                readNavigationBinding: () => null,
            });
            const homeAContext = {
                surface: 'agent' as const,
                serverId: homeAScope.serverId,
                expectedAccountId: homeAScope.accountId,
                sideChatUiRouteV1: { rendererId: 'renderer-home-a', recordPin: pin },
            };
            await expect(executeCurrentUiContextAction(
                { actionId: 'ui.current_context.read', input: {}, context: homeAContext },
                undefined,
                port,
            )).resolves.toMatchObject({ ok: false, errorCode: 'client_not_available' });
            await expect(executeCurrentUiContextAction(
                { actionId: 'ui.current_context.command.invoke', input: { commandId }, context: homeAContext },
                undefined,
                port,
            )).resolves.toMatchObject({ ok: false, errorCode: 'client_not_available' });
            expect(invoked).not.toHaveBeenCalled();

            // Matching Home B Side Chat action succeeds.
            const homeBContext = {
                surface: 'agent' as const,
                serverId: homeBScope.serverId,
                expectedAccountId: homeBScope.accountId,
                sideChatUiRouteV1: { rendererId: 'renderer-home-a', recordPin: pin },
            };
            await expect(executeCurrentUiContextAction(
                { actionId: 'ui.current_context.read', input: {}, context: homeBContext },
                undefined,
                port,
            )).resolves.toMatchObject({ ok: true, result: { entity: { label: 'Secret Home B Workflow' } } });
        } finally {
            socketSpy.mockRestore();
        }
    });

    it('keeps the mounted page current while the shell presents one Side Chat across navigation', async () => {
        nativeAppState.platformOS = 'android';
        const { SideChatHost } = await import('@/components/sessions/sideChat/SideChatHost');
        const { useSideChat } = await import('@/components/sessions/sideChat/SideChatProvider');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { SessionCockpitBottomChromeHeightContext } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        const { t } = await import('@/text');
        const { StyleSheet, useWindowDimensions } = await import('react-native');
        const home = currentUiHome!.homes.context!.id;
        const focusLauncher = vi.fn();
        let sideChat: ReturnType<typeof useSideChat> = null;
        let reader: CurrentUiContextReader | null = null;
        let height = 0;
        function Controls(): null {
            sideChat = useSideChat();
            reader = useOptionalCurrentUiContextReader();
            height = useWindowDimensions().height;
            return null;
        }
        providerState.routeSegments = ['(app)', 'workflows', '[id]'];
        const renderPage = (id: string) => React.createElement(AppPaneProvider, { children:
            React.createElement(CurrentUiContextTestProvider, null,
            React.createElement(SessionCockpitBottomChromeHeightContext.Provider, { value: 80 },
                React.createElement(SideChatHost, { enabled: true },
                    React.createElement(PluginSurfaceFocusEligibilityProvider, { active: true, currentUiContextActive: true,
                        children: React.createElement(BuiltInCurrentUiContextSurface, { enrichment: { entity: { kind: 'workflow', label: id } } }) }),
                    React.createElement(Controls)))) });
        const screen = await renderScreen(renderPage('First workflow'), {
            createNodeMock: ({ props }) => props.testID === 'side-chat-launcher' ? { focus: focusLauncher } : null,
        });
        const controls = sideChat as NonNullable<ReturnType<typeof useSideChat>> | null;
        if (!controls) throw new Error('Expected authenticated Side Chat controls');
        const currentReader = requireCurrentUiContextReader(reader);
        const readSheetGeometry = () => StyleSheet.flatten(screen.findHostByTestId('side-chat-sheet')?.props.style);
        expect(screen.findAllByTestId('side-chat-sheet')).toHaveLength(0);
        await act(async () => { expect(await controls.open({ serverId: 'another-home', sessionId: 'session-a' })).toEqual({ status: 'unavailable', reason: 'side_chat_target_unavailable' }); });
        await act(async () => { expect(controls.presentation?.open({ serverId: home, sessionId: 'session-a' })).toBe(true); });
        await act(async () => { await vi.dynamicImportSettled(); });
        expect(screen.findAllHostsByTestId('side-chat-sheet')).toHaveLength(1);
        expect(screen.findAllHostsByTestId('session-in-pane:session-a')).toHaveLength(1);
        // Raw icon names inside a native View are invalid host text nodes.
        expect(collectUnexpectedRawTextNodes(screen.tree.toJSON()).map(node => node.value))
            .not.toContain('sparkle');
        expect(readSheetGeometry()).toMatchObject({ height: height * 0.56, bottom: 80 });
        expect(currentReader.readCurrentUiContext()?.entity?.label).toBe('First workflow');
        expect(currentReader.readCurrentSessionId?.()).toBeNull();

        await screen.update(renderPage('Second workflow'));
        expect(screen.findAllByTestId('side-chat-sheet').length).toBeGreaterThan(0);
        expect(currentReader.readCurrentUiContext()?.entity?.label).toBe('Second workflow');
        await act(async () => { expect(controls.presentation?.open({ serverId: home, sessionId: 'session-b' })).toBe(true); });
        expect(screen.findAllHostsByTestId('session-in-pane:session-b')).toHaveLength(1);
        expect(screen.findAllHostsByTestId('side-chat-sheet')).toHaveLength(1);
        expect(screen.findAllByTestId('session-in-pane:session-a')).toHaveLength(0);
        const expand = screen.findAllByProps({ accessibilityLabel: t('sideChat.expand') })
            .find(node => typeof node.props.onPress === 'function');
        expect(expand).toBeDefined();
        await act(async () => { await expand?.props.onPress(); });
        expect(readSheetGeometry()).toMatchObject({ height: height * 0.74, bottom: 80 });
        await act(async () => {
            expect([...nativeAppState.backListeners].reverse().some(handle => handle())).toBe(true);
        });
        expect(readSheetGeometry()).toMatchObject({ height: height * 0.56, bottom: 80 });
        expect(screen.findAllHostsByTestId('session-in-pane:session-b')).toHaveLength(1);
        expect(focusLauncher).not.toHaveBeenCalled();
        await act(async () => {
            expect([...nativeAppState.backListeners].reverse().some(handle => handle())).toBe(true);
        });
        expect(screen.findAllByTestId('side-chat-sheet')).toHaveLength(0);
        expect(screen.findAllByTestId('session-in-pane:session-b')).toHaveLength(0);
        expect(nativeAppState.backListeners.size).toBe(0);
        expect(focusLauncher).toHaveBeenCalledOnce();
    });

    it('presents one expanded phone overlay at a time and gives the draft its detents', async () => {
        nativeAppState.platformOS = 'android';
        const { SideChatHost } = await import('@/components/sessions/sideChat/SideChatHost');
        const { useSideChat } = await import('@/components/sessions/sideChat/SideChatProvider');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { SessionCockpitBottomChromeHeightContext } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        const { StyleSheet, useWindowDimensions } = await import('react-native');
        const { t } = await import('@/text');
        const home = currentUiHome!.homes.context!.id;
        let sideChat: ReturnType<typeof useSideChat> = null;
        let height = 0;
        function Controls(): null {
            sideChat = useSideChat();
            height = useWindowDimensions().height;
            return null;
        }
        providerState.routeSegments = ['(app)', 'workflows', '[id]'];
        const screen = await renderScreen(React.createElement(AppPaneProvider, { children:
            React.createElement(CurrentUiContextTestProvider, null,
            React.createElement(SessionCockpitBottomChromeHeightContext.Provider, { value: 80 },
                React.createElement(SideChatHost, { enabled: true }, React.createElement(Controls)))) }));
        const controls = sideChat as NonNullable<ReturnType<typeof useSideChat>> | null;
        if (!controls) throw new Error('Expected authenticated Side Chat controls');
        const visibleSheets = () => screen.findAllHostsByTestId('side-chat-sheet')
            .filter(sheet => StyleSheet.flatten(sheet.props.style).display !== 'none');
        const readSheet = () => StyleSheet.flatten((visibleSheets()[0] ?? screen.findHostByTestId('side-chat-sheet'))?.props.style);
        const pressable = (testID: string) => screen.findAllByProps({ testID }).find(node => typeof node.props.onPress === 'function');
        const expandVisibleSheet = () => visibleSheets()[0]?.findAll(node => node.props.testID === 'side-chat-sheet-grabber')
            .find(node => typeof node.props.onPress === 'function')?.props.onPress();
        try {
            // Admission is the host's open owner (covered above); this case starts from an already presented chat.
            await act(async () => { expect(controls.presentation?.open({ serverId: home, sessionId: 'session-b' })).toBe(true); });
            await act(async () => { await vi.dynamicImportSettled(); });
            // The switcher's sheet and the chat sheet are never expanded together; the chat keeps its body and detent.
            await act(async () => { await expandVisibleSheet(); });
            expect(readSheet()).toMatchObject({ height: height * 0.74 });
            await act(async () => { await pressable('side-chat-launcher')?.props.onPress(); });
            await act(async () => { await vi.dynamicImportSettled(); });
            expect(readSheet()).toMatchObject({ display: 'none' });
            expect(screen.findAllHostsByTestId('session-in-pane:session-b')).toHaveLength(1);
            await act(async () => { await pressable('side-chat-launcher')?.props.onPress(); });
            expect(readSheet()?.display).not.toBe('none');
            expect(readSheet()).toMatchObject({ height: height * 0.74 });

            // A new chat's draft sheet steps between the same two detents.
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected an active Account scope');
            await act(async () => { expect(controls.openDraft(lifetime.scope, { params: {} })).toBe(true); });
            expect(visibleSheets()).toHaveLength(1);
            expect(readSheet()).toMatchObject({ height: height * 0.56 });
            await act(async () => { await expandVisibleSheet(); });
            expect(readSheet()).toMatchObject({ height: height * 0.74 });
            await act(async () => {
                expect([...nativeAppState.backListeners].reverse().some(handle => handle())).toBe(true);
            });
            expect(readSheet()).toMatchObject({ height: height * 0.56 });

            // A refused selection leaves the draft in place. Opening a readable Session seats it in the sheet.
            await act(async () => {
                expect(await controls.open({ serverId: 'another-home', sessionId: 'session-b' }))
                    .toMatchObject({ status: 'unavailable' });
            });
            expect(screen.findHostByTestId('side-chat-new')).not.toBeNull();
            const draftBody = screen.findHostByTestId('side-chat-new');
            await act(async () => { await expandVisibleSheet(); });
            await act(async () => {
                expect(await controls.open({ serverId: home, sessionId: 'session-b' })).toEqual({ status: 'applied' });
            });
            expect(screen.findHostByTestId('session-in-pane:session-b')).not.toBeNull();
            expect(screen.findHostByTestId('side-chat-new')).toBe(draftBody);
            expect(visibleSheets()).toHaveLength(1);
            const closeSession = visibleSheets()[0]!.findAll(node => node.props.accessibilityLabel === t('common.close'))
                .find(node => typeof node.props.onPress === 'function');
            expect(closeSession).toBeDefined();
            await act(async () => { await closeSession?.props.onPress(); });
            expect(screen.findHostByTestId('side-chat-new')).toBe(draftBody);
            expect(visibleSheets()).toHaveLength(1);
            expect(StyleSheet.flatten(visibleSheets()[0]!.props.style)).toMatchObject({ height: height * 0.74 });
        } finally {
            await act(async () => screen.unmount());
        }
    });

    it('keeps the shell launcher in the page column so it never covers a desktop Side Chat header control', async () => {
        nativeAppState.platformOS = 'web';
        const { SideChatHost } = await import('@/components/sessions/sideChat/SideChatHost');
        const { useSideChat } = await import('@/components/sessions/sideChat/SideChatProvider');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const home = currentUiHome!.homes.context!.id;
        // The browser keeps its own sign-in; the Home signed in where a phone keeps one.
        expect(await TokenStorage.setCredentialsForServerUrl(currentUiHome!.homes.context!.serverUrl,
            { serverId: home }, currentUiCredentials)).toBe(true);
        const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        let sideChat: ReturnType<typeof useSideChat> = null;
        function Controls(): null {
            sideChat = useSideChat();
            return null;
        }
        providerState.routeSegments = ['(app)', 'workflows', '[id]'];
        const screen = await renderScreen(React.createElement(AppPaneProvider, { children:
            React.createElement(CurrentUiContextTestProvider, null,
                React.createElement(SideChatHost, { enabled: true }, React.createElement(Controls))) }));
        const controls = sideChat as NonNullable<ReturnType<typeof useSideChat>> | null;
        if (!controls) throw new Error('Expected authenticated Side Chat controls');
        try {
            await act(async () => {
                expect(controls.presentation?.open({ serverId: home, sessionId: 'session-a' })).toBe(true);
                controls.presentation?.place('session-a', 'docked');
            });
            await act(async () => { await vi.dynamicImportSettled(); });
            // Real Chromium hit-tested the docked header's Close to the launcher that floated over the shell's corner.
            const dock = screen.findHostByTestId('side-chat-docked');
            expect(dock).not.toBeNull();
            const page = screen.findHostByTestId('side-chat-page');
            expect(page?.findAll(node => node.props.testID === 'side-chat-launcher').length).toBeGreaterThan(0);
            expect(dock?.findAll(node => node.props.testID === 'side-chat-launcher')).toHaveLength(0);
        } finally {
            await act(async () => screen.unmount());
        }
    });

    it('projects only one exact mounted record, never leaks command payloads, and fences a retired A mount from B', async () => {
        const hook = await renderHook(() => ({
            publisher: useCurrentUiContextMountPublisher(),
            reader: useOptionalCurrentUiContextReader(),
        }), {
            wrapper: CurrentUiContextTestProvider,
        });
        const publisher = hook.getCurrent().publisher;
        expect(publisher).not.toBeNull();
        const a = publisher!.createMount();
        const b = publisher!.createMount();

        await act(async () => {
            expect(a.publish({
                entity: { kind: 'issue', label: 'Issue A' },
                commands: [{
                    title: 'Open issue B',
                    command: {
                        kind: 'openSurface',
                        destination: { pluginId: 'triage', localId: 'issues' },
                        input: { issueNumber: 2, privateQuery: 'do-not-disclose' },
                    },
                }],
            })).toBe(true);
        });
        expect(hook.getCurrent().reader?.readCurrentUiContext()?.entity).toEqual({ kind: 'issue', label: 'Issue A' });
        expect(hook.getCurrent().reader?.readCurrentUiContext()?.commands).toHaveLength(1);
        expect(hook.getCurrent().reader?.readCurrentUiContext()?.commands[0]).toMatchObject({ title: 'Open issue B' });
        expect(JSON.stringify(hook.getCurrent().reader?.readCurrentUiContext())).not.toContain('privateQuery');

        await act(async () => {
            // A second concurrently visible mount cannot turn this into a
            // last-publisher-wins selection mechanism.
            expect(b.publish({ entity: { kind: 'issue', label: 'Issue B' } })).toBe(false);
        });
        expect(hook.getCurrent().reader?.readCurrentUiContext()?.entity).toEqual({ kind: 'issue', label: 'Issue A' });

        await act(async () => {
            a.dispose();
            // The presentation owner republishes B through the normal current
            // mount path once A retires; a stale A must not clear it.
            expect(b.publish({ entity: { kind: 'issue', label: 'Issue B' } })).toBe(true);
            a.clear();
        });
        expect(hook.getCurrent().reader?.readCurrentUiContext()?.entity).toEqual({ kind: 'issue', label: 'Issue B' });

        await act(async () => {
            b.dispose();
        });
        expect(hook.getCurrent().reader?.readCurrentUiContext()?.entity).toBeUndefined();
        expect(hook.getCurrent().reader?.readCurrentUiContext()?.commands).toEqual([]);
    });

    it('omits simultaneous pane-like publications without a named current-focus owner, including after A retires', async () => {
        let reader: CurrentUiContextReader | null = null;
        const renderAmbiguousSurfaces = (showA: boolean) => React.createElement(
            CurrentUiContextTestProvider,
            null,
            React.createElement(
                PluginSurfaceFocusEligibilityProvider,
                {
                    active: true,
                    children: React.createElement(
                        React.Fragment,
                        null,
                        showA
                            ? React.createElement(BuiltInCurrentUiContextSurface, {
                                enrichment: { entity: { kind: 'issue', label: 'Issue A' } },
                            })
                            : null,
                        React.createElement(BuiltInCurrentUiContextSurface, {
                            enrichment: { entity: { kind: 'issue', label: 'Issue B' } },
                        }),
                    ),
                },
            ),
            React.createElement(CurrentUiContextReaderProbe, { onReader: (next) => { reader = next; } }),
        );

        const screen = await renderScreen(renderAmbiguousSurfaces(true));
        const currentReader = requireCurrentUiContextReader(reader);

        expect(currentReader.readCurrentUiContext()?.entity).toBeUndefined();
        await screen.update(renderAmbiguousSurfaces(false));
        expect(currentReader.readCurrentUiContext()?.entity).toBeUndefined();
        expect(currentReader.readCurrentUiContext()?.commands).toEqual([]);
    });

    it('publishes, replaces, clears, and retires a built-in product-screen enrichment through the one composer', async () => {
        let reader: CurrentUiContextReader | null = null;
        const issueA: CurrentUiContextMountedEnrichment = {
            entity: { kind: 'issue', label: 'Issue A' },
            commands: [{
                title: 'Open B',
                command: {
                    kind: 'openSurface',
                    destination: { pluginId: 'triage', localId: 'issues' },
                    input: { issueNumber: 2 },
                },
            }],
        };
        const issueB: CurrentUiContextMountedEnrichment = {
            entity: { kind: 'issue', label: 'Issue B' },
            commands: [{
                title: 'Open C',
                command: {
                    kind: 'openSurface',
                    destination: { pluginId: 'triage', localId: 'issues' },
                    input: { issueNumber: 3 },
                },
            }],
        };
        const renderBuiltInSurface = (
            enrichment: CurrentUiContextMountedEnrichment | null,
            mounted = true,
        ) => React.createElement(
            CurrentUiContextTestProvider,
            null,
            React.createElement(
                PluginSurfaceFocusEligibilityProvider,
                {
                    active: true,
                    currentUiContextActive: true,
                    children: mounted ? React.createElement(BuiltInCurrentUiContextSurface, { enrichment }) : null,
                },
            ),
            React.createElement(CurrentUiContextReaderProbe, { onReader: (next) => { reader = next; } }),
        );

        const screen = await renderScreen(renderBuiltInSurface(issueA));
        const currentReader = requireCurrentUiContextReader(reader);
        const commandA = currentReader.readCurrentUiContext()?.commands[0]?.id ?? '';
        expect(currentReader.readCurrentUiContext()?.entity).toEqual({ kind: 'issue', label: 'Issue A' });
        expect(currentReader.resolveCurrentUiCommand(commandA)).not.toBeNull();

        await screen.update(renderBuiltInSurface(issueB));
        const commandB = currentReader.readCurrentUiContext()?.commands[0]?.id ?? '';
        expect(currentReader.readCurrentUiContext()?.entity).toEqual({ kind: 'issue', label: 'Issue B' });
        expect(currentReader.resolveCurrentUiCommand(commandA)).toBeNull();
        expect(currentReader.resolveCurrentUiCommand(commandB)).not.toBeNull();

        await screen.update(renderBuiltInSurface(null));
        expect(currentReader.readCurrentUiContext()?.entity).toBeUndefined();
        expect(currentReader.readCurrentUiContext()?.commands).toEqual([]);
        expect(currentReader.resolveCurrentUiCommand(commandB)).toBeNull();

        await screen.update(renderBuiltInSurface(issueA));
        const commandC = currentReader.readCurrentUiContext()?.commands[0]?.id ?? '';
        expect(currentReader.resolveCurrentUiCommand(commandC)).not.toBeNull();
        await screen.update(renderBuiltInSurface(issueA, false));
        expect(currentReader.readCurrentUiContext()?.entity).toBeUndefined();
        expect(currentReader.resolveCurrentUiCommand(commandC)).toBeNull();
    });

    it('retires the native record through simultaneous background and focus loss, then republishes fresh on foreground', async () => {
        let reader: CurrentUiContextReader | null = null;
        const issueA: CurrentUiContextMountedEnrichment = {
            entity: { kind: 'issue', label: 'Issue A' },
            commands: [{
                title: 'Open B',
                command: {
                    kind: 'openSurface',
                    destination: { pluginId: 'triage', localId: 'issues' },
                    input: { issueNumber: 2 },
                },
            }],
        };
        const issueB: CurrentUiContextMountedEnrichment = {
            entity: { kind: 'issue', label: 'Issue B' },
            commands: [{
                title: 'Open C',
                command: {
                    kind: 'openSurface',
                    destination: { pluginId: 'triage', localId: 'issues' },
                    input: { issueNumber: 3 },
                },
            }],
        };
        const renderCurrentSurface = (
            enrichment: CurrentUiContextMountedEnrichment,
            focusEligible = true,
        ) => React.createElement(
            CurrentUiContextTestProvider,
            null,
            React.createElement(
                PluginSurfaceFocusEligibilityProvider,
                {
                    active: focusEligible,
                    currentUiContextActive: focusEligible,
                    children: React.createElement(BuiltInCurrentUiContextSurface, { enrichment }),
                },
            ),
            React.createElement(CurrentUiContextReaderProbe, { onReader: (next) => { reader = next; } }),
        );
        const screen = await renderScreen(renderCurrentSurface(issueA));
        const currentReader = requireCurrentUiContextReader(reader);
        const retiredCommandId = currentReader.readCurrentUiContext()?.commands[0]?.id ?? '';
        await screen.update(renderCurrentSurface(issueB));
        const commandId = currentReader.readCurrentUiContext()?.commands[0]?.id ?? '';
        expect(commandId).not.toBe('');
        expect(currentReader.readCurrentUiContext()?.entity).toEqual({ kind: 'issue', label: 'Issue B' });
        expect(currentReader.resolveCurrentUiCommand(retiredCommandId)).toBeNull();
        const retiredSignal = currentReader.resolveCurrentUiCommand(commandId)?.retirementSignal;
        const observedSnapshots: Array<string | null> = [];
        const unsubscribe = currentReader.subscribe(() => {
            observedSnapshots.push(currentReader.readCurrentUiContext()?.entity?.label ?? null);
        });

        await act(async () => {
            hostView.focused = false;
            setNativeAppState('background');
        });
        await screen.update(renderCurrentSurface(issueB, false));
        expect(currentReader.readCurrentUiContext()).toBeNull();
        expect(currentReader.resolveCurrentUiCommand(commandId)).toBeNull();
        expect(observedSnapshots.at(-1)).toBeNull();

        await act(async () => {
            hostView.focused = true;
            setNativeAppState('active');
        });
        await screen.update(renderCurrentSurface(issueB, true));
        const restoredCommandId = currentReader.readCurrentUiContext()?.commands[0]?.id ?? '';
        expect(currentReader.readCurrentUiContext()?.entity).toEqual({ kind: 'issue', label: 'Issue B' });
        expect(restoredCommandId).not.toBe('');
        expect(restoredCommandId).not.toBe(commandId);
        expect(currentReader.resolveCurrentUiCommand(commandId)).toBeNull();
        expect(retiredSignal).toBeInstanceOf(AbortSignal);
        expect(retiredSignal?.aborted).toBe(true);
        expect(currentReader.resolveCurrentUiCommand(restoredCommandId)?.retirementSignal?.aborted).toBe(false);

        unsubscribe();
        await screen.unmount();
    });

    it('preserves one begun navigation success after the provider lifecycle seam retires the native record', async () => {
        let reader: CurrentUiContextReader | null = null;
        const issue: CurrentUiContextMountedEnrichment = {
            entity: { kind: 'issue', label: 'Issue B' },
            commands: [{
                title: 'Open C',
                command: {
                    kind: 'openSurface',
                    destination: { pluginId: 'triage', localId: 'issues' },
                    input: { issueNumber: 3 },
                },
            }],
        };
        const renderCurrentSurface = () => React.createElement(
            CurrentUiContextTestProvider,
            null,
            React.createElement(
                PluginSurfaceFocusEligibilityProvider,
                {
                    active: true,
                    currentUiContextActive: true,
                    children: React.createElement(BuiltInCurrentUiContextSurface, { enrichment: issue }),
                },
            ),
            React.createElement(CurrentUiContextReaderProbe, { onReader: (next) => { reader = next; } }),
        );
        const screen = await renderScreen(renderCurrentSurface());
        const currentReader = requireCurrentUiContextReader(reader);
        const commandId = currentReader.readCurrentUiContext()?.commands[0]?.id ?? '';
        const navigationSettlement = createDeferred<{ ok: true }>();
        const openSurface = vi.fn(() => navigationSettlement.promise);
        const port = createCurrentUiContextVoiceToolPort({
            reader: currentReader,
            readProjection: () => null,
            readNavigationBinding: () => ({ targetKind: 'app' as const, openSurface, registerOwner: () => () => undefined }),
        });
        const invokeCurrentUiCommand = port.invokeCurrentUiCommand;
        if (!invokeCurrentUiCommand) throw new Error('Current UI command invoker was not mounted');

        const pendingInvocation = invokeCurrentUiCommand({ commandId });
        expect(openSurface).toHaveBeenCalledTimes(1);
        expect(openSurface).toHaveBeenCalledWith({
            destination: { pluginId: 'triage', localId: 'issues' },
            input: { issueNumber: 3 },
        });

        await act(async () => {
            setNativeAppState('background');
        });
        expect(currentReader.readCurrentUiContext()).toBeNull();
        expect(currentReader.resolveCurrentUiCommand(commandId)).toBeNull();

        await act(async () => {
            setNativeAppState('active');
        });
        const refreshedCommandId = currentReader.readCurrentUiContext()?.commands[0]?.id ?? '';
        expect(refreshedCommandId).not.toBe('');
        expect(refreshedCommandId).not.toBe(commandId);
        expect(currentReader.resolveCurrentUiCommand(commandId)).toBeNull();
        expect(currentReader.resolveCurrentUiCommand(refreshedCommandId)).not.toBeNull();
        await screen.unmount();

        await expect(invokeCurrentUiCommand({ commandId })).resolves.toEqual({
            ok: false,
            code: 'unavailable',
        });
        expect(openSurface).toHaveBeenCalledTimes(1);

        navigationSettlement.resolve({ ok: true });
        await expect(pendingInvocation).resolves.toEqual({ ok: true });
        expect(openSurface).toHaveBeenCalledTimes(1);
    });
});
