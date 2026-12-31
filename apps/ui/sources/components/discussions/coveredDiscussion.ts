import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

type DiscussionAddress = Readonly<{ serverId: string; discussionId: string }>;

/** The Discussions lying under a phone's covering Details. */
const covered = new Set<DiscussionAddress & Readonly<{ uncover: () => void }>>();

/** While a phone's Details covers a Discussion, opening that Discussion takes the cover away. */
export function registerCoveredDiscussion(input: DiscussionAddress & Readonly<{ uncover: () => void }>): () => void {
    covered.add(input);
    return () => { covered.delete(input); };
}

/** Whether the Discussion was lying under Details and now shows; otherwise its page is still to be opened. */
export function uncoverDiscussion(address: DiscussionAddress): boolean {
    const found = [...covered].filter(entry => entry.discussionId === address.discussionId
        && areServerProfileIdentifiersEquivalent(entry.serverId, address.serverId));
    for (const entry of found) entry.uncover();
    return found.length > 0;
}
