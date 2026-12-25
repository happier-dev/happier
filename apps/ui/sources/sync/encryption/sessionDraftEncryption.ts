import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { SessionDraftPrivatePayloadV2StoredSchema, SessionDraftStoredContentEnvelopeV2Schema, SessionDraftStoredContentEnvelopeV2StoredSchema, createSessionDraftPrivatePayloadV2, canonicalSessionDraftAddressV2, isAccountOwnedDraftAddressV2, type SessionDraftAddressV2, type SessionDraftDocumentV2, type SessionDraftPrivatePayloadV2, type SessionDraftStoredContentEnvelopeV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { createAccountScopedBlobHistoryReader, createAccountScopedBlobOpener, sealAccountScopedBlobCiphertext, openAccountScopedStoragePredecessor, type AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';

import { resolveStoredContentKindForSessionEncryptionMode } from '@happier-dev/protocol/encryption/storagePolicyDecisions';

import type { SessionDraftRepositoryCipher } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { SessionDraftContextUnavailableError } from '@/sync/ops/sessionDrafts/sessionDraftCipherError';
import type { AccountEncryptionReadUsage } from '@/sync/api/account/apiAccountEncryptionMode';
import type { AccountScopedStorageContext } from './accountStorageContext';

import { openSessionStoredContent, sealSessionStoredContent, type SessionContentEncryption } from '@happier-dev/sync-client';

export type SessionDraftContext =
    | Readonly<{ mode: 'plain' }>
    | Readonly<{ mode: 'e2ee'; encryption: SessionContentEncryption | null }>
    | null;

type SessionDraftCipherOptions = Readonly<{
    accountStorage: (usage: AccountEncryptionReadUsage) => AccountScopedStorageContext | null | Promise<AccountScopedStorageContext | null>;
    getSessionContext(sessionId: string): SessionDraftContext | Promise<SessionDraftContext>;
    withSessionContexts?<T>(sessionIds: readonly string[], operation: (contexts: ReadonlyMap<string, SessionDraftContext>) => Promise<T>): Promise<T>;
    randomBytes(length: number): Uint8Array;
}>;

/**
 * The payload schema already enforces address/document correspondence, including
 * a Run draft's own manual recipient. This adds the exact address identity so a
 * neighbouring row's plaintext can never be adopted under this address.
 */
function parseBoundPayload(address: SessionDraftAddressV2, value: unknown, encryptedEpoch?: 1 | 2): SessionDraftDocumentV2 | null {
    // The stored projection admits 0.2's V1 payload and drops retired fields
    // while retaining the canonical address/document correspondence checks.
    const parsed = SessionDraftPrivatePayloadV2StoredSchema.safeParse(value);
    if (!parsed.success) return null;
    const payload = parsed.data;
    if (encryptedEpoch !== undefined && payload.v !== encryptedEpoch) return null;
    return readBoundPayload(address, payload);
}

function readBoundPayload(address: SessionDraftAddressV2, payload: SessionDraftPrivatePayloadV2): SessionDraftDocumentV2 | null {
    if (canonicalSessionDraftAddressV2(payload.address) !== canonicalSessionDraftAddressV2(address)) return null;
    return payload.document;
}

export function createSessionDraftCipher(
    options: SessionDraftCipherOptions,
    // Account drafts opened together reuse the opener for the admitted material snapshot.
    accountOpeners = new WeakMap<AccountScopedContentCryptoMaterial, ReturnType<typeof createAccountScopedBlobOpener>>(),
    openPredecessor = openAccountScopedStoragePredecessor,
): SessionDraftRepositoryCipher {
    const readAccountStorage = options.accountStorage;
    const accountDraftKind = 'account_session_draft_private_payload' as const;
    return {
        ...(options.withSessionContexts ? {
            withSessionContexts: async <T>(sessionIds: readonly string[], operation: (cipher: SessionDraftRepositoryCipher) => Promise<T>) => {
                let accountOpening: Promise<AccountScopedStorageContext | null> | undefined;
                let history: ReturnType<typeof createAccountScopedBlobHistoryReader> | undefined;
                try {
                    return await options.withSessionContexts!(sessionIds, contexts => operation(createSessionDraftCipher({
                        ...options,
                        accountStorage: usage => usage === 'identity'
                            ? (accountOpening ??= Promise.resolve(readAccountStorage(usage))) : readAccountStorage(usage),
                        withSessionContexts: undefined,
                        getSessionContext: sessionId => contexts.get(sessionId) ?? null,
                    }, accountOpeners, (stored, readHistory) => {
                        history ??= createAccountScopedBlobHistoryReader(readHistory);
                        return history.openPredecessor(stored);
                    })));
                } finally {
                    history?.dispose();
                }
            },
        } : {}),
        seal: async (address, document): Promise<SessionDraftStoredContentEnvelopeV2> => {
            const payload = createSessionDraftPrivatePayloadV2(address, document);
            if (isAccountOwnedDraftAddressV2(address)) {
                const account = await readAccountStorage('fresh-authority');
                if (!account) throw new SessionDraftContextUnavailableError();
                return account.mode === 'plain'
                    ? { t: 'plain', v: payload }
                    : {
                        t: 'encrypted',
                        ...(payload.v === 2 ? { v: 2 as const } : {}),
                        c: sealAccountScopedBlobCiphertext({
                            writePolicy: account.writePolicy,
                            kind: accountDraftKind,
                            material: account.material,
                            payload,
                            randomBytes: options.randomBytes,
                        }),
                    };
            }
            const context = await options.getSessionContext(address.sessionId);
            if (!context) throw new SessionDraftContextUnavailableError();
            const sealed = await sealSessionStoredContent(context, projectNativeJsonValueForTransport(payload));
            if (sealed.status === 'locked') throw new SessionDraftContextUnavailableError();
            return SessionDraftStoredContentEnvelopeV2Schema.parse(sealed.content);
        },
        open: async (address, content): Promise<SessionDraftDocumentV2 | null> => {
            const parsed = SessionDraftStoredContentEnvelopeV2StoredSchema.safeParse(content);
            if (!parsed.success) return null;
            content = parsed.data;
            if (isAccountOwnedDraftAddressV2(address)) {
                const account = await readAccountStorage('identity');
                if (!account) return null;
                if (account.mode === 'plain') {
                    return content.t === 'plain' ? readBoundPayload(address, content.v) : null;
                }
                if (content.t !== 'encrypted') return null;
                let open = accountOpeners.get(account.material);
                if (!open) {
                    open = createAccountScopedBlobOpener({ kind: accountDraftKind, material: account.material });
                    accountOpeners.set(account.material, open);
                }
                const opened = open(content.c) ?? await openPredecessor({
                    kind: accountDraftKind, ciphertext: content.c,
                }, account.readPredecessorHistory);
                return opened ? parseBoundPayload(address, opened.value, content.v ?? 1) : null;
            }
            const context = await options.getSessionContext(address.sessionId);
            if (!context) throw new SessionDraftContextUnavailableError();
            // Drafts retain their existing unavailable-context exception contract.
            if (context.mode === 'e2ee' && !context.encryption) throw new SessionDraftContextUnavailableError();
            if (content.t !== resolveStoredContentKindForSessionEncryptionMode(context.mode)) return null;
            if (content.t === 'plain') return readBoundPayload(address, content.v);
            const opened = await openSessionStoredContent(context, content);
            return opened.status === 'ready' ? parseBoundPayload(address, opened.value) : null;
        },
    };
}
