import { describe, expect, it } from 'vitest';
import type { AutocompleteSuggestion } from '@/components/autocomplete/autocompleteTypes';
import { orderDiscussionMentionSuggestions } from './discussionMentionOrder';

const row = (kind: AutocompleteSuggestion['kind'], key: string): AutocompleteSuggestion => ({ kind, key, text: `@${key}` });

describe('orderDiscussionMentionSuggestions', () => {
    it('puts whoever is in the Discussion first, then other people, then other Sessions', () => {
        const ordered = orderDiscussionMentionSuggestions([
            row('session', 'session-inside'), row('session', 'session-outside'), row('composerReference', 'issue-1'),
            row('accountMention', 'alice'), row('accountMention', 'zoe'), row('accountMention', 'status:narrow'),
            row('session', 'discussion-model:slot'),
        ], { accountIds: new Set(['alice']), sessionIds: new Set(['inside']), group: 'In this discussion' });
        expect(ordered.map(({ key, group }) => [key, group])).toEqual([
            ['alice', 'In this discussion'], ['session-inside', 'In this discussion'], ['discussion-model:slot', 'In this discussion'],
            ['zoe', undefined], ['status:narrow', undefined], ['session-outside', undefined], ['issue-1', undefined],
        ]);
    });
});
