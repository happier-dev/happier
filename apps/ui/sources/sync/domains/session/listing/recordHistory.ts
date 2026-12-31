import {
    deriveSessionRecordAssociationKeyV1,
    SESSION_RECORD_HISTORY_PATH_V1,
    SessionRecordHistoryResponseV1Schema,
    type SessionRecordHistoryResponseV1,
    type SessionRecordHistoryRowV1,
    type SessionRecordRefV1,
} from '@happier-dev/protocol/sessions/listing/recordHistory';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { clearRecoverySelectedResealHistory, type RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';

import { fetchOperationAccountEncryptionIdentity } from '@/sync/api/account/apiAccountEncryptionMode';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { AccountStorageCurrentnessUnavailableError, resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { serverFetch } from '@/sync/http/client';
import { runWithServerRequestAuthorityForServerAccountScope, type ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { HappyError } from '@/utils/errors/errors';

type RecordSessionLookup = Readonly<{
    scope: ServerAccountScope;
    record: SessionRecordRefV1;
    signal?: AbortSignal;
}>;

const sessionRecordHistoryAnswer = answerReader(SessionRecordHistoryResponseV1Schema);

export function readSessionRecordHistoryResponse(body: unknown): SessionRecordHistoryResponseV1 {
    return sessionRecordHistoryAnswer.parse(body);
}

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
        const transport = { readTransport: authority.readTransport, request: authority.request, signal: guard.signal };
        const { material, readPredecessorHistory } = await resolveAccountScopedStorageContext(credentials, {
            ...transport,
            serverId: authority.scope.serverId,
            serverUrl: authority.context.targetServerUrl,
            usage,
            readIdentity: () => fetchOperationAccountEncryptionIdentity(credentials, transport),
        });
        guard.check();
        let accountContentKey: Uint8Array | undefined;
        let history: RecoverySelectedResealHistory | null | undefined;
        let associationKey: string;
        try {
            if (material?.type === 'contentRoot') {
                history = await readPredecessorHistory?.();
                guard.check();
                if (!history) throw new AccountStorageCurrentnessUnavailableError(undefined, 'encryption-material-unavailable');
            } else if (material) {
                accountContentKey = resolveAccountContentSecretKey(material);
            }
            associationKey = deriveSessionRecordAssociationKeyV1({
                accountId: authority.scope.accountId, record: input.record,
                accountContentKey: history?.legacyContentKey ?? accountContentKey,
            });
        } finally {
            accountContentKey?.fill(0);
            clearRecoverySelectedResealHistory(history);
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
        const page = readSessionRecordHistoryResponse(await response.json());
        checkCurrent();
        return {
            sessions: page.sessions.map(row => ({ ...row, serverId: authority.scope.serverId })),
            nextCursor: page.nextCursor,
        };
    });
}
