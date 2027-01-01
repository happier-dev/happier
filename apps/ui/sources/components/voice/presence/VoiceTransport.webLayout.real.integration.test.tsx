// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { buildVoicePresenceFixture } from '@/components/dev/voicePresence/voicePresenceFixtures';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { SUPPORTED_LANGUAGE_CODES, type SupportedLanguage } from '@/text/_all';

import { VoiceTransport } from './VoiceTransport';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// The glyph takes part of each control's width.
vi.unmock('@/components/ui/icons/Icon');
installWebLayoutBridge();
afterAll(() => setPreferredLanguageFromSettings('en'));

async function speak(language: SupportedLanguage) {
    await preloadTranslations(language);
    setPreferredLanguageFromSettings(language);
}

const NOOP = () => {};
const TURN = { canBargeIn: true, onBargeIn: NOOP, canCancelTurn: false, onCancelTurn: NOOP };

/** The row in the card's own room: the popover's 340 less its insets, a 390 px phone's sheet less its own. */
async function measureRow(language: SupportedLanguage, size: 'glance' | 'sheet', sends: boolean) {
    await speak(language);
    const voice = {
        ...buildVoicePresenceFixture('speaking'),
        ...(sends ? { canCommitInput: true, commitInputLabel: t('common.send'), onCommitInput: NOOP } : {}),
    };
    const width = size === 'sheet' ? 350 : 308;
    const words = [t('voicePresence.mute'), t('voicePresence.interrupt'), t('voicePresence.end'), ...(sends ? [t('common.send')] : [])];
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const shots = process.env.HAPPIER_TEST_WEB_LAYOUT_SHOTS;
    try {
        await act(async () => root.render(<View style={{ width }}><VoiceTransport voice={voice} size={size} turn={TURN} testID="row" /></View>));
        const layout = await measureWebLayout(host, {
            viewport: { width, height: 120 }, texts: words, settle: (replay) => act(replay),
            ...(shots ? { screenshotPath: `${shots}/transport-${size}-${sends ? 'send-' : ''}${language}.png` } : {}),
        });
        const controls = ['row-mute', 'row-interrupt', 'row-end', ...(sends ? ['row-send'] : [])].map((id) => layout.rect(id));
        return {
            width,
            controls,
            drawn: words.filter((word) => layout.textRects(word).length > 0),
            cut: words.filter((word) => layout.textRects(word).some((rect) => rect.clipped)),
            tops: new Set(controls.map((rect) => Math.round((rect.top + rect.bottom) / 2))).size,
        };
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
}

describe('the Voice card\'s controls in every language', () => {
    // LIVE-21a: "Unterbr…" on a German phone, "Beenden" alone on a second line in the popover.
    it.each(SUPPORTED_LANGUAGE_CODES.flatMap((language) => (['glance', 'sheet'] as const).flatMap((size) => [false, true].map((sends) => ({ language, size, sends })))))(
        'keeps one row of whole words in $language on the $size (Send: $sends)', async ({ language, size, sends }) => {
            const row = await measureRow(language, size, sends);
            expect(row.cut).toEqual([]);
            expect(row.tops).toBe(1);
            for (const control of row.controls) expect(control.right).toBeLessThanOrEqual(row.width);
            // Only Mute and End may stand as their named wells.
            expect(row.drawn).toContain(t('voicePresence.interrupt'));
            if (language === 'en' && !sends) {
                expect(row.drawn).toHaveLength(3);
                if (size === 'sheet') expect(Math.max(...row.controls.map((rect) => rect.width)) - Math.min(...row.controls.map((rect) => rect.width))).toBeLessThan(4);
            }
        }, 60_000);
});
