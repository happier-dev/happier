import { describe, expect, it } from 'vitest';

import { parseAppFeaturePageV1, writeAppFeaturePageV1 } from './appFeaturePageV1.js';

describe('App feature pages', () => {
    it('reads a CRLF page with no front matter and resolves links from the page or checkout', () => {
        const text = [
            '# Keep a filter', 'You know it works when only the chosen payments are left.',
            '![Picture from 2025-12-28](./filter.png)', '## The way in', '1. Narrow the list',
            '## Tests', '- [Keep a filter](../workflows/filter.yaml)',
            '- [Clear a filter](/.happier/workflows/clear.yaml)',
            '- [Recall a filter](./../workflows/recall.yaml)',
        ].join('\r\n');
        expect(parseAppFeaturePageV1('filter', text)).toEqual({
            name: 'filter', title: 'Keep a filter', worksWhen: 'only the chosen payments are left.',
            picture: { file: 'filter.png', date: '2025-12-28' }, way: ['Narrow the list'],
            tests: [
                { path: '.happier/workflows/filter.yaml', title: 'Keep a filter' },
                { path: '.happier/workflows/clear.yaml', title: 'Clear a filter' },
                { path: '.happier/workflows/recall.yaml', title: 'Recall a filter' },
            ],
        });
        expect(parseAppFeaturePageV1('filter', '## The way in\n1. Narrow the list')).toBeUndefined();
        expect(parseAppFeaturePageV1('filter', '# Keep a filter')).toEqual({
            name: 'filter', title: 'Keep a filter', way: [], tests: [],
        });
    });

    it('round trips a new page with an optional header', () => {
        const recording = { reviewId: 'review', roundOrdinal: 1, reviewerId: 'reviewer' };
        const step = { ...recording, scenarioId: 'filter', stepId: 'save', targetId: 'desktop', occurrence: 1, attempt: 2 };
        const page = { name: 'filter', title: 'Keep a filter', group: 'Every day', order: 21, way: [], tests: [] };
        for (const ref of [recording, step]) {
            const recorded = { ...page, recording: ref };
            expect(parseAppFeaturePageV1(page.name, writeAppFeaturePageV1(recorded))).toEqual(recorded);
        }
        expect(parseAppFeaturePageV1(page.name, '---\nrecording: media-42\n---\n# Keep a filter')?.recording).toBeUndefined();
    });

    it('renames and links a page while preserving other front matter, headings and notes', () => {
        const previous = [
            '---', 'group: Every day # keep', 'order: 21', 'other:', '  meaning: keep me', '---',
            '# Old title', 'Not reached. Need an owner account.', 'A note by hand.',
            '## The way in', '', 'A note about these steps.', '1. Open filters',
            '## Notes', '## Tests', '<!-- keep this -->', 'None linked yet', '### Background', '- [Related notes](../notes.md)',
            '## More', 'See the related feature.', '',
        ].join('\n');
        const page = parseAppFeaturePageV1('filter', previous)!;
        expect(page).toMatchObject({ group: 'Every day', order: 21, notReached: 'Need an owner account.' });
        const edited = { ...page, title: 'Save a filter', order: 22, tests: [{ path: '.happier/workflows/filter.yaml', title: 'Save [it]' }] };
        const written = writeAppFeaturePageV1(edited, previous);
        expect(parseAppFeaturePageV1('filter', written)).toEqual(edited);
        for (const note of ['# keep', 'other:\n  meaning: keep me', 'A note by hand.',
            'A note about these steps.', '## Notes', '<!-- keep this -->', '### Background\n- [Related notes](../notes.md)', '## More\nSee the related feature.']) {
            expect(written).toContain(note);
        }
    });
});
