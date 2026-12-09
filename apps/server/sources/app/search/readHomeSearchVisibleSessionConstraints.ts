import type { MemorySearchScope } from '@happier-dev/protocol/memory/memorySearch';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { buildSessionAccessWhere } from '@/app/session/access/sessionAccessWhere';
import {
    SESSION_TRANSCRIPT_PUBLICATION_SELECT,
    resolveSessionTranscriptPublicationConstraints,
    type SessionTranscriptPublicationConstraint,
} from '@/app/session/sessionTranscriptPublicationPolicy';
import { inReadSnapshot } from '@/storage/inTx';

// `SESSION_TRANSCRIPT_PUBLICATION_SELECT` selects only scalar publication columns (no `metadata`/`agentState`),
// so wrapping it in `withSessionContentSelect` + `decodeSessionStoredContent` is a no-op O(N) scan.
const VISIBLE_SESSION_CONSTRAINT_SELECT = {
    id: true,
    ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
} as const;

/** Resolve current access and publication ceilings, narrowing Session scope at the query owner. */
export async function readHomeSearchVisibleSessionConstraints(input: Readonly<{
    accountId: string;
    authentication: SessionAccessAuthentication;
    scope: MemorySearchScope;
}>): Promise<readonly SessionTranscriptPublicationConstraint[]> {
    return resolveSessionTranscriptPublicationConstraints(await inReadSnapshot(async tx => {
        const accessWhere = await buildSessionAccessWhere({
            tx,
            accountId: input.accountId,
            capability: 'readTranscript',
            mode: 'effective_access_v1',
            authentication: input.authentication,
        });
        return tx.session.findMany({
            where: input.scope.type === 'session'
                ? { AND: [accessWhere, { id: input.scope.sessionId }] }
                : accessWhere,
            select: VISIBLE_SESSION_CONSTRAINT_SELECT,
        });
    }));
}
