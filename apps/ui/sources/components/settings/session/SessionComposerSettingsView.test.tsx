import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveNewSessionAfterSend } from '@/components/sessions/new/modules/newSessionAfterSend';
import { renderSettingsView } from '@/dev/testkit/harness/settingsViewHarness';
import { standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
const account = createProviderSettingsAccountHarness();
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { getPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
const { loadLocalSettings } = await import('@/sync/domains/state/settingsPersistence');
const { createPersistentUiState } = await import('@/sync/domains/state/persistentUiState');
const { readComposerBannerCollapse, writeComposerBannerCollapse } = await import('@/sync/domains/state/composerBannerUiState');
const { ComposerBannerCollapseProvider, useComposerBannerCollapse } = await import('@/components/sessions/composerBanners/ComposerBannerCollapseProvider');

function BannerCollapseProbe() {
    const cli = useComposerBannerCollapse('cliVersionOutdated');
    const usage = useComposerBannerCollapse('usageLimitRecovery');
    return React.createElement('banner-collapse-probe', { cli, usage });
}

function findChoice(screen: Awaited<ReturnType<typeof renderSettingsView>>, testIDPrefix: string) {
    return screen.findAll((node) => node.props?.testIDPrefix === testIDPrefix)[0] ?? null;
}

// Load the real owner after boundaries during collection, outside behavior deadlines.
await import('./SessionComposerSettingsView');
const { Platform } = await import('react-native');
const { act } = await import('react-test-renderer');
describe('SessionComposerSettingsView', () => {
    beforeEach(async () => { await account.restore({ settings: { newSessionDraftEntryMode: 'resumePrevious', sessionInactiveResumePolicy: 'online_only', sessionMessageSendMode: 'agent_queue', sessionBusySteerSendPolicy: 'steer_immediately' } }); });
    afterEach(async () => { standardCleanup(); await account.reset(); });
    it('resets restored hidden banners without publishing a Settings write', async () => {
        const device = getPersistenceStorage();
        device.set('local-settings', JSON.stringify({ sessionComposerCollapsedBannerKinds: { usageLimitRecovery: true } }));
        storage.setState({ localSettings: loadLocalSettings() });
        const { SessionComposerSettingsView } = await import('./SessionComposerSettingsView');
        const screen = await renderSettingsView(React.createElement(SessionComposerSettingsView));
        expect(screen.findAllHostsByTestId('settings-composer-resetHiddenBanners')).toHaveLength(1);
        const write = vi.spyOn(device, 'set');
        try {
            await screen.pressByTestIdAsync('settings-composer-resetHiddenBanners');
            expect(screen.findAllHostsByTestId('settings-composer-resetHiddenBanners')).toHaveLength(0);
            expect(write.mock.calls.filter(([key]) => key === 'local-settings' || key === 'settings' || key.startsWith('account-settings:'))).toHaveLength(0);
            expect(createPersistentUiState('composer-banner-collapse-v1', value => value).read('collapsed')).toEqual({});
        } finally { write.mockRestore(); }
    });
    it('counts remembered hides and clears them without closing an explicitly opened default-closed banner', async () => {
        // The restored Account's settings hydrate after its scope mounts and would replace a local write made before then.
        await vi.waitFor(() => expect(storage.getState().settingsVersion).not.toBeNull());
        storage.getState().applySettingsLocal({ sessionComposerRememberBannerVisibility: true });
        writeComposerBannerCollapse({});
        const { SessionComposerSettingsView } = await import('./SessionComposerSettingsView');
        const screen = await renderSettingsView(React.createElement(ComposerBannerCollapseProvider, null,
            React.createElement(BannerCollapseProbe), React.createElement(SessionComposerSettingsView)));
        const probe = () => screen.findAll(node => String(node.type) === 'banner-collapse-probe')[0]!;
        expect(probe().props.cli.collapsed).toBe(true);
        act(() => probe().props.cli.toggle());
        expect(probe().props.cli.collapsed).toBe(false);
        expect(readComposerBannerCollapse()).toEqual({ cliVersionOutdated: true });
        expect.soft(screen.findAllHostsByTestId('settings-composer-resetHiddenBanners')).toHaveLength(0);

        act(() => probe().props.usage.toggle());
        expect(probe().props.usage.collapsed).toBe(true);
        const reset = screen.findAll(node => node.props.testID === 'settings-composer-resetHiddenBanners'
            && node.props.detail !== undefined)[0]!;
        expect.soft(reset.props.detail).toBe('1');
        await screen.pressByTestIdAsync('settings-composer-resetHiddenBanners');
        expect(probe().props.usage.collapsed).toBe(false);
        expect(probe().props.cli.collapsed).toBe(false);
        expect(readComposerBannerCollapse()).toEqual({ cliVersionOutdated: true });
        expect(screen.findAllHostsByTestId('settings-composer-resetHiddenBanners')).toHaveLength(0);
    });
    it('shows explicit resume and fresh ordinary-entry choices and persists the selection', async () => {
        const { SessionComposerSettingsView } = await import('./SessionComposerSettingsView');
        const screen = await renderSettingsView(React.createElement(SessionComposerSettingsView));
        const draftEntry = findChoice(screen, 'settings-new-session-draft-entry');

        expect(draftEntry?.props.value).toBe('resumePrevious');
        expect(draftEntry?.props.options.map((option: { id: string; label: string }) => [option.id, option.label])).toEqual([
            ['resumePrevious', 'Resume draft'],
            ['alwaysFresh', 'Start fresh'],
        ]);

        await screen.pressByTestIdAsync('settings-new-session-draft-entry:alwaysFresh');
        await vi.waitFor(() => expect(storage.getState().settings.newSessionDraftEntryMode).toBe('alwaysFresh'));
    });

    it('keeps the context default distinct from an explicit Stay with Docked selected', async () => {
        await account.restore({ settings: { newSessionPresentationModeV1: 'docked', newSessionAfterSendV1: null } });
        const { SessionComposerSettingsView } = await import('./SessionComposerSettingsView');
        const screen = await renderSettingsView(<SessionComposerSettingsView />);
        const stored = () => storage.getState().settings.newSessionAfterSendV1;
        const homeSend = () => resolveNewSessionAfterSend({ configured: stored(), backgroundable: true });

        expect(findChoice(screen, 'settings-new-session-after-send')?.props.value).toBe('default');
        expect(homeSend()).toBe('open');
        await screen.pressByTestIdAsync('settings-new-session-after-send:startAnother');
        await vi.waitFor(() => expect(homeSend()).toBe('startAnother'));
        await screen.pressByTestIdAsync('settings-new-session-after-send:default');
        await vi.waitFor(() => expect(stored()).toBeNull());
    });

    it('offers the inactive-session resume policies and persists changes', async () => {
        const { SessionComposerSettingsView } = await import('./SessionComposerSettingsView');
        const screen = await renderSettingsView(React.createElement(SessionComposerSettingsView));
        const policy = findChoice(screen, 'settings-composer-inactive-resume');

        expect(policy?.props).toMatchObject({
            value: 'online_only',
            title: 'Automatic resume after sending',
        });
        expect(policy?.props.options.map((option: { id: string }) => option.id)).toEqual(['when_available', 'online_only', 'manual']);

        await screen.pressByTestIdAsync('settings-composer-inactive-resume:when_available');
        await vi.waitFor(() => expect(storage.getState().settings.sessionInactiveResumePolicy).toBe('when_available'));
    });

    it('opens on the stored answer and leaves both stored keys as they were', async () => {
        // The pair-by-pair mapping is the resolver's table test in submitMode.test.ts; this proves the page shows it and writes nothing.
        const { SessionComposerSettingsView } = await import('./SessionComposerSettingsView');
        const screen = await renderSettingsView(React.createElement(SessionComposerSettingsView));
        expect(findChoice(screen, 'settings-composer-send-mode')?.props.value).toBe('add_to_turn');
        const { sessionMessageSendMode, sessionBusySteerSendPolicy } = storage.getState().settings;
        expect({ sessionMessageSendMode, sessionBusySteerSendPolicy }).toEqual({ sessionMessageSendMode: 'agent_queue', sessionBusySteerSendPolicy: 'steer_immediately' });
    });
    it('offers one choice for sends while the agent works and writes both stored keys together', async () => {
        const { SessionComposerSettingsView } = await import('./SessionComposerSettingsView');
        const screen = await renderSettingsView(React.createElement(SessionComposerSettingsView));
        const stored = () => {
            const { sessionMessageSendMode, sessionBusySteerSendPolicy } = storage.getState().settings;
            return { sessionMessageSendMode, sessionBusySteerSendPolicy };
        };

        // The legacy "Queue in agent" value with steering takes the same path as the default: add to the turn.
        const choice = findChoice(screen, 'settings-composer-send-mode');
        expect(choice?.props.value).toBe('add_to_turn');
        expect(choice?.props.options.map((option: { id: string }) => option.id)).toEqual(['add_to_turn', 'wait_for_turn', 'interrupt']);
        expect(findChoice(screen, 'settings-composer-busy-steer')).toBeNull();
        // Every send passes through Pending first, so its queue settings always apply.
        expect(findChoice(screen, 'settings-composer-pending-drain')?.props.value).toBe('one_at_a_time');
        expect(findChoice(screen, 'settings-composer-pending-timing')?.props.disabled).toBeFalsy();

        await screen.pressByTestIdAsync('settings-composer-send-mode:wait_for_turn');
        await vi.waitFor(() => expect(stored()).toEqual({ sessionMessageSendMode: 'server_pending', sessionBusySteerSendPolicy: 'server_pending' }));
        await screen.pressByTestIdAsync('settings-composer-send-mode:interrupt');
        await vi.waitFor(() => expect(stored()).toEqual({ sessionMessageSendMode: 'interrupt', sessionBusySteerSendPolicy: 'server_pending' }));
        await screen.pressByTestIdAsync('settings-composer-send-mode:add_to_turn');
        await vi.waitFor(() => expect(stored()).toEqual({ sessionMessageSendMode: 'server_pending', sessionBusySteerSendPolicy: 'steer_immediately' }));
    });
    it('offers to queue a message that cannot steer without asking, and keeps the 0.2 choice', async () => {
        const { SessionComposerSettingsView } = await import('./SessionComposerSettingsView');
        const screen = await renderSettingsView(React.createElement(SessionComposerSettingsView));
        const choice = findChoice(screen, 'settings-composer-non-steerable-prompt');
        expect(choice?.props.value).toBe('on');
        expect(choice?.props.options.map((option: { id: string }) => option.id)).toEqual(['on', 'queue_silently', 'off']);
        await screen.pressByTestIdAsync('settings-composer-non-steerable-prompt:queue_silently');
        await vi.waitFor(() => expect(storage.getState().settings.sessionNonSteerableSendPrompt).toBe('queue_silently'));
    });
});


it.each(['ios', 'android'] as const)('offers and saves Docked presentation on %s', async (platform) => {
    const previousOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    try {
        await account.restore({ settings: { newSessionPresentationModeV1: 'auto' } });
        const { SessionComposerSettingsView } = await import('./SessionComposerSettingsView');
        const screen = await renderSettingsView(<SessionComposerSettingsView />);
        expect(findChoice(screen, 'settings-new-session-presentation')?.props.options.map((option: { id: string }) => option.id)).toContain('docked');
        await screen.pressByTestIdAsync('settings-new-session-presentation:docked');
        await act(async () => {
            await vi.waitFor(() => expect(storage.getState().settings.newSessionPresentationModeV1).toBe('docked'));
        });
        expect(findChoice(screen, 'settings-new-session-presentation')?.props.value).toBe('docked');
    } finally {
        standardCleanup(); await account.reset();
        Object.defineProperty(Platform, 'OS', { configurable: true, value: previousOS });
    }
});

it.each(['ios', 'android'] as const)('persists the native New backdrop strength through its rendered control on %s', async platform => {
    const previous = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    try {
        await account.restore({ settings: { newSessionBackdropStrengthV1: 'soft' } });
        const { GlassAppearanceControls } = await import('../appearance/GlassAppearanceControls');
        const screen = await renderSettingsView(<GlassAppearanceControls presentation="tiles" />);
        await screen.pressByTestIdAsync('appearance-new-session-backdrop:rich');
        await act(async () => {
            await vi.waitFor(() => expect(storage.getState().settings.newSessionBackdropStrengthV1).toBe('rich'));
        });
    } finally {
        standardCleanup(); await account.reset();
        Object.defineProperty(Platform, 'OS', { configurable: true, value: previous });
    }
});

it.each([['web', 1], ['ios', 0], ['android', 0]] as const)('offers type-to-focus on %s only where the keyboard handler exists', async (platform, rows) => {
    const previous = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    try {
        await account.restore({ settings: {} });
        const { SessionComposerSettingsView } = await import('./SessionComposerSettingsView');
        const screen = await renderSettingsView(<SessionComposerSettingsView />);
        expect(screen.findAllHostsByTestId('settings-composer-type-to-focus')).toHaveLength(rows);
        if (rows === 0) return;
        expect(storage.getState().localSettings.composerTypeToFocusEnabled).toBe(true);
        act(() => { screen.findRow('settings-composer-type-to-focus')?.props.onPress(); });
        await vi.waitFor(() => expect(storage.getState().localSettings.composerTypeToFocusEnabled).toBe(false));
    } finally {
        standardCleanup(); await account.reset();
        Object.defineProperty(Platform, 'OS', { configurable: true, value: previous });
    }
});
