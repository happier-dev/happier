import { describe, expect, it, vi } from 'vitest';
import type { DeviceLocale } from './deviceLocales';

const mocks = vi.hoisted(() => ({
    getDeviceLocales: vi.fn<() => readonly DeviceLocale[]>(() => [{ languageCode: 'en', languageScriptCode: null, languageTag: 'en-US' }]),
}));

vi.mock('./deviceLocales', () => ({
    getDeviceLocales: mocks.getDeviceLocales,
}));

describe('text/i18n device locale resolution', () => {
    it.each([
        { language: 'de', device: 'en-US', expected: '1.234 Nachrichten' },
        { language: 'en', device: 'de-DE', expected: '1,234 messages' },
    ] as const)('formats $language translation counts on a $device device', async ({ language, device, expected }) => {
        vi.resetModules();
        const locales = mocks.getDeviceLocales.mockReturnValue([
            { languageCode: device.slice(0, 2), languageScriptCode: null, languageTag: device },
        ]);
        // Node's implicit Intl default does not come from the simulated device.
        const originalToLocaleString = Number.prototype.toLocaleString;
        const numberFormat = vi.spyOn(Number.prototype, 'toLocaleString').mockImplementation(function (
            this: number, locales, options,
        ) {
            return originalToLocaleString.call(this, locales ?? device, options);
        });
        try {
            const text = await import('./i18n');
            await text.preloadTranslationsForSettings(language);
            text.setPreferredLanguageFromSettings(language);
            expect(text.t('usage.messagesCaption', { count: 1234 })).toBe(expected);
        } finally {
            numberFormat.mockRestore();
            locales.mockImplementation(() => [{ languageCode: 'en', languageScriptCode: null, languageTag: 'en-US' }]);
        }
    });

    it('shows Machine storage sizes in the App locale', async () => {
        vi.resetModules();
        const text = await import('./i18n');
        const { formatMachineBytes } = await import('@/components/machines/vitals/machineVitalsPresentation');
        await text.preloadTranslationsForSettings('de');
        text.setPreferredLanguageFromSettings('de');
        expect(formatMachineBytes(1_500_000, 'storage')).toBe('1,5 MB');
    });

    it('caches the resolved device language instead of reading device locales for every translation', async () => {
        // The shared test setup has loaded the text with the real device locales.
        vi.resetModules();
        const { t, tLoose } = await import('./i18n');

        expect(t('tabs.inbox')).toBe('Inbox');
        expect(tLoose('tabs.settings')).toBe('Settings');
        expect(t('common.error')).toBe('Error');

        expect(mocks.getDeviceLocales).toHaveBeenCalledTimes(1);
    });

    it.each([
        { tag: 'es', code: 'es', script: null, expected: 'es' },
        { tag: 'zh-TW', code: 'zh', script: null, expected: 'zh-Hant' },
        { tag: 'zh-HK', code: 'zh', script: null, expected: 'zh-Hant' },
        { tag: 'zh-MO', code: 'zh', script: null, expected: 'zh-Hant' },
        { tag: 'zh-Hans-HK', code: 'zh', script: 'Hans', expected: 'zh-Hans' },
        { tag: 'zh-@', code: 'zh', script: 'Hant', expected: 'zh-Hant' },
    ] as const)('paints the $expected translation at cold boot on a $tag device', async ({ tag, code, script, expected }) => {
        vi.resetModules();
        mocks.getDeviceLocales.mockReturnValue([{ languageCode: code, languageScriptCode: script, languageTag: tag }]);
        try {
            const text = await import('./i18n');
            const { runAppBootSequence } = await import('@/boot/runAppBootSequence');
            let firstPaint: { language: string; copy: string } | undefined;
            await runAppBootSequence({
                loadFonts: async () => {},
                sodiumReady: Promise.resolve(),
                resolveCredentials: async () => null,
                prepareWarmCache: async () => {},
                prepareSessionDrafts: async () => {},
                prepareTranslations: () => text.preloadTranslations(),
                restoreSync: null,
                onReady: () => { firstPaint = { language: text.getPreferredLanguage(), copy: text.t('tabs.inbox') }; },
            });
            expect(firstPaint).toEqual({ language: expected, copy: text.getTranslationValue('tabs.inbox', expected) });
            expect(firstPaint?.copy).not.toBe('Inbox');
            expect(text.t('agentInput.connectedServiceLabel.gemini')).toBe('Google Gemini');
        } finally {
            mocks.getDeviceLocales.mockReturnValue([{ languageCode: 'en', languageScriptCode: null, languageTag: 'en-US' }]);
        }
    });
});
