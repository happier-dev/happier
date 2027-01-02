import { describe, expect, it } from 'vitest';

import { parseAppFeaturePageV1, readAppFeaturePagesV1, writeAppFeaturePageV1 } from './appFeaturePageV1.js';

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

    it('reads every listing page and keeps original text and the names of unreadable files', async () => {
        const text = '\uFEFF---\r\nowner: operations\r\n---\r\n# Checkout sales\r\n\r\n## Unknown\r\nKeep this.\r\n';
        const result = await readAppFeaturePagesV1<{ name: string; kind: string }, string>({
            list: async cursor => cursor === undefined
                ? { success: true, entries: [{ kind: 'file', name: 'sales.md' }, { kind: 'directory', name: 'folder.md' }], next: 'more' }
                : { success: true, entries: [{ kind: 'file', name: 'invalid.md' }, { kind: 'file', name: 'gone.md' }, { kind: 'file', name: 'binary.md' }] },
            read: async path => {
                if (path === '.happier/app/sales.md') return { bytes: new TextEncoder().encode(text) };
                if (path === '.happier/app/invalid.md') return { bytes: new Uint8Array([0xff]) };
                if (path === '.happier/app/binary.md') return { bytes: new TextEncoder().encode('# Title\0') };
                if (path === '.happier/app/gone.md') return { code: 'not_found' };
                throw new Error('The reader must only open regular Markdown files');
            },
        });
        expect(result).toEqual({ success: true, pages: [{ page: { name: 'sales', title: 'Checkout sales', way: [], tests: [] }, text }],
            unreadableFiles: ['invalid.md', 'gone.md', 'binary.md'], code: 'not_found' });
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

    describe('a page somebody also writes by hand', () => {
        // As a repository holds it: a mark, both kinds of line ending, own YAML, own headings and no last newline.
        const head = '\uFEFF---\r\n# who looks after this\r\nowner:   "operations"\r\ngroup: Every day   # the tab\r\ntags: [ a,b ]\r\norder: 21\r\n\r\n---\r\n';
        const body = '\r\n# Keep a filter\r\nYou know it works when the chosen payments are left.\n\r\nA paragraph of our own,  \r\nwith a hard break.\n\n\n'
            + '## Known trouble\r\n* one\r\n* two\n\n## The way in\r\nStart at the list.\r\n1) Narrow the list\n1) Press Save\r\n\r\n'
            + '## Tests\n- [Keep a filter](../workflows/filter.yaml)\r\n\n<!-- by hand -->\n\n| a | b |\n|---|---|\n\n\n## Last words\r\nNo newline after this';
        const text = head + body;
        const page = parseAppFeaturePageV1('filter', text)!;
        const swap = (from: string, to: string) => {
            expect(text.split(from)).toHaveLength(2);
            return text.replace(from, () => to);
        };

        it('comes back byte for byte when nothing was changed', () => {
            expect(page).toMatchObject({ group: 'Every day', order: 21, way: ['Narrow the list', 'Press Save'] });
            for (const original of [text, body, text.replaceAll('\r\n', '\n'), `${text}\r\n\r\n\r\n`, `\uFEFF${body}`]) {
                expect(writeAppFeaturePageV1(parseAppFeaturePageV1('filter', original)!, original)).toBe(original);
            }
        });

        it.each([
            ['its name', { title: 'Save a filter' }, '# Keep a filter\r\n', '# Save a filter\r\n'],
            ['when it works', { worksWhen: 'six payments are left.' }, 'the chosen payments are left.\n', 'six payments are left.\n'],
            ['one step', { way: ['Narrow the list', 'Press Keep'] }, '1) Press Save\r\n', '2. Press Keep\r\n'],
            ['one more step', { way: ['Narrow the list', 'Press Save', 'Reload'] }, '1) Press Save\r\n', '1) Press Save\r\n3. Reload\r\n'],
            ['one more test', { tests: [{ path: '.happier/workflows/filter.yaml', title: 'Keep a filter' }, { path: '.happier/workflows/clear.yaml', title: 'Clear it' }] },
                '(../workflows/filter.yaml)\r\n', '(../workflows/filter.yaml)\r\n- [Clear it](/.happier/workflows/clear.yaml)\r\n'],
            ['its group', { group: 'Once a month' }, 'group: Every day   #', 'group: Once a month   #'],
            ['its place', { order: 3 }, 'order: 21\r\n', 'order: 3\r\n'],
            ['no group', { group: undefined }, 'group: Every day   # the tab\r\n', ''],
            ['its recording', { recording: { reviewId: 'review', roundOrdinal: 1, reviewerId: 'qa' } }, '\r\n\r\n---\r\n',
                '\r\n\r\nrecording:\r\n  reviewId: review\r\n  roundOrdinal: 1\r\n  reviewerId: qa\r\n---\r\n'],
        ])('keeps everything else byte for byte when %s changes', (_what, change, from, to) => {
            expect(writeAppFeaturePageV1({ ...page, ...change }, text)).toBe(swap(from, to));
        });

        it('adds a section after the last line, which had no newline', () => {
            expect(writeAppFeaturePageV1({ ...page, alsoTry: 'Two at once.' }, text)).toBe(`${text}\r\n\r\n## Also try\r\nTwo at once.\r\n`);
        });

        it('replaces a nested value and leaves the keys and comments beside it', () => {
            const original = '---\nrecording:\n  reviewId: old\n  roundOrdinal: 1\n  reviewerId: qa\n# mine\norder: first\n---\n# Keep a filter\n';
            const next = { ...parseAppFeaturePageV1('filter', original)!, recording: { reviewId: 'new', roundOrdinal: 2, reviewerId: 'qa' } };
            expect(writeAppFeaturePageV1(next, original)).toBe(original.replace('reviewId: old\n  roundOrdinal: 1', 'reviewId: new\n  roundOrdinal: 2'));
            expect(writeAppFeaturePageV1({ ...next, recording: undefined }, original)).toBe('---\n# mine\norder: first\n---\n# Keep a filter\n');
        });

        it.each([['a broken header', '---\na: [\n---\n# Keep a filter\n'], ['an empty header', '---\n---\n# Keep a filter\n'],
            ['a header in braces', '---\n{ owner: operations }\n---\n# Keep a filter\n']])('never throws away %s', (_what, original) => {
            const written = writeAppFeaturePageV1({ ...parseAppFeaturePageV1('filter', original)!, title: 'Save', order: 2 }, original);
            if (original.includes('operations')) expect(written).toContain('owner: operations');
            else expect(written).toBe(original.replace('\n---\n#', '\norder: 2\n---\n#').replace('# Keep a filter', '# Save'));
        });
    });
});
