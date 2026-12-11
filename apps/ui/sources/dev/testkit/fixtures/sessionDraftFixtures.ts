import { admitAccountWritePolicy, type AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { SessionDraftDocumentV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';

type ComposerDraftDocument = Extract<SessionDraftDocumentV2, { composer: unknown }>;

/** Fixed Account storage context for repository tests with no real Home boundary. */
export function createSessionDraftAccountStorageFixture(
    mode: 'plain' | 'e2ee',
    material: AccountScopedContentCryptoMaterial | null = null,
    accountScopedWriteV2At: number | null = null,
): () => AccountScopedStorageContext | null {
    const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At });
    const account: AccountScopedStorageContext | null = mode === 'plain'
        ? { mode, material: null, writePolicy }
        : material ? { mode, material, writePolicy } : null;
    return () => account;
}

/** Preserve absent-snapshot assertions while requiring a real Composer document when present. */
export function requireComposerDraftDocument(document: SessionDraftDocumentV2): ComposerDraftDocument;
export function requireComposerDraftDocument(document: SessionDraftDocumentV2 | undefined): ComposerDraftDocument | undefined;
export function requireComposerDraftDocument(document: SessionDraftDocumentV2 | undefined): ComposerDraftDocument | undefined {
    if (!document) return undefined;
    if (!('composer' in document)) throw new Error('Expected a Composer draft document');
    return document;
}
