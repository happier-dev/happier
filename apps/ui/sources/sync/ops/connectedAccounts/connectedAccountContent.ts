import { openQualifiedConnectedAccountContentEnvelopeResultWithHistory, sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import type { StoredJsonContentEnvelope } from '@happier-dev/protocol';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { getRandomBytes } from '@/platform/cryptoRandom';

type ContentKind = 'credential' | 'configuration' | 'attempt';
type AccountMode = 'plain' | 'e2ee';

/** The captured Account's existing mode admission and connected-content codec. */
export function createUiConnectedAccountContent(account: LazyActionAccountContext, signal?: AbortSignal) {
    async function readStorage(usage: 'identity' | 'fresh-authority', expectedMode?: AccountMode, operationSignal = signal) {
        operationSignal?.throwIfAborted();
        const { encryption } = await account.resolveAccountEncryption(operationSignal);
        const storage = await resolveAccountScopedStorageContext(account.credentials, {
            encryption, request: account.request, serverId: account.serverId, signal: operationSignal, usage,
        });
        operationSignal?.throwIfAborted();
        account.assertCurrent();
        if (expectedMode && storage.mode !== expectedMode) throw new Error('account-mode-mismatch');
        return storage;
    }
    async function openResult(kind: ContentKind, accountMode: AccountMode | undefined, envelope: StoredJsonContentEnvelope, operationSignal = signal) {
        const storage = await readStorage('identity', accountMode, operationSignal);
        const result = await (storage.mode === 'plain'
            ? openQualifiedConnectedAccountContentEnvelopeResultWithHistory({ kind, accountMode: 'plain', envelope })
            : openQualifiedConnectedAccountContentEnvelopeResultWithHistory({ kind, accountMode: 'e2ee', envelope,
                material: storage.material, readPredecessorHistory: storage.readPredecessorHistory }));
        operationSignal?.throwIfAborted();
        account.assertCurrent();
        return result;
    }
    return {
        readStorage,
        async resolveAccountMode(usage: 'identity' | 'fresh-authority' = 'identity'): Promise<AccountMode> {
            return (await readStorage(usage)).mode;
        },
        async seal(kind: ContentKind, accountMode: AccountMode | undefined, payload: unknown): Promise<StoredJsonContentEnvelope> {
            const storage = await readStorage('fresh-authority', accountMode);
            return storage.mode === 'plain'
                ? sealQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', payload, randomBytes: getRandomBytes })
                : sealQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'e2ee', payload, randomBytes: getRandomBytes,
                    material: storage.material, writePolicy: storage.writePolicy });
        },
        async open(kind: ContentKind, accountMode: AccountMode | undefined, envelope: StoredJsonContentEnvelope, operationSignal?: AbortSignal): Promise<unknown> {
            const result = await openResult(kind, accountMode, envelope, operationSignal);
            return result.status === 'opened' ? result.value ?? null : null;
        },
        openResult,
    };
}
