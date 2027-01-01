import { describe, expect, it } from 'vitest';

import { DiscussionMessageContentV1Schema, isDiscussionTaskChangeRequestV1 } from './content.js';

describe('Task change request Activity', () => {
    it('recognizes the sealed content mark only for a person’s own post', () => {
        const plain = DiscussionMessageContentV1Schema.parse({ v: 1, parts: [{ t: 'text', text: 'Change the title' }] });
        const marked = DiscussionMessageContentV1Schema.parse({ ...plain, taskChangeRequest: true });
        expect(isDiscussionTaskChangeRequestV1({ content: marked, authorAccountId: 'account', producerV1: null })).toBe(true);
        expect(isDiscussionTaskChangeRequestV1({ content: plain, authorAccountId: 'account', producerV1: null })).toBe(false);
        expect(isDiscussionTaskChangeRequestV1({ content: marked, authorAccountId: null, producerV1: null })).toBe(false);
        for (const kind of ['session', 'agent', 'workflow']) {
            expect(isDiscussionTaskChangeRequestV1({ content: marked, authorAccountId: 'account', producerV1: { kind } })).toBe(false);
        }
    });
});
