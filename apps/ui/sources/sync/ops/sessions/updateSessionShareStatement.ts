import { readSessionMetadataMutationFailureCodeV1, updateSessionShareStatementV1, type SessionShareStatementChangeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { SessionAccessApiError } from '@/sync/api/session/sessionAccessHttpFailure';
import type { TransferableSessionKey } from '@/sync/encryption/readTransferableSessionDataKey';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/**
 * Whom a key holder shared this Session with, sealed into its metadata through the one tuple
 * owner. Keys go out later, without a person sharing, only to recipients it admits.
 */
export async function updateSessionShareStatement(input: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    key: TransferableSessionKey;
    change: SessionShareStatementChangeV1;
    isCurrent: () => boolean;
}>): Promise<void> {
    const { sync } = await import('@/sync/sync');
    try {
        await sync.patchSessionMetadataWithRetry(
            input.sessionId,
            metadata => updateSessionShareStatementV1(metadata, input.change),
            { accountLifetime: { scope: input.scope, isCurrent: input.isCurrent }, openedSessionKey: input.key },
        );
    } catch (error) {
        throw new SessionAccessApiError(readSessionMetadataMutationFailureCodeV1(error));
    }
}
