import { addSessionShareRecipientsV1, removeSessionShareAccountV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readShareStatementRecipientV1 } from '@happier-dev/protocol/teams/shareStatementV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/**
 * Whom a key holder shared this Session with, sealed into its metadata through the one tuple
 * owner. Keys go out later, without a person sharing, only to recipients it admits.
 */
export async function updateSessionShareStatement(input: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    change: 'add' | 'remove';
    subject: PrincipalRefV1;
    isCurrent: () => boolean;
}>): Promise<void> {
    const { change, subject } = input;
    // A Team can still be shared through another of its Groups, so its name stays.
    if (change === 'remove' && subject.kind !== 'account') return;
    const { sync } = await import('@/sync/sync');
    await sync.patchSessionMetadataWithRetry(
        input.sessionId,
        metadata => change === 'remove' && subject.kind === 'account'
            ? removeSessionShareAccountV1(metadata, subject.accountId)
            : addSessionShareRecipientsV1(metadata, [readShareStatementRecipientV1(subject)]),
        { accountLifetime: { scope: input.scope, isCurrent: input.isCurrent } },
    );
}
