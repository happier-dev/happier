import {
    createSessionOwnerDisplayOpenerV1,
    createSessionOwnerMetadataOpenerV1,
    openSessionOwnerDisplayEnvelopeV1,
    openSessionSharedDisplayEnvelopeV1,
    sealSessionOwnerDisplayEnvelopeV1,
    sealSessionSharedDisplayEnvelopeV1,
    type SessionOwnerDisplayV1,
    type SessionSharedDisplayV1,
} from '@happier-dev/protocol/sessions';
import {
    AccountScopedContentRootRequiredError,
    type AccountScopedContentCryptoMaterial,
    type AccountScopedCryptoMaterial,
    type AccountScopedWritePolicy,
    usesAccountScopedV2Writes,
} from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolveAccountScopedCryptoMaterialFromCredentials, resolveCurrentAccountScopedCryptoMaterialSnapshot } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';

export async function resolveSessionOwnerContentForWrite(params: Readonly<{
    credentials: AuthCredentials;
    identity: (Pick<AccountEncryptionIdentity, 'mode'> & Partial<AccountEncryptionIdentity>) | undefined;
    encryption: Readonly<{ borrowAdmittedRotatedContentRoot?(fingerprint: string): Promise<Uint8Array | undefined> }> | null;
    serverId: string;
}>): Promise<Readonly<{
    material: AccountScopedContentCryptoMaterial;
    writePolicy: AccountScopedWritePolicy;
    release(): void;
}> | undefined> {
    const { identity } = params;
    if (identity?.mode !== 'e2ee' || !usesAccountScopedV2Writes(identity)) return undefined;
    const root = identity.rotatedContentKeyFingerprint
        ? (await params.encryption?.borrowAdmittedRotatedContentRoot?.(identity.rotatedContentKeyFingerprint))?.slice()
        : resolveCurrentAccountScopedCryptoMaterialSnapshot({ credentials: params.credentials,
            accountCurrentness: { mode: identity.mode, contentKeyFingerprint: identity.contentKeyFingerprint ?? null },
            serverId: params.serverId, includeContentRoot: true })?.material.contentRoot?.slice();
    if (!root) throw new AccountScopedContentRootRequiredError();
    return { material: { type: 'contentRoot', contentRoot: root }, writePolicy: identity, release: () => root.fill(0) };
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
    readCurrentness: () => AccountEncryptionIdentity | undefined;
}>) {
    let identity: AccountEncryptionIdentity | undefined;
    let readMaterial: ReturnType<typeof createCurrentAccountMaterialReader> | undefined;
    let rotatedMaterial: AccountScopedContentCryptoMaterial | null = null;
    let openDisplay: ReturnType<typeof createSessionOwnerDisplayOpenerV1> | undefined;
    let openMetadata: ReturnType<typeof createSessionOwnerMetadataOpenerV1> | undefined;
    const syncCurrentness = () => {
        const observed = params.readCurrentness();
        if (identity === observed) return;
        rotatedMaterial = null;
        identity = observed;
        readMaterial = identity ? createCurrentAccountMaterialReader({ ...params, accountCurrentness: identity }) : undefined;
        openDisplay = undefined;
        openMetadata = undefined;
    };
    return {
        async prepareRotatedMaterial(encryption: { borrowAdmittedRotatedContentRoot?(fingerprint: string): Promise<Uint8Array | undefined> } | null) {
            syncCurrentness();
            const captured = identity;
            const fingerprint = captured?.rotatedContentKeyFingerprint;
            if (!fingerprint || !encryption?.borrowAdmittedRotatedContentRoot || rotatedMaterial) return;
            const root = await encryption.borrowAdmittedRotatedContentRoot(fingerprint);
            if (!root) return;
            if (captured !== params.readCurrentness()) return;
            rotatedMaterial = { type: 'contentRoot', contentRoot: root };
        },
        readAccountMaterial() {
            syncCurrentness();
            return identity?.rotatedContentKeyFingerprint ? rotatedMaterial : readMaterial?.() ?? null;
        },
        openAccountOwnerMetadata(material: AccountScopedContentCryptoMaterial, ciphertext: string) {
            // The caller validated the envelope and read this operation's current material above.
            return (openMetadata ??= createSessionOwnerMetadataOpenerV1(material))(ciphertext);
        },
        openOwnerDisplay(envelope: unknown) {
            syncCurrentness();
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
    };
}

/** Thin adapters to the existing Session and Account key owners; modes are independent. */
export function createSessionDisplayCrypto(params: Readonly<{
    sessionMode: 'plain' | 'e2ee';
    accountMode?: 'plain' | 'e2ee';
    credentials: AuthCredentials;
    sessionEncryption?: SessionDisplayCipher | null;
    accountOwnerContent?: Readonly<{ material: AccountScopedContentCryptoMaterial; writePolicy: AccountScopedWritePolicy }>;
}>) {
    const material = (): AccountScopedCryptoMaterial | null => {
        if (params.accountMode !== 'e2ee') return null;
        try { return resolveAccountScopedCryptoMaterialFromCredentials(params.credentials); }
        catch { return null; }
    };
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
            const sealed = sealSessionOwnerDisplayEnvelopeV1({
                accountMode: params.accountMode, display, material: params.accountOwnerContent?.material ?? material(),
                ...params.accountOwnerContent?.writePolicy, randomBytes: getRandomBytes });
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
