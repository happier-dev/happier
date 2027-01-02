// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { afterAll, expect, it, vi } from 'vitest';

import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { SUPPORTED_LANGUAGE_CODES, type SupportedLanguage } from '@/text/_all';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// The glyph takes part of each control's width.
vi.unmock('@/components/ui/icons/Icon');
installWebLayoutBridge();

const { Item } = await import('@/components/ui/lists/Item');
const { Switch } = await import('@/components/ui/forms/Switch');
const { FieldCardRowsContext, ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
const { readLocalConversationVoiceSettings, voiceSettingsDefaults, writeLocalConversationVoiceSettings } = await import('@/sync/domains/settings/voiceSettings');
const { DaemonModelPackRow } = await import('./modelCatalog/DaemonModelPackRow');
const { VoiceConversationStartSection } = await import('./VoiceConversationStartSection');
afterAll(() => setPreferredLanguageFromSettings('en'));

async function speak(language: SupportedLanguage) {
    await preloadTranslations(language);
    setPreferredLanguageFromSettings(language);
}

const ROW_INSET = HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx;

async function measure(element: React.ReactElement, width: number, texts: readonly string[], shot: string) {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const shots = process.env.HAPPIER_TEST_WEB_LAYOUT_SHOTS;
    try {
        await act(async () => root.render(<View style={{ width }}><ListPresentationProvider value="page">{element}</ListPresentationProvider></View>));
        return await measureWebLayout(host, { viewport: { width, height: 300 }, texts: [...texts], settle: (replay) => act(replay),
            ...(shots ? { screenshotPath: `${shots}/${shot}-${width}.png` } : {}) });
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
}

// LIVE-21a: on a German phone the model's bin stood on the card's edge, past the fields above it.
it.each<{ language: SupportedLanguage; width: number }>([
    { language: 'de', width: 314 }, { language: 'en', width: 314 }, { language: 'de', width: 638 },
])('keeps a model\'s Update and bin inside its card in $language at $width px', async ({ language, width }) => {
    await speak(language);
    const layout = await measure(
        <FieldCardRowsContext.Provider value>
            <View><DaemonModelPackRow actionInFlight={false} onSetDefault={() => undefined} onInstall={() => undefined} onRemove={() => undefined}
                row={{ packId: 'pack', kind: 'stt_sherpa', displayName: 'Parakeet v3', model: 'parakeet', state: 'ready', progress: null, lastError: null,
                    loadedArtifactBytes: null, languages: Array.from({ length: 25 }, (_, index) => `l${index}`), downloadBytes: 670_000_000, inUse: null,
                    canSetDefault: true, isDefault: true, canInstall: true, removal: 'common.remove', licenseReview: null, sourcePluginId: null }} /></View>
        </FieldCardRowsContext.Provider>, width, [t('common.update')], `model-${language}`);
    const update = layout.rect('voice-model-install-pack');
    const bin = layout.rect('voice-model-remove-pack');
    expect(layout.textRects(t('common.update'))[0]?.clipped).toBe(false);
    expect(update.right).toBeLessThanOrEqual(bin.left);
    expect(bin.right).toBeLessThanOrEqual(width - ROW_INSET);
}, 60_000);

it('keeps a switch beside its words in the same card on a phone', async () => {
    await speak('de');
    const title = t('settingsVoice.local.conversation.agentMachine.allowTeleportTitle');
    const layout = await measure(
        <FieldCardRowsContext.Provider value>
            <View><Item testID="row" title={title} subtitle={t('settingsVoice.local.conversation.agentMachine.teleportEnabledSubtitle')} subtitleLines={0}
                rightElement={<Switch testID="switch" value onValueChange={() => undefined} />} rightElementOutsidePressable
                onPress={() => undefined} showChevron={false} /></View>
        </FieldCardRowsContext.Provider>, 314, [title], 'switch-de');
    const control = layout.rect('switch');
    const words = layout.rect('row');
    expect(control.left).toBeGreaterThanOrEqual(words.right);
    expect(control.right).toBeLessThanOrEqual(314 - ROW_INSET);
    expect((control.top + control.bottom) / 2).toBeLessThan(words.bottom);
}, 60_000);

// LIVE-21a: "Start a new conversation each ti…". 380: a 390 px window less its scroll bar.
it.each(SUPPORTED_LANGUAGE_CODES.flatMap((language) => [380, 720].map((width) => ({ language, width }))))(
    'shows what happens when you start Voice whole in $language at $width px', async ({ language, width }) => {
        await speak(language);
        const defaults = readLocalConversationVoiceSettings(voiceSettingsDefaults);
        for (const [policy, value] of [['new', t('settingsVoice.local.conversation.rootSessionPolicy.newTitle')],
            ['continue', t('settingsVoice.local.conversation.rootSessionPolicy.continueTitle')]] as const) {
            const voice = { ...writeLocalConversationVoiceSettings(voiceSettingsDefaults, { ...defaults, conversationMode: 'agent',
                agent: { ...defaults.agent, rootSessionPolicy: policy } }), providerId: 'local_conversation' as const };
            const layout = await measure(<VoiceConversationStartSection voice={voice} setVoice={() => undefined} />, width, [value], `start-${policy}-${language}`);
            expect(layout.textRects(value).map((rect) => rect.clipped), value).toEqual([false]);
        }
    }, 60_000);
