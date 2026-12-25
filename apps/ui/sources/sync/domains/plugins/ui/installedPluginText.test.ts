import { afterEach, describe, expect, it } from 'vitest';

import { preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';
import { readablePluginVersion, resolveInstalledPluginText } from './installedPluginText';

describe('resolveInstalledPluginText', () => {
    afterEach(() => setPreferredLanguageFromSettings('en'));

    it("shows a bundled plugin's reported English in the App language", async () => {
        await preloadTranslationsForSettings('de'); setPreferredLanguageFromSettings('de');
        // One plugin with its own translation files, one whose texts the App carries.
        expect(resolveInstalledPluginText('happier.scm.forge.github', 'description',
            'Detects GitHub remotes and provides GitHub repository operations.')).not.toContain('Detects');
        expect(resolveInstalledPluginText('happier.language.markdown', 'description',
            'Markdown links, headings, references and diagnostics on the workspace Machine.')).not.toContain('headings');
    });

    it('keeps other words, and other plugins, as the Machine sent them', async () => {
        await preloadTranslationsForSettings('de'); setPreferredLanguageFromSettings('de');
        expect(resolveInstalledPluginText('happier.scm.forge.github', 'displayName', 'My GitHub build')).toBe('My GitHub build');
        expect(resolveInstalledPluginText('acme.tools', 'displayName', 'Acme tools')).toBe('Acme tools');
        expect(resolveInstalledPluginText('acme.tools', 'description', undefined)).toBeUndefined();
    });
});

describe('readablePluginVersion', () => {
    it.each([['1.4.2', '1.4.2'], ['0.0.0', null], [' ', null]] as const)('reads %j as %j', (version, shown) => {
        expect(readablePluginVersion(version)).toBe(shown);
    });
});
