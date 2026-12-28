import { describe, expect, it } from 'vitest';

import { en } from './translations/en';
import { hasTranslation, preloadTranslations, setPreferredLanguageFromSettings, t, tLoose, type TranslationKey, type TranslationKeyNoParams, type TranslationParams } from './i18n';

const declaredPluginTranslationKey: TranslationKey = 'plugins.inspector.title';
const declaredAgentConnectedServiceKey: TranslationKey = 'agentInput.connectedServiceLabel.gemini';
// @ts-expect-error Plugin-local keys remain closed to manifest-declared generated translations.
const undeclaredPluginTranslationKey: TranslationKey = 'plugins.fixture.undeclared';
void undeclaredPluginTranslationKey;

// These calls exercise the checked API without evaluating the invalid calls at runtime.
function checkTranslationTypes(
    plainKey: TranslationKeyNoParams,
    anyKey: TranslationKey,
    key: 'sessionBoard.views.reconciled' | 'identityAdministration.githubRemoveInstallationFor' | 'plugins.inspector.title',
) {
    t(plainKey);
    t(anyKey);
    t('plugins.inspector.title');
    t('sessionBoard.views.reconciled', { title: 'Board' });
    const params: TranslationParams<typeof key> = { title: 'Board', name: 'GitHub' };
    t(key, params);

    const translate = t;
    // @ts-expect-error Unknown host keys are rejected.
    translate('sessionBoard.views.unknown');
    // @ts-expect-error Branches are not translation leaves.
    translate('sessionBoard.views');
    // @ts-expect-error This key requires interpolation params.
    t('sessionBoard.views.reconciled');
    // @ts-expect-error The value must match the declared interpolation type.
    t('sessionBoard.views.reconciled', { title: 42 });
    // @ts-expect-error Extra interpolation fields are rejected on object literals.
    t('sessionBoard.views.reconciled', { title: 'Board', name: 'GitHub' });
    // @ts-expect-error A key union requires params for all of its interpolated members.
    t(key, { title: 'Board' });
    // @ts-expect-error Plain text does not accept params.
    t('tabs.inbox', {});
    // @ts-expect-error Bundled plugin keys do not accept params.
    t('plugins.inspector.title', {});
    // @ts-expect-error An interpolated key cannot inhabit the no-params union.
    const interpolatedKey: TranslationKeyNoParams = 'sessionBoard.views.reconciled';
    void interpolatedKey;
}
void checkTranslationTypes;

describe('text/i18n', () => {
    it('translates the default language and nested function entries', () => {
        expect(t('tabs.inbox')).toBe(en.tabs.inbox);
        expect(t('promptLibrary.profileStacksSubtitle', { count: 2 })).toBe(en.promptLibrary.profileStacksSubtitle({ count: 2 }));
        expect(tLoose('tabs.inbox')).toBe(en.tabs.inbox);
    });

    it('pluralizes unloaded remote images in the selected language', async () => {
        const label = (count: number) => t('files.viewer.remoteImages', { count });
        try {
            await preloadTranslations('de');
            setPreferredLanguageFromSettings('de');
            expect(label(1)).toBe('1 externes Bild nicht geladen');
            expect(label(2)).toBe('2 externe Bilder nicht geladen');
            await preloadTranslations('pl');
            setPreferredLanguageFromSettings('pl');
            expect(label(1)).toContain('obraz zdalny');
            expect(label(2)).toContain('obrazy zdalne');
            expect(label(12)).toContain('obrazów zdalnych');
            await preloadTranslations('ru');
            setPreferredLanguageFromSettings('ru');
            expect(label(21)).toContain('внешнее изображение');
            expect(label(22)).toContain('внешних изображения');
            expect(label(11)).toContain('внешних изображений');
        } finally {
            setPreferredLanguageFromSettings('en');
        }
    });

    it('pluralizes the review completion suffix by the total engines being counted', () => {
        // The suffix follows “0 of 1”, so the total determines singular/plural.
        expect(t('reviewWalkthrough.enginesFinished', { count: 1 })).toBe('engine finished');
        expect(t('reviewWalkthrough.enginesFinished', { count: 2 })).toBe('engines finished');
    });

    it('resolves manifest-declared bundled plugin translations', () => {
        expect(t(declaredPluginTranslationKey)).toBe('Plugin Inspector');
        expect(hasTranslation(declaredPluginTranslationKey)).toBe(true);
        expect(t(declaredAgentConnectedServiceKey)).toBe('Google Gemini');
        expect(hasTranslation(declaredAgentConnectedServiceKey)).toBe(true);
    });

    it('capitalizes the stand-in for a locked machine only where it starts the sentence', () => {
        const machine = t('machine.thisMachineInSentence');
        expect(t('machineAttention.phrases.memoryCritical', { machine })).toBe('This machine is short on memory');
        expect(t('machineDetailPage.terminalSheetWaitingTitle', { machine })).toBe('Unlocking this machine');
        // A machine's own name is never re-cased.
        expect(t('machineAttention.phrases.memoryCritical', { machine: 'leeroy-mbp' })).toBe('leeroy-mbp is short on memory');
    });

    it('names the unnamed Home so that it reads right at the start of a sentence and inside it', async () => {
        const read = () => [t('settingsAccount.thisHomeTitle'), t('settingsAccount.thisHome')].map((home) => [
            t('settingsAccount.logoutHome', { home }),
            t('sidebarFooter.homeUnreachableTitle', { home }),
            t('homeDeviceApproval.homeLabel', { home }),
        ]);
        expect(read()).toEqual([
            ['Sign out of this Home', 'Can\'t reach this Home', 'Home: This Home'],
            ['Sign out of this Home', 'Can\'t reach this Home', 'Home: This Home'],
        ]);
        await preloadTranslations('de');
        setPreferredLanguageFromSettings('de');
        try {
            expect(read()).toEqual([
                ['Von diesem Home abmelden', 'Dieses Home ist nicht erreichbar', 'Home: Dieses Home'],
                ['Von diesem Home abmelden', 'Dieses Home ist nicht erreichbar', 'Home: Dieses Home'],
            ]);
            // A Home with a name keeps it as it is.
            expect(t('settingsAccount.logoutHome', { home: 'Studio' })).toBe('Von Studio abmelden');
        } finally {
            setPreferredLanguageFromSettings('en');
        }
    });

    it('reports missing keys without throwing', () => {
        expect(hasTranslation('tabs.inbox')).toBe(true);
        expect(hasTranslation('not.a.real.key')).toBe(false);
        expect(tLoose('not.a.real.key')).toBe('not.a.real.key');
    });
});
