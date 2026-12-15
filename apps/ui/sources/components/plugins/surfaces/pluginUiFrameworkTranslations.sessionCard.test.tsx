import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { createHostApiStub, createSurfaceContext } from '../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));

import { SessionCard } from '@happier-dev/plugin-ui';
import { PluginUiProvider } from '@happier-dev/plugin-ui/advanced';
import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { resolvePluginUiFrameworkTranslations } from './pluginUiFrameworkTranslations';

describe('hosted Session card read facts', () => {
    it('delivers localized partial-round status and quality with the score and range intact', async () => {
        const previous = getPreferredLanguage();
        await preloadTranslations('fr');
        setPreferredLanguageFromSettings('fr');
        try {
            const words = resolvePluginUiFrameworkTranslations();
            const range = '0123456..abcdef0';
            const status = words['happier.plugin-ui.review.status.range']?.replace('{range}', range);
            const quality = words['happier.plugin-ui.review.glance.rangeQuality']?.replace('{score}', '4').replace('{range}', range);
            expect(status).toContain(range);
            expect(status).not.toBe(`New commits · ${range}`);
            expect(quality).toContain(range);
            expect(quality).toContain('4/5');
            expect(quality).not.toBe(`Range quality 4/5 · ${range}`);
        } finally { setPreferredLanguageFromSettings(previous); }
    });

    it('carries the canonical localized Review glance and its singular and plural counts to a plugin', async () => {
        const previous = getPreferredLanguage();
        await preloadTranslations('fr');
        setPreferredLanguageFromSettings('fr');
        try {
            const words = resolvePluginUiFrameworkTranslations();
            const expected = t('reviewWalkthrough.detail.glanceAllDecided');
            expect(expected).not.toBe('Every finding is decided');
            expect(words['happier.plugin-ui.review.glance.allDecided']).toBe(expected);
            expect(words['happier.plugin-ui.review.glance.toDecide.one']).toBe(t('reviewWalkthrough.detail.glanceToDecide', { count: 1 }));
            expect(words['happier.plugin-ui.review.glance.toDecide.other']?.replace('{count}', '3'))
                .toBe(t('reviewWalkthrough.detail.glanceToDecide', { count: 3 }));
            expect(words['happier.plugin-ui.review.glance.findingsCount.one']).toBe(t('reviewWalkthrough.detail.findingsCount', { count: 1 }));
            expect(words['happier.plugin-ui.review.glance.findingsCount.other']?.replace('{count}', '7'))
                .toBe(t('reviewWalkthrough.detail.findingsCount', { count: 7 }));
        } finally { setPreferredLanguageFromSettings(previous); }
    });

    it('carries the localized value change sentence (ValueChange) to a plugin', async () => {
        const previous = getPreferredLanguage();
        await preloadTranslations('fr');
        setPreferredLanguageFromSettings('fr');
        try {
            const words = resolvePluginUiFrameworkTranslations();
            const fill = (text: string | undefined) => text?.replace('{label}', 'status').replace('{before}', 'open').replace('{after}', 'paid');
            const changed = t('ui.pluginUi.valueChangeChanged', { label: 'status', before: 'open', after: 'paid' });
            expect(changed).not.toBe('status changed from open to paid');
            expect(fill(words['happier.plugin-ui.valueChange.changed'])).toBe(changed);
            expect(fill(words['happier.plugin-ui.valueChange.set'])).toBe(t('ui.pluginUi.valueChangeSet', { label: 'status', after: 'paid' }));
        } finally { setPreferredLanguageFromSettings(previous); }
    });

    it.each(['failed', 'unsupported', 'missing'] as const)('preserves %s through the host translations', async (outcome) => {
        const context = createSurfaceContext({ translations: resolvePluginUiFrameworkTranslations() });
        const base = createHostApiStub(context);
        // The host API is the read boundary; its reader, card and translation owner stay real.
        const hostApi = createHostApiStub(context, {
            version: () => ({ ...base.version(), methods: outcome === 'unsupported' ? [] : ['readSession'] }),
            readSession: async () => {
                if (outcome === 'failed') throw new Error('Host unavailable');
                return null;
            },
        });
        const screen = await renderScreen(<PluginUiProvider context={context} hostApi={hostApi}>
            <SessionCard sessionId="linked" onOpen={() => undefined} />
        </PluginUiProvider>);
        try {
            const expected = outcome === 'missing' ? t('errors.sessionNotFound') : t('common.unavailable');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(expected));
            if (outcome !== 'missing') expect(screen.getTextContent()).not.toContain(t('errors.sessionNotFound'));
        } finally { await screen.unmount(); }
    });
});
