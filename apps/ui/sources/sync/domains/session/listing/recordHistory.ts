import {
    deriveSessionRecordAssociationKeyV1,
    SESSION_RECORD_HISTORY_PATH_V1,
    SessionRecordHistoryResponseV1Schema,
    type SessionRecordHistoryRowV1,
    type SessionRecordRefV1,
} from '@happier-dev/protocol/sessions/listing/recordHistory';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';

import { fetchAccountEncryptionIdentity, fetchOperationAccountEncryptionIdentity } from '@/sync/api/account/apiAccountEncryptionMode';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { AccountStorageCurrentnessUnavailableError, resolveAccountStorageOpeningMaterial } from '@/sync/encryption/accountStorageContext';
import { serverFetch } from '@/sync/http/client';
import { runWithServerRequestAuthorityForServerAccountScope, type ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { HappyError } from '@/utils/errors/errors';

type RecordSessionLookup = Readonly<{
    scope: ServerAccountScope;
    record: SessionRecordRefV1;
    signal?: AbortSignal;
}>;

async function withAdmittedRecordAssociation<T>(input: RecordSessionLookup, usage: 'identity' | 'fresh-authority',
    operation: (input: Readonly<{ authority: ServerAccountRequestAuthority; associationKey: string;
        signal: AbortSignal; checkCurrent: () => void }>) => Promise<T>,
): Promise<T> {
    return await runWithServerAccountScopeRequestGuard({
        scope: input.scope,
        signal: input.signal,
        staleError: () => new DOMException('Record Session history request was cancelled', 'AbortError'),
    }, guard => runWithServerRequestAuthorityForServerAccountScope({
        scope: input.scope,
        activeRequest: serverFetch,
        signal: guard.signal,
    }, async authority => {
        const credentials = authority.context.credentials;
        if (!credentials) throw new AccountStorageCurrentnessUnavailableError(
            new Error('Captured Account credentials are unavailable'), 'scope-retired',
        );
        const { material } = await resolveAccountStorageOpeningMaterial(credentials, {
            serverId: authority.scope.serverId,
            readIdentity: () => {
                const options = { readTransport: authority.readTransport, request: authority.request, signal: guard.signal };
                return usage === 'identity'
                    ? fetchOperationAccountEncryptionIdentity(credentials, options)
                    : fetchAccountEncryptionIdentity(credentials, { ...options, usage });
            },
        });
        guard.check();
        const accountContentKey = material ? resolveAccountContentSecretKey(material) : undefined;
        let associationKey: string;
        try {
            associationKey = deriveSessionRecordAssociationKeyV1({ accountId: authority.scope.accountId, record: input.record, accountContentKey });
        } finally {
            accountContentKey?.fill(0);
        }
        return await operation({ authority, associationKey, signal: guard.signal, checkCurrent: guard.check });
    }));
}

export async function resolveSessionRecordAssociationKey(input: RecordSessionLookup): Promise<string> {
    return await withAdmittedRecordAssociation(input, 'fresh-authority', async ({ associationKey }) => associationKey);
}

export async function loadRecordSessionHistory(input: RecordSessionLookup & Readonly<{
    cursor?: SessionRecordHistoryRowV1;
    /** Captures the exact key before any row can change between the read and its response. */
    onAssociationKeyCaptured?: (associationKey: string) => void;
}>): Promise<{
    sessions: Array<SessionRecordHistoryRowV1 & { serverId: string }>;
    nextCursor: SessionRecordHistoryRowV1 | null;
}> {
    return await withAdmittedRecordAssociation(input, 'identity', async ({ authority, associationKey, signal, checkCurrent }) => {
        input.onAssociationKeyCaptured?.(associationKey);
        checkCurrent();
        const response = await authority.request(SESSION_RECORD_HISTORY_PATH_V1, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                associationKey,
                cursor: input.cursor,
            }),
            signal,
        }, { retry: 'none', recoveryRead: 'paged' });
        checkCurrent();
        if (!response.ok) {
            throw new HappyError('Record Session history is unavailable', true, { status: response.status, kind: 'server' });
        }
        const page = SessionRecordHistoryResponseV1Schema.parse(await response.json());
        checkCurrent();
        return {
            sessions: page.sessions.map(row => ({ ...row, serverId: authority.scope.serverId })),
            nextCursor: page.nextCursor,
        };
    });
}
