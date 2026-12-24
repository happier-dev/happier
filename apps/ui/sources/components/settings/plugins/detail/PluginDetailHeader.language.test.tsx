import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';

import { PluginDetailHeader } from './PluginDetailHeader';

describe('PluginDetailHeader language', () => {
    afterEach(() => setPreferredLanguageFromSettings('en'));

    it("names a bundled plugin in the App's language when its computer reports the English name", async () => {
        await preloadTranslationsForSettings('de'); setPreferredLanguageFromSettings('de');
        const screen = await renderScreen(<PluginDetailHeader pluginId="happier.review.coderabbit" installed={null} projection={{
            pluginId: 'happier.review.coderabbit', title: 'CodeRabbit review engine', description: null, version: '0.0.0', enabled: true,
            generation: 1, generationLabel: null, status: null, diagnostics: [], actions: [], resources: [], editableSettingsGroups: [],
            provenance: { sourceKind: 'bundled', sourceLabel: null, trustPolicy: 'trusted' },
        }} />);

        expect(screen.getTextContent()).toContain('Prüf-Engine CodeRabbit');
        expect(screen.getTextContent()).not.toContain('CodeRabbit review engine');
    });
});
