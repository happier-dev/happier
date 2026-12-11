import { SESSION_OWNER_DISPLAY_ACCOUNT_SCOPED_KIND, type SessionOwnerDisplayEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND, type SessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import type { AccountScopedWrite } from '@/app/encryption/accountScopedWritePolicy';

/** Collect only Account-keyed leaves that this Session mutation will write. */
export function readSessionOwnerContentWrites(
    metadata: SessionOwnerMetadataEnvelopeV1 | undefined,
    display: SessionOwnerDisplayEnvelopeV1 | undefined,
): AccountScopedWrite[] {
    const writes: AccountScopedWrite[] = [];
    if (metadata?.t === 'encrypted') writes.push({ kind: SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND, ciphertext: metadata.c });
    if (display?.t === 'encrypted') writes.push({ kind: SESSION_OWNER_DISPLAY_ACCOUNT_SCOPED_KIND, ciphertext: display.c });
    return writes;
}
