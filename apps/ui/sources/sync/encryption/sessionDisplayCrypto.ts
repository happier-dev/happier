import {
    createSessionOwnerDisplayOpenerV1,
    createSessionOwnerMetadataResultOpenerV1,
    openSessionOwnerDisplayEnvelopeV1,
    openSessionSharedDisplayEnvelopeV1,
    sealSessionOwnerDisplayEnvelopeV1,
    sealSessionSharedDisplayEnvelopeV1,
    SESSION_OWNER_DISPLAY_ACCOUNT_SCOPED_KIND,
    SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND,
    type SessionOwnerDisplayV1,
    type SessionSharedDisplayV1,
} from '@happier-dev/protocol/sessions';
import {
    AccountScopedContentRootRequiredError,
    admitAccountWritePolicy,
    type AccountScopedContentCryptoMaterial,
    type AccountScopedCryptoMaterial,
    type AdmittedAccountWritePolicy,
    createAccountScopedStoredContentHistoryReader,
    usesAccountScopedV2Writes,
} from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolveAccountScopedCryptoMaterialFromCredentials, resolveCurrentAccountScopedCryptoMaterialSnapshot } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';
import type { Encryption } from './encryption';

export type SessionOwnerWriteContent = Readonly<{
    material: AccountScopedContentCryptoMaterial | null;
    writePolicy: AdmittedAccountWritePolicy;
    /** The Account's recovery key was replaced: only the current root opens a new Session key. */
    recoveryRotated?: true;
}>;

export async function resolveSessionOwnerContentForWrite(params: Readonly<{
    credentials: AuthCredentials;
    identity: Pick<AccountEncryptionIdentity, 'mode'> & Partial<AccountEncryptionIdentity>;
    encryption: Readonly<{ borrowAdmittedRotatedContentRoot?(fingerprint: string): Promise<Uint8Array | undefined> }> | null;
    serverId: string;
}>): Promise<SessionOwnerWriteContent & Readonly<{ release?: () => void }>> {
    const { identity } = params;
    const writePolicy = admitAccountWritePolicy({ mode: identity.mode, accountScopedWriteV2At: identity.accountScopedWriteV2At ?? null });
    if (identity.mode === 'plain') return { material: null, writePolicy };
    if (writePolicy.writeRule === 'predecessor') {
        if (identity.rotatedContentKeyFingerprint) throw new AccountScopedContentRootRequiredError();
        // A released mode-only Home has no content-fingerprint witness.
        const material = identity.contentKeyFingerprint === undefined
            ? resolveAccountScopedCryptoMaterialFromCredentials(params.credentials)
            : resolveCurrentAccountScopedCryptoMaterialSnapshot({ credentials: params.credentials,
                accountCurrentness: { mode: identity.mode, contentKeyFingerprint: identity.contentKeyFingerprint },
                serverId: params.serverId })?.material;
        if (!material) throw new Error('Session owner encryption material is unavailable');
        return { material, writePolicy };
    }
    const root = identity.rotatedContentKeyFingerprint
        ? (await params.encryption?.borrowAdmittedRotatedContentRoot?.(identity.rotatedContentKeyFingerprint))?.slice()
        : resolveCurrentAccountScopedCryptoMaterialSnapshot({ credentials: params.credentials,
            accountCurrentness: { mode: identity.mode, contentKeyFingerprint: identity.contentKeyFingerprint ?? null },
            serverId: params.serverId, includeContentRoot: true })?.material.contentRoot?.slice();
    if (!root) throw new AccountScopedContentRootRequiredError();
    return { material: { type: 'contentRoot', contentRoot: root }, writePolicy, release: () => root.fill(0),
        ...(identity.rotatedContentKeyFingerprint ? { recoveryRotated: true as const } : {}) };
}

export type SessionDisplayCipher = Readonly<{
    encryptRaw?: (payload: unknown) => Promise<string>;
    decryptRaw?: (ciphertext: string) => Promise<unknown>;
}>;

/** One finite read proves its Account material once; the proof scales with reads, never rows. */
export function createCurrentAccountMaterialReader(params: Readonly<{
    credentials: AuthCredentials;
    accountCurrentness: Pick<AccountEncryptionIdentity, 'mode' | 'contentKeyFingerprint' | 'accountScopedWriteV2At'>;
    serverId?: string | null;
}>): () => AccountScopedCryptoMaterial | null {
    let proved: { material: AccountScopedCryptoMaterial | null } | null = null;
    return () => (proved ??= { material: resolveCurrentAccountScopedCryptoMaterialSnapshot({
        ...params, includeContentRoot: usesAccountScopedV2Writes(params.accountCurrentness),
    })?.material ?? null }).material;
}

/** Shares the Account proof and each owner-domain key within one finite Session-list read. */
export function createSessionListOwnerContentReader(params: Readonly<{
    credentials: AuthCredentials;
    serverId?: string | null;
}>) {
    let identity: AccountEncryptionIdentity | undefined;
    let readMaterial: ReturnType<typeof createCurrentAccountMaterialReader> | undefined;
    let rotatedMaterial: AccountScopedContentCryptoMaterial | null = null;
    let openDisplay: ReturnType<typeof createSessionOwnerDisplayOpenerV1> | undefined;
    let openMetadata: ReturnType<typeof createSessionOwnerMetadataResultOpenerV1> | undefined;
    let history: ReturnType<typeof createAccountScopedStoredContentHistoryReader> | undefined;
    const preparedMetadata = new Map<string, ReturnType<ReturnType<typeof createSessionOwnerMetadataResultOpenerV1>>>();
    const disposeHistory = () => {
        history?.dispose();
        history = undefined;
    };
    const syncCurrentness = (observed: AccountEncryptionIdentity | undefined) => {
        if (identity === observed) return;
        disposeHistory();
        rotatedMaterial = null;
        identity = observed;
        preparedMetadata.clear();
        readMaterial = identity ? createCurrentAccountMaterialReader({ ...params, accountCurrentness: identity }) : undefined;
        openDisplay = undefined;
        openMetadata = undefined;
    };
    const openCurrentMetadata = (material: AccountScopedContentCryptoMaterial, ciphertext: string) =>
        (openMetadata ??= createSessionOwnerMetadataResultOpenerV1(material))(ciphertext);
    return {
        setCurrentness: syncCurrentness,
        disposeHistory,
        canReadHistory: () => history !== undefined,
        async prepareRotatedMaterial(encryption: Partial<Pick<Encryption,
            'borrowAdmittedRotatedContentRoot' | 'readAdmittedAccountResealHistory'>> | null, signal?: AbortSignal,
            scopedRead?: import('./readScopedRecoveryHistory').SessionRecoveryHistoryRead) {
            const captured = identity;
            const fingerprint = captured?.rotatedContentKeyFingerprint;
            if (captured?.mode !== 'e2ee' || !fingerprint || !encryption?.borrowAdmittedRotatedContentRoot || rotatedMaterial) return;
            const root = await encryption.borrowAdmittedRotatedContentRoot(fingerprint);
            if (!root) return;
            if (captured !== identity || signal?.aborted) return;
            rotatedMaterial = { type: 'contentRoot', contentRoot: root };
            if (encryption.readAdmittedAccountResealHistory) {
                history = createAccountScopedStoredContentHistoryReader(
                    () => encryption.readAdmittedAccountResealHistory!(fingerprint, signal, scopedRead),
                );
            }
        },
        readAccountMaterial() {
            return identity?.rotatedContentKeyFingerprint ? rotatedMaterial : readMaterial?.() ?? null;
        },
        async prepareAccountOwnerMetadata(ciphertext: string) {
            const captured = identity;
            const material = rotatedMaterial;
            if (!history || !material || preparedMetadata.has(ciphertext)) return;
            const current = openCurrentMetadata(material, ciphertext);
            if (current.ok || current.reason !== 'invalid_ciphertext') {
                preparedMetadata.set(ciphertext, current);
                return;
            }
            const opened = await history.open({ kind: SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND, mode: 'e2ee',
                content: { t: 'encrypted', c: ciphertext } }, predecessorHistory => {
                const result = predecessorHistory
                    ? createSessionOwnerMetadataResultOpenerV1(material, predecessorHistory)(ciphertext) : current;
                return { status: result.ok || result.reason !== 'invalid_ciphertext' ? 'settled' : 'unavailable', result };
            });
            if (captured === identity) preparedMetadata.set(ciphertext, opened.result);
        },
        openAccountOwnerMetadata(material: AccountScopedContentCryptoMaterial, ciphertext: string) {
            // The caller validated the envelope and read this operation's current material above.
            return preparedMetadata.get(ciphertext) ?? openCurrentMetadata(material, ciphertext);
        },
        openOwnerDisplay(envelope: unknown) {
            if (!identity) return { ok: false as const, reason: 'crypto_unavailable' as const };
            if (!openDisplay) {
                const material = identity.mode === 'e2ee'
                    ? identity.rotatedContentKeyFingerprint ? rotatedMaterial : readMaterial?.()
                    : null;
                if (identity.mode === 'e2ee' && !material) return { ok: false as const, reason: 'crypto_unavailable' as const };
                openDisplay = createSessionOwnerDisplayOpenerV1({ accountMode: identity.mode, material });
            }
            return openDisplay(envelope);
        },
        async openAccountOwnerDisplayFromHistory(envelope: Readonly<{ t: 'encrypted'; c: string }>) {
            const captured = identity;
            const material = rotatedMaterial;
            if (!history || !material) return null;
            const opened = await history.open({ kind: SESSION_OWNER_DISPLAY_ACCOUNT_SCOPED_KIND, mode: 'e2ee', content: envelope },
                predecessorHistory => {
                    const display = predecessorHistory
                        ? createSessionOwnerDisplayOpenerV1({ accountMode: 'e2ee', material, predecessorHistory })(envelope) : null;
                    return { status: display?.ok ? 'available' : 'unavailable', display };
                });
            return captured === identity ? opened.display : null;
        },
    };
}

/** Thin adapters to the existing Session and Account key owners; modes are independent. */
export function createSessionDisplayCrypto(params: Readonly<{
    sessionMode: 'plain' | 'e2ee';
    accountMode?: 'plain' | 'e2ee';
    credentials: AuthCredentials;
    sessionEncryption?: SessionDisplayCipher | null;
    accountOwnerContent?: SessionOwnerWriteContent;
}>) {
    return {
        async encodeSharedDisplay(display: SessionSharedDisplayV1) {
            const sealed = await sealSessionSharedDisplayEnvelopeV1({
                sessionMode: params.sessionMode, display,
                ...(params.sessionEncryption?.encryptRaw ? {
                    encryptPayload: payload => params.sessionEncryption!.encryptRaw!(payload),
                } : {}),
            });
            if (!sealed.ok) throw new Error(`Session shared display unavailable: ${sealed.reason}`);
            return sealed.envelope;
        },
        encodeOwnerDisplay(display: SessionOwnerDisplayV1) {
            if (!params.accountMode) throw new Error('Session owner display Account mode unavailable');
            if (!params.accountOwnerContent) throw new Error('Session owner display Account write policy unavailable');
            const sealed = sealSessionOwnerDisplayEnvelopeV1({
                accountMode: params.accountMode, display, ...params.accountOwnerContent, randomBytes: getRandomBytes });
            if (!sealed.ok) throw new Error(`Session owner display unavailable: ${sealed.reason}`);
            return sealed.envelope;
        },
        openSharedDisplay(envelope: unknown) {
            return openSessionSharedDisplayEnvelopeV1({
                sessionMode: params.sessionMode, envelope,
                ...(params.sessionEncryption?.decryptRaw ? {
                    decryptPayload: ciphertext => params.sessionEncryption!.decryptRaw!(ciphertext),
                } : {}),
            });
        },
        openOwnerDisplay(envelope: unknown, accountCurrentness: AccountEncryptionIdentity,
            readMaterial: () => AccountScopedContentCryptoMaterial | null = createCurrentAccountMaterialReader({
                credentials: params.credentials, accountCurrentness,
            })) {
            if (!params.accountMode || params.accountMode !== accountCurrentness.mode) return { ok: false as const, reason: 'crypto_unavailable' as const };
            let currentMaterial: AccountScopedContentCryptoMaterial | null = null;
            if (accountCurrentness.mode === 'e2ee') {
                currentMaterial = readMaterial();
                if (!currentMaterial) return { ok: false as const, reason: 'crypto_unavailable' as const };
            }
            return openSessionOwnerDisplayEnvelopeV1({
                accountMode: params.accountMode, envelope, material: currentMaterial });
        },
    };
}
