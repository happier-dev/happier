import { describe, expect, it } from 'vitest';

import { presentDesignBuildReview } from './designBuildReview';

describe('presentDesignBuildReview', () => {
    it('names a Team once with its size, people by name and a guest as a guest', () => {
        const { title, fields } = presentDesignBuildReview({ designTitle: 'Breakfast mug', buildNumber: 1, pictureCount: 2, sizeNames: ['Desktop', 'Mobile'],
            readers: [{ kind: 'team', name: 'Little Kiln', memberCount: 6 }, { kind: 'guest', name: 'Mia Berger' }], readerCount: 2 });
        expect(title).toBe('Keep these pictures with “Breakfast mug”');
        expect(fields.rows.map((row) => row.kind === 'value' ? [row.title, row.value, row.lead ?? false] : row)).toEqual([
            ['Who can see them then', 'Everybody at Little Kiln (6 people) and Mia Berger (guest)', true],
            ['', 'Two pictures of Built 1, Desktop and Mobile. The next ones go the same way without asking, as long as the same people can open the design.', false],
        ]);
    });

    it.each([
        [[{ kind: 'person', name: 'Ada' }, { kind: 'person', name: 'Ben' }], 132, 'Ada, Ben, and 130 more people'],
        [[{ kind: 'team', name: 'Little Kiln', memberCount: 6 }, { kind: 'guest', name: null }], 2, 'Everybody at Little Kiln (6 people) and 1 more person'],
        [[{ kind: 'team', name: null, memberCount: 6 }, { kind: 'person', name: null }], 2, '7 people'],
        [[{ kind: 'person', name: null }], 1, '1 person'],
        [[{ kind: 'person', name: 'Ada' }, { kind: 'team', name: 'Little Kiln', memberCount: 6 }, { kind: 'person', name: null, memberCount: 1 }, { kind: 'group', name: null, memberCount: 4 }], 4,
            'Everybody at Little Kiln (6 people), Ada, and 5 more people'],
    ] as const)('counts the people it may not name, a Team by its members', (readers, readerCount, value) => {
        const { fields } = presentDesignBuildReview({ designTitle: null, buildNumber: 1, pictureCount: 1, sizeNames: [], readers: [...readers], readerCount });
        expect(fields.rows[0]).toMatchObject({ value });
    });
});
