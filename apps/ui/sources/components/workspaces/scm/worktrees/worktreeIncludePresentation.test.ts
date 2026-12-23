import { afterEach, describe, expect, it } from 'vitest';
import { preloadTranslations, setPreferredLanguageFromSettings } from '@/text/i18n';
import { formatWorktreeIncludeSummary } from './worktreeIncludePresentation';

afterEach(() => setPreferredLanguageFromSettings('en'));

describe('worktree include presentation', () => {
    it('shows copied, skipped and refused paths', () => {
        setPreferredLanguageFromSettings('en');
        const message = formatWorktreeIncludeSummary({
            copiedPaths: ['secret-one.env', 'secret-two.env'], skippedPaths: ['tracked.txt'],
            refusedPaths: [{ path: '../outside.cfg', reason: 'path_traversal' }],
        });
        expect(message).toContain('Copied (2)');
        expect(message).toContain('Skipped (1)');
        expect(message).toContain('Refused (1)');
        expect(message).toContain('../outside.cfg');
        expect(message).toContain('secret-one.env');
        expect(message).toContain('secret-two.env');
        expect(message).toContain('tracked.txt');
        expect(message).not.toContain('path_traversal');
    });

    it('shows skipped-only results and omits empty results', () => {
        expect(formatWorktreeIncludeSummary(undefined)).toBeNull();
        expect(formatWorktreeIncludeSummary({ copiedPaths: [], skippedPaths: [], refusedPaths: [] })).toBeNull();
        expect(formatWorktreeIncludeSummary({ copiedPaths: [], skippedPaths: ['tracked.txt'], refusedPaths: [] })).toContain('tracked.txt');
    });

    it('uses the active locale for both counts and refusal causes', async () => {
        await preloadTranslations('fr');
        setPreferredLanguageFromSettings('fr');
        const message = formatWorktreeIncludeSummary({
            copiedPaths: [], skippedPaths: [], refusedPaths: [{ path: '.env.local', reason: 'copy_failed' }],
        });
        expect(message).toContain('Refusés (1)');
        expect(message).toContain('.env.local');
        expect(message).toContain('Échec de la copie');
        expect(message).not.toContain('copy_failed');
    });
});
