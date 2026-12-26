import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderSettingsView as renderBaseSettingsView, standardCleanup } from '@/dev/testkit';
import 'fake-indexeddb/auto';
import { getCurrentAuth, InjectedAuthProvider } from '@/auth/context/AuthContext';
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
    confirm: vi.fn(async () => true),
    alert: vi.fn(),
    reloadApp: vi.fn(),
    loadGerman: vi.fn<() => Promise<void>>(),
}));

// The web's locale transport can be slow or fail independently of the settings write.
vi.mock('@/text/localeBundleLoaders', async (importOriginal) => {
    const real = await importOriginal<typeof import('@/text/localeBundleLoaders')>();
    return { loadLocaleBundle: async (language: Parameters<typeof real.loadLocaleBundle>[0]) => {
        if (language === 'ja') throw new Error('Failed to fetch dynamically imported module');
        if (language === 'de') await shared.loadGerman();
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
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
        }) });
    const credentials = account.credentials;
    const wrapper = ({ children }: React.PropsWithChildren) => <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>;
    const screen = await renderBaseSettingsView(element, { wrapper });
    await flushHookEffects();
    return screen;
}

afterEach(async () => {
    standardCleanup();
    await account?.dispose();
    account = undefined;
    storage.setState(initialStorage, true);
});

vi.mock('expo-localization', () => ({
    getLocales: () => [{ languageTag: 'fr-FR' }],
}));

vi.mock('@/hooks/inbox/useUpdates', () => ({
    useUpdates: () => ({ reloadApp: shared.reloadApp }),
}));

beforeEach(() => {
    standardCleanup();
    shared.preferredLanguage = 'en';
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
        expect(radios.filter((node) => node.props.accessibilityChecked === true).map((node) => node.props.title)).toEqual(['English']);
        // A language shown in its own name also says which language it is in the viewer's terms.
        expect(radios.find((node) => node.props.title === 'Deutsch')?.props.subtitle).toBe('German');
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

    it('saves German before waiting for its words, so refreshing can recover the choice', async () => {
        let release!: () => void;
        const bundle = new Promise<void>(resolve => { release = resolve; });
        shared.loadGerman.mockReturnValueOnce(bundle);
        const { default: LanguageSettingsScreen } = await import('@/app/(app)/settings/language');
        const screen = await renderSettingsView(React.createElement(LanguageSettingsScreen));

        const press = screen.pressByTestIdAsync('settings-language-option-de');
        try {
            await vi.waitFor(() => expect(shared.loadGerman).toHaveBeenCalled());
            expect(loadPendingAccountSettings(account!.scope).preferredLanguage
                ?? account!.persistedSettings.preferredLanguage).toBe('de');
            expect(shared.reloadApp).not.toHaveBeenCalled();
        } finally {
            release();
            await press;
        }
        await vi.waitFor(() => expect(shared.reloadApp).toHaveBeenCalled());
    });

    it('keeps the saved choice and warns when the new language cannot be loaded', async () => {
        const { default: LanguageSettingsScreen } = await import('@/app/(app)/settings/language');
        const screen = await renderSettingsView(React.createElement(LanguageSettingsScreen));

        await screen.pressByTestIdAsync('settings-language-option-ja');

        await vi.waitFor(() => expect(shared.alert).toHaveBeenCalledWith('common.error', 'settingsLanguage.loadFailed'));
        expect(shared.reloadApp).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(account!.persistedSettings.preferredLanguage).toBe('ja'));
        expect(storage.getState().settings.preferredLanguage).toBe('ja');
    });
});
