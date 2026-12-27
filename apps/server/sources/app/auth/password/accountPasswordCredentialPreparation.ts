import { decodePasswordCredentialFieldV1, E2eeAccountPasswordCredentialV1Schema, PASSWORD_DERIVED_AUTH_KEY_BYTES_V1, PasswordWrappedRecoverySecretSchema, type E2eeAccountPasswordCredentialV1, type PasswordSignInKeyMaterialV1, type PasswordWrappedRecoverySecret, type PlainAccountPasswordCredentialV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';

import { hashPasswordMaterial, verifyPasswordMaterial } from './passwordMaterialVerifier';

type PasswordPreparationFailure = Readonly<{
    ok: false;
    reason: 'invalid_auth_key' | 'invalid_envelope';
}>;

export async function preparePlainAccountPasswordCredentialV1(
    input: PasswordSignInKeyMaterialV1,
): Promise<Readonly<{ ok: true; credential: PlainAccountPasswordCredentialV1 }>> {
    return {
        ok: true,
        credential: {
            v: 1,
            kind: 'password_verifier',
            kdf: input.kdf,
            authVerifier: await prepareAuthenticationVerifier(decodePasswordCredentialFieldV1(input.authKey)),
        },
    };
}

export async function prepareE2eeAccountPasswordCredentialV1(input: Readonly<{
    envelope: PasswordWrappedRecoverySecret;
    authKey: string;
}>): Promise<Readonly<{ ok: true; credential: E2eeAccountPasswordCredentialV1 }> | PasswordPreparationFailure> {
    const envelope = PasswordWrappedRecoverySecretSchema.safeParse(input.envelope);
    if (!envelope.success) return { ok: false, reason: 'invalid_envelope' };
    let authKey: Uint8Array;
    try {
        authKey = decodePasswordCredentialFieldV1(input.authKey);
    } catch {
        return { ok: false, reason: 'invalid_auth_key' };
    }
    if (authKey.byteLength !== PASSWORD_DERIVED_AUTH_KEY_BYTES_V1) {
        return { ok: false, reason: 'invalid_auth_key' };
    }
    const credential = {
        v: 1 as const,
        kind: 'e2ee_password_envelope' as const,
        envelope: envelope.data,
        authVerifier: await prepareAuthenticationVerifier(authKey),
    };
    const parsed = E2eeAccountPasswordCredentialV1Schema.safeParse(credential);
    return parsed.success
        ? { ok: true, credential: parsed.data }
        : { ok: false, reason: 'invalid_envelope' };
}

async function prepareAuthenticationVerifier(authKey: Uint8Array) {
    return { v: 1 as const, hash: await hashPasswordMaterial(authKey) };
}

export async function verifyAccountPasswordAuthenticationKey(
    credential: Pick<PlainAccountPasswordCredentialV1, 'authVerifier'>,
    authKey: Uint8Array,
): Promise<boolean> {
    return await verifyPasswordMaterial(credential.authVerifier.hash, authKey);
}
