import { describe, expect, it, vi } from 'vitest';
import Fuse from 'fuse.js';

import {
    createSettingsCatalogSearch,
    type SettingsCatalogSearchText,
} from './settingsCatalogSearch.js';

type TestDoc = SettingsCatalogSearchText & Readonly<{
    id: string;
    isSetting: boolean;
}>;

function makeCatalog(count: number): TestDoc[] {
    const docs: TestDoc[] = [
        {
            id: 'page:reviews',
            isSetting: false,
            title: 'Reviews',
            subtitle: 'Configure code review automation and presentation',
            keywords: ['pull requests', 'pr', 'code review'],
            pathTokens: [],
        },
        {
            id: 'page:appearance',
            isSetting: false,
            title: 'Appearance',
            subtitle: 'Theme, font scale, and layout density',
            keywords: ['dark mode', 'theme', 'colors'],
            pathTokens: [],
        },
        {
            id: 'setting:reviewAutoSummary',
            isSetting: true,
            title: 'Automatic review summaries',
            subtitle: 'Generate a concise summary when opening a review thread',
            keywords: ['reviewSummary', 'reviews.autoSummary'],
            pathTokens: ['Reviews'],
        },
        {
            id: 'setting:keywordOnly',
            isSetting: true,
            title: 'Diff density',
            subtitle: 'Compact spacing for changed hunks',
            keywords: ['reviewDiffDensity', 'patch'],
            pathTokens: ['Code'],
        },
        {
            id: 'setting:subtitleOnly',
            isSetting: true,
            title: 'Inline annotations',
            subtitle: 'Show inline notes during every review pass in the editor',
            keywords: ['annotations'],
            pathTokens: ['Editor'],
        },
        {
            id: 'setting:pathOnly',
            isSetting: true,
            title: 'Collapse resolved threads',
            subtitle: 'Hide threads after resolution',
            keywords: ['threads'],
            pathTokens: ['Reviews'],
        },
    ];
    for (let i = 0; i < count; i += 1) {
        docs.push({
            id: `setting:filler-${i}`,
            isSetting: true,
            title: `Workspace option ${i}`,
            subtitle: `Controls background preference number ${i} for sessions and machines`,
            keywords: [`workspace.option.${i}`, `pref_${i}`],
            pathTokens: ['Workspace'],
        });
    }
    return docs;
}

describe('settingsCatalogSearch cost & parity contracts', () => {
    it('executes zero Fuse.prototype.search calls across literal keystrokes while preserving exact literal matches and matchText', () => {
        const docs = makeCatalog(1200);
        const fuseSearchSpy = vi.spyOn(Fuse.prototype, 'search');
        try {
            const search = createSettingsCatalogSearch(docs, doc => doc.isSetting);
            for (const q of ['r', 're', 'rev', 'revi', 'revie', 'review']) {
                const results = search(q);
                expect(results.length).toBeGreaterThan(0);
            }
            const reviewResults = search('review');
            const ids = reviewResults.map(entry => entry.item.id);

            // Pages rank ahead of settings.
            expect(ids[0]).toBe('page:reviews');
            expect(ids).toContain('setting:reviewAutoSummary');
            expect(ids).toContain('setting:keywordOnly');
            expect(ids).toContain('setting:subtitleOnly');
            expect(ids).toContain('setting:pathOnly');

            // matchText contract: visible matches (title or setting pathTokens) omit matchText;
            // keyword matches surface the matching keyword; subtitle matches surface a snippet.
            const byId = new Map(reviewResults.map(entry => [entry.item.id, entry]));
            expect(byId.get('page:reviews')?.matchText).toBeUndefined();
            expect(byId.get('setting:reviewAutoSummary')?.matchText).toBeUndefined();
            expect(byId.get('setting:pathOnly')?.matchText).toBeUndefined();
            expect(byId.get('setting:keywordOnly')?.matchText).toBe('reviewDiffDensity');
            expect(byId.get('setting:subtitleOnly')?.matchText).toBe('…review pass in the editor');

            // Cost contract: literal substring queries must never invoke Fuse Bitap scans.
            expect(fuseSearchSpy).toHaveBeenCalledTimes(0);
        } finally {
            fuseSearchSpy.mockRestore();
        }
    });

    it('falls back to title typo recovery only when no literal match exists', () => {
        const docs = makeCatalog(200);
        const search = createSettingsCatalogSearch(docs, doc => doc.isSetting);

        // "Apperance" has no literal substring hit, so typo fallback recovers "Appearance".
        const typoResults = search('Apperance');
        expect(typoResults.map(entry => entry.item.id)).toContain('page:appearance');

        // Empty/whitespace query returns empty without work.
        expect(search('   ')).toEqual([]);
    });
});
