import * as React from 'react';
import type { createDiscussionClient } from '@/sync/api/discussions/discussionActions';

/** A review whose link is off no longer names what its guests reviewed, so its owner's open Discussion asks once. */
export function useClosedReviewArtifactId(client: Pick<ReturnType<typeof createDiscussionClient>, 'reviewedArtifactId'>,
    discussionId: string | null): string | null {
    const [read, setRead] = React.useState<Readonly<{ client: typeof client; discussionId: string; artifactId: string | null }> | null>(null);
    React.useEffect(() => {
        if (discussionId === null) return;
        const abort = new AbortController();
        void client.reviewedArtifactId(discussionId, abort.signal).then(outcome => {
            if (!abort.signal.aborted && outcome.kind === 'succeeded') setRead({ client, discussionId, artifactId: outcome.value });
        });
        return () => abort.abort();
    }, [client, discussionId]);
    return read?.client === client && read.discussionId === discussionId ? read.artifactId : null;
}
