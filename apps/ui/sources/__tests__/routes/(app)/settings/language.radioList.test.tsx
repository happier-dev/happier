import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderSettingsView as renderBaseSettingsView, standardCleanup } from '@/dev/testkit';
import { renderWithBoundAccountSettings } from '@/dev/testkit/harness/renderWithBoundAccountSettings';
import 'fake-indexeddb/auto';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { getCurrentAuth } from '@/auth/context/AuthContext';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storageStore';
import { loadPendingAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { installSessionSettingsEntryModuleMocks } from './sessionSettingsEntryTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const shared = vi.hoisted(() => ({
    preferredLanguage: null as string | null,
    refuseWrite: false,
    confirm: vi.fn(async () => true),
    alert: vi.fn(),
    reloadApp: vi.fn(),
    waitForItalian: undefined as Promise<void> | undefined,
}));

// Only the locale file transport is faked (a network fetch on the web): Japanese cannot be fetched, the rest load.
vi.mock('@/text/localeBundleLoaders', async (importOriginal) => {
    const real = await importOriginal<typeof import('@/text/localeBundleLoaders')>();
    return { loadLocaleBundle: async (language: Parameters<typeof real.loadLocaleBundle>[0]) => {
        if (language === 'ja') throw new Error('Failed to fetch dynamically imported module');
        if (language === 'it') await shared.waitForItalian;
        return real.loadLocaleBundle(language);
    } };
});

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
const initialStorage = storage.getState();
let account: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | undefined;
// Locale transformation belongs to fixture preparation, not the admitted write contract.
const { preloadTranslationsForSettings, areTranslationsReadyForSettings } = await import('@/text/i18n');
await preloadTranslationsForSettings('fr');

async function renderSettingsView(element: React.ReactElement) {
    account = await createSecretSettingsTestHarness({ token: createAccountTokenForTests('account-a', { currentAccount: true }),
        sharedEnabled: false, settings: settingsParse({ preferredLanguage: shared.preferredLanguage,
            actionsSettingsV1: shared.refuseWrite
                ? { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } }
                : { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
        }) });
    return renderWithBoundAccountSettings(renderBaseSettingsView, element, account);
}

afterEach(async () => {
    standardCleanup();
    await account?.dispose();
    account = undefined;
    storage.setState(initialStorage, true);
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { confirm: shared.confirm, alert: shared.alert } }).module;
});

vi.mock('expo-localization', () => ({
    getLocales: () => [{ languageTag: 'fr-FR' }],
}));

vi.mock('@/hooks/inbox/useUpdates', () => ({
    useUpdates: () => ({ reloadApp: shared.reloadApp }),
}));

beforeEach(() => {
    standardCleanup();
    shared.preferredLanguage = 'de';
    shared.refuseWrite = false;
    shared.confirm.mockClear();
    shared.alert.mockClear();
    shared.reloadApp.mockReset();
    installSessionSettingsEntryModuleMocks({
        textModule: async () => {
            const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
            return createTextModuleMock({ translate: (key) => key });
        },
        modalModule: async () => {
            const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
            return createModalModuleMock({ spies: { confirm: shared.confirm, alert: shared.alert } }).module;
        },
    });
});

describe('Features settings write feedback', () => {
    it('shows one refusal for a feature toggle and for the experimental switch without changing either preference', async () => {
        shared.refuseWrite = true;
        const { WorkspaceRouteBody: FeaturesScreen } = await import('@/app/(app)/settings/features');
        const { Switch } = await import('@/components/ui/forms/Switch');
        const screen = await renderSettingsView(<FeaturesScreen />);
        const switches = screen.findAllByType(Switch);
        const feature = switches.find(node => node.props.testID?.startsWith('settings-feature-toggle-') && !node.props.disabled);
        const experiments = switches.find(node => node.props.testID === 'settings-feature-experiments-toggle');
        for (const [index, control] of [feature, experiments].entries()) {
            expect(control).toBeDefined();
            const wasEnabled = control!.props.value;
            await control!.props.onValueChange(!wasEnabled);
            await vi.waitFor(() => expect(shared.alert).toHaveBeenCalledTimes(index + 1));
            expect(control!.props.value).toBe(wasEnabled);
        }
        expect(account?.settingsWrites).toEqual([]);
    });
});

describe('Language settings', () => {
    it('offers the languages as one radio group with only the current language checked', async () => {
        const { default: LanguageSettingsScreen } = await import('@/app/(app)/settings/language');
        const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
        const { Item } = await import('@/components/ui/lists/Item');
        const screen = await renderSettingsView(React.createElement(LanguageSettingsScreen));

        const group = screen.findAllByType(ItemGroup).find((node) => node.props.accessibilityRole === 'radiogroup');
        expect(group).toBeTruthy();
        const radios = screen.findAllByType(Item).filter((node) => node.props.accessibilityRole === 'radio');
        expect(radios.length).toBeGreaterThan(2);
        expect(radios.filter((node) => node.props.accessibilityChecked === true).map((node) => node.props.title)).toEqual(['Deutsch']);
        // A language shown in its own name also says which language it is in the viewer's terms.
        expect(radios.find((node) => node.props.title === 'Deutsch')?.props.subtitle).toBe('German');
    });

    it('presents a refused change once and keeps the selected language', async () => {
        shared.refuseWrite = true;
        const { default: LanguageSettingsScreen } = await import('@/app/(app)/settings/language');
        const { Item } = await import('@/components/ui/lists/Item');
        const screen = await renderSettingsView(<LanguageSettingsScreen />);
        await screen.pressByTestIdAsync('settings-language-option-fr');
        await vi.waitFor(() => expect(shared.alert).toHaveBeenCalledTimes(1));
        expect(screen.findAllByType(Item).find(node => node.props.testID === 'settings-language-option-de')
            ?.props.accessibilityChecked).toBe(true);
        expect(account?.settingsWrites).toEqual([]);
        expect(shared.reloadApp).not.toHaveBeenCalled();
    });

    it('changes the language through the admitted preference without a second confirmation', async () => {
        const { default: LanguageSettingsScreen } = await import('@/app/(app)/settings/language');
        const { Item } = await import('@/components/ui/lists/Item');
        const screen = await renderSettingsView(React.createElement(LanguageSettingsScreen));

        const french = screen.findAllByType(Item).find((node) => node.props.title === 'Français');
        expect(getCurrentAuth()?.isAuthenticated).toBe(true);
        expect(areTranslationsReadyForSettings('fr')).toBe(true);
        expect(getActiveServerAccountScope()).toEqual(account?.scope);
        expect(storage.getState().settingsScope).toEqual(account?.scope);
        expect(french).toBeTruthy();
        const respond = account!.request.getMockImplementation();
        if (!respond) throw new Error('Settings HTTP fixture is unavailable');
        let publishWrite!: (response: Response) => void;
        const writeCompleted = new Promise<Response>(resolve => { publishWrite = resolve; });
        account!.request.mockImplementation(async (input, init) => {
            const response = await respond(input, init);
            if (new URL(String(input)).pathname === '/v2/account/settings' && init?.method === 'POST') publishWrite(response);
            return response;
        });
        shared.reloadApp.mockImplementation(() => ({
            // The change waits on this device, so the reloaded App reads it before the Home has it.
            waitingLanguage: loadPendingAccountSettings(account!.scope).preferredLanguage,
            projectedLanguage: storage.getState().settings.preferredLanguage,
        }));
        await screen.pressByTestIdAsync('settings-language-option-fr');

        expect(shared.confirm).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(shared.reloadApp).toHaveReturnedWith({
            waitingLanguage: 'fr', projectedLanguage: 'fr',
        }));
        expect((await writeCompleted).ok).toBe(true);
        expect(account!.persistedSettings.preferredLanguage).toBe('fr');
    });

    it('keeps the last language when an earlier choice finishes loading later', async () => {
        const { default: LanguageSettingsScreen } = await import('@/app/(app)/settings/language');
        const { Item } = await import('@/components/ui/lists/Item');
        const screen = await renderSettingsView(React.createElement(LanguageSettingsScreen));
        const italian = createDeferred<void>();
        shared.waitForItalian = italian.promise;
        const option = (language: string) => screen.findAllByType(Item)
            .find(node => node.props.testID === `settings-language-option-${language}`);
        let earlierPress: Promise<unknown> | undefined;
        await React.act(async () => { earlierPress = Promise.resolve(option('it')!.props.onPress()); });
        try {
            await screen.pressByTestIdAsync('settings-language-option-fr');
            await vi.waitFor(() => expect(account!.persistedSettings.preferredLanguage).toBe('fr'));
        } finally {
            await React.act(async () => {
                italian.resolve();
                await earlierPress;
            });
            shared.waitForItalian = undefined;
        }

        expect(account!.persistedSettings.preferredLanguage).toBe('fr');
        expect(storage.getState().settings.preferredLanguage).toBe('fr');
        expect(option('fr')?.props.accessibilityChecked).toBe(true);
        expect(shared.reloadApp).toHaveBeenCalledTimes(1);
    });

    it('keeps the current language and the saved choice, and says so, when the new language cannot be loaded', async () => {
        const { default: LanguageSettingsScreen } = await import('@/app/(app)/settings/language');
        const screen = await renderSettingsView(React.createElement(LanguageSettingsScreen));

        await screen.pressByTestIdAsync('settings-language-option-ja');

        expect(shared.alert).toHaveBeenCalledWith('common.error', 'settingsLanguage.loadFailed');
        expect(shared.reloadApp).not.toHaveBeenCalled();
        expect(account!.persistedSettings.preferredLanguage).toBe('de');
        expect(storage.getState().settings.preferredLanguage).toBe('de');

        await screen.pressByTestIdAsync('settings-language-option-fr');
        await vi.waitFor(() => expect(account!.persistedSettings.preferredLanguage).toBe('fr'));
        expect(shared.reloadApp).toHaveBeenCalledTimes(1);
    });
});
