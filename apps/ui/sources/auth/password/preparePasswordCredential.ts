import {
    PASSWORD_ENVELOPE_KDF_SALT_BYTES_V1,
    PASSWORD_ENVELOPE_NONCE_BYTES_V1,
    PASSWORD_ENVELOPE_WRITER_PROFILE_V1,
    acceptPasswordTextV1,
    encodePasswordCredentialFieldV1,
    type PasswordEnvelopeKdfV1,
    type PasswordSignInKeyMaterialV1,
    type PasswordWrappedRecoverySecret,
    type PasswordWrappedRecoverySecretV1,
} from '@happier-dev/protocol/auth/accountPasswordCredential';

import { getRandomBytesAsync } from '@/platform/cryptoRandom';

import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';

import { derivePasswordKeys, sealPasswordEnvelope, sealRotatedPasswordEnvelope } from './passwordEnvelope';

export type PreparedPasswordCredentialMaterialV1<Envelope extends PasswordWrappedRecoverySecret = PasswordWrappedRecoverySecretV1> = Readonly<{
    envelope: Envelope;
    /** base64url `authKey`; the Home stores only a one-way verifier over it. */
    authKey: string;
}>;

type PasswordCredentialInput = Readonly<{ password: string; secret: Uint8Array; signal?: AbortSignal }>;
type RotatedPasswordCredentialScope = Readonly<{ homeId: string; accountId: string; locator: Uint8Array }>;

async function createPasswordKdf(): Promise<PasswordEnvelopeKdfV1> {
    return {
        ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1,
        salt: encodePasswordCredentialFieldV1(await getRandomBytesAsync(PASSWORD_ENVELOPE_KDF_SALT_BYTES_V1)),
    };
}

export async function derivePasswordAuthenticationKey(
    password: string, kdf: PasswordEnvelopeKdfV1, signal?: AbortSignal,
): Promise<string> {
    const keys = await derivePasswordKeys(password, kdf, signal ? { signal } : {});
    try {
        return encodePasswordCredentialFieldV1(keys.authKey);
    } finally {
        keys.authKey.fill(0);
        keys.wrapKey.fill(0);
    }
}

export async function preparePasswordSignInKey(
    password: string, signal?: AbortSignal,
): Promise<PasswordSignInKeyMaterialV1> {
    const kdf = await createPasswordKdf();
    return { kdf, authKey: await derivePasswordAuthenticationKey(password, kdf, signal) };
}

/** Prepare the password verifier input and an envelope for the current Account secret. */
export function preparePasswordCredentialMaterialV1(input: PasswordCredentialInput): Promise<PreparedPasswordCredentialMaterialV1>;
export function preparePasswordCredentialMaterialV1(
    input: PasswordCredentialInput,
    rotation: RotatedPasswordCredentialScope | undefined,
): Promise<PreparedPasswordCredentialMaterialV1<PasswordWrappedRecoverySecret>>;
export async function preparePasswordCredentialMaterialV1(
    input: PasswordCredentialInput,
    rotation?: RotatedPasswordCredentialScope,
): Promise<PreparedPasswordCredentialMaterialV1<PasswordWrappedRecoverySecret>> {
    const accepted = acceptPasswordTextV1(input.password);
    if (!accepted.accepted) throw new Error('password_not_accepted');
    accepted.utf8.fill(0);

    const kdf = await createPasswordKdf();
    const keys = await derivePasswordKeys(input.password, kdf, ...(input.signal ? [{ signal: input.signal }] : []));
    try {
        const envelopeInput = {
            secret: input.secret,
            wrapKey: keys.wrapKey,
            kdf,
            nonce: await getRandomBytesAsync(PASSWORD_ENVELOPE_NONCE_BYTES_V1),
        };
        const authKey = encodePasswordCredentialFieldV1(keys.authKey);
        if (!rotation) return { envelope: await sealPasswordEnvelope(envelopeInput), authKey };
        const seed = deriveAccountSigningSeedV2(input.secret);
        try {
            const mlDsa65Pk = encodePasswordCredentialFieldV1(await deriveAccountMlDsa65PublicKey(seed));
            return { envelope: await sealRotatedPasswordEnvelope({ ...envelopeInput, ...rotation, mlDsa65Pk }), authKey };
        } finally {
            seed.fill(0);
        }
    } finally {
        keys.wrapKey.fill(0);
        keys.authKey.fill(0);
    }
}
