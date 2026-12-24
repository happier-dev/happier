import * as React from 'react';
import type { DiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';

import { useSessionCollaborationAvailability } from '@/hooks/session/useSessionCollaborationAvailability';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { DiscussionRepositorySnapshot } from './discussionRepository';
import { getDiscussionRepository } from './discussionRepositoryRegistry';

type Disposition = NonNullable<DiscussionOpenedMessageV1['docEditProposalDispositionV1']>;
export type CanvasEditProposalOutcome = Exclude<Disposition, { state: 'open' }>;

/** The Discussion owner's decision on the proposal; undecided (or not read yet) is `null`. */
function selectOutcome(threads: DiscussionRepositorySnapshot['threads'], discussionId: string, messageId: string): CanvasEditProposalOutcome | null {
    const decided = threads[discussionId]?.messages.find(message => message.id === messageId)?.docEditProposalDispositionV1;
    return decided && decided.state !== 'open' ? decided : null;
}

/**
 * What became of one canvas proposal, from this Account's Discussion projection: the same message, decision and
 * change stream the design's own review reads. `null` while it is undecided or not read yet.
 */
export function useCanvasEditProposalOutcome(ref: DiscussionMessageRefV1, options: Readonly<{
    enabled: boolean;
    /** Whether the reader is on screen: only then is the proposal read and kept current. */
    demand: boolean;
}>): Readonly<{ outcome: CanvasEditProposalOutcome | null; viewerAccountId: string | null }> {
    const { discussion: { serverId, discussionId }, messageId } = ref;
    const available = useSessionCollaborationAvailability(serverId) === 'available';
    const { binding } = useServerCredentialAccountScopeBinding(options.enabled && available ? serverId : null);
    const repository = React.useMemo(() => binding ? getDiscussionRepository({
        scope: binding.scope, address: { serverId: binding.scope.serverId }, accountLifetime: binding,
        client: createDiscussionClient({ scope: binding.scope, availability: 'available' }),
    }) : null, [binding]);
    React.useEffect(() => {
        if (!repository || !options.demand) return;
        const controller = new AbortController();
        const release = repository.mount({ discussionId });
        fireAndForget(repository.openMessage({ kind: 'discussion', discussion: { serverId, discussionId }, messageId },
            controller.signal), { tag: 'transcript.design-proposal.outcome' });
        return () => { controller.abort(); release(); };
    }, [discussionId, messageId, options.demand, repository, serverId]);
    const source = React.useMemo(() => {
        let threads: DiscussionRepositorySnapshot['threads'] | undefined;
        let outcome: CanvasEditProposalOutcome | null = null;
        return { subscribe: repository?.subscribe ?? (() => () => {}), read: () => {
            const next = repository?.getSnapshot().threads;
            if (next !== threads) { threads = next; outcome = next ? selectOutcome(next, discussionId, messageId) : null; }
            return outcome;
        } };
    }, [discussionId, messageId, repository]);
    return { outcome: React.useSyncExternalStore(source.subscribe, source.read, source.read), viewerAccountId: binding?.scope.accountId ?? null };
}
