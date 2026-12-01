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
    type AccountScopedCryptoMaterial} from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolveAccountScopedCryptoMaterialFromCredentials, resolveCurrentAccountScopedCryptoMaterialSnapshot } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';

export type SessionDisplayCipher = Readonly<{
    encryptRaw?: (payload: unknown) => Promise<string>;
    decryptRaw?: (ciphertext: string) => Promise<unknown>;
}>;

/** One finite read proves its Account material once; the proof scales with reads, never rows. */
export function createCurrentAccountMaterialReader(params: Readonly<{
    credentials: AuthCredentials;
    accountCurrentness: Pick<AccountEncryptionIdentity, 'mode' | 'contentKeyFingerprint'>;
    serverId?: string | null;
}>): () => AccountScopedCryptoMaterial | null {
    let proved: { material: AccountScopedCryptoMaterial | null } | null = null;
    return () => (proved ??= { material: resolveCurrentAccountScopedCryptoMaterialSnapshot(params)?.material ?? null }).material;
}

/** Shares the Account proof and each owner-domain key within one finite Session-list read. */
export function createSessionListOwnerContentReader(params: Readonly<{
    credentials: AuthCredentials;
    serverId?: string | null;
    readCurrentness: () => AccountEncryptionIdentity | undefined;
}>) {
    let identity: AccountEncryptionIdentity | undefined;
    let readMaterial: ReturnType<typeof createCurrentAccountMaterialReader> | undefined;
    let openDisplay: ReturnType<typeof createSessionOwnerDisplayOpenerV1> | undefined;
    let openMetadata: ReturnType<typeof createSessionOwnerMetadataOpenerV1> | undefined;
    const syncCurrentness = () => {
        const observed = params.readCurrentness();
        if (identity === observed) return;
        identity = observed;
        readMaterial = identity ? createCurrentAccountMaterialReader({ ...params, accountCurrentness: identity }) : undefined;
        openDisplay = undefined;
        openMetadata = undefined;
    };
    return {
        readAccountMaterial() {
            syncCurrentness();
            return readMaterial?.() ?? null;
        },
        openAccountOwnerMetadata(material: AccountScopedCryptoMaterial, ciphertext: string) {
            // The caller validated the envelope and read this operation's current material above.
            return (openMetadata ??= createSessionOwnerMetadataOpenerV1(material))(ciphertext);
        },
        openOwnerDisplay(envelope: unknown) {
            syncCurrentness();
            if (!identity) return { ok: false as const, reason: 'crypto_unavailable' as const };
            if (!openDisplay) {
                const material = identity.mode === 'e2ee' ? readMaterial?.() : null;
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
                accountMode: params.accountMode, display, material: material(), randomBytes: getRandomBytes });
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
            readMaterial = createCurrentAccountMaterialReader({ credentials: params.credentials, accountCurrentness })) {
            if (!params.accountMode || params.accountMode !== accountCurrentness.mode) return { ok: false as const, reason: 'crypto_unavailable' as const };
            let currentMaterial: AccountScopedCryptoMaterial | null = null;
            if (accountCurrentness.mode === 'e2ee') {
                currentMaterial = readMaterial();
                if (!currentMaterial) return { ok: false as const, reason: 'crypto_unavailable' as const };
            }
            return openSessionOwnerDisplayEnvelopeV1({
                accountMode: params.accountMode, envelope, material: currentMaterial });
        },
    };
}
