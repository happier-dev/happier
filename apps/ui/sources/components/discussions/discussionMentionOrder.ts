import type { AutocompleteSuggestion } from '@/components/autocomplete/autocompleteTypes';

export const DISCUSSION_MODEL_SUGGESTION_KEY_PREFIX = 'discussion-model:';

/**
 * Who `@` offers in a Discussion, nearest first: the people and Agents already in it under one heading, then other
 * people, then other Sessions. Agents here stand in the participants' order, as in To, so a member keeps its place when
 * it starts; every other kind keeps its own order.
 */
export function orderDiscussionMentionSuggestions(
    suggestions: readonly AutocompleteSuggestion[],
    here: Readonly<{ accountIds: ReadonlySet<string>; sessionIds: ReadonlySet<string>; group: string; agentKeys?: readonly string[] }>,
): AutocompleteSuggestion[] {
    const isHere = ({ kind, key }: AutocompleteSuggestion) => kind === 'accountMention' ? here.accountIds.has(key)
        : kind === 'session' && (key.startsWith(DISCUSSION_MODEL_SUGGESTION_KEY_PREFIX)
            || (key.startsWith('session-') && here.sessionIds.has(key.slice('session-'.length))));
    const ranks = [[], [], [], [], []] as AutocompleteSuggestion[][];
    for (const suggestion of suggestions) {
        const person = suggestion.kind === 'accountMention';
        if (isHere(suggestion)) ranks[person ? 0 : 1]!.push({ ...suggestion, group: here.group });
        else ranks[person ? 2 : suggestion.kind === 'session' ? 3 : 4]!.push(suggestion);
    }
    const agentKeys = here.agentKeys;
    if (agentKeys) ranks[1]!.sort((left, right) => agentKeys.indexOf(left.key) - agentKeys.indexOf(right.key));
    return ranks.flat();
}
