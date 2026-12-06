import { decodePasswordCredentialFieldV1, encodePasswordCredentialFieldV1, type PasswordEnvelopeKdfV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import type { ServerFetch } from '@/sync/http/client';
import { preloginEmailPassword, unlockEmailPassword } from '@/sync/api/auth/emailPassword';
import { arePasswordEnvelopeKdfsEqual, derivePasswordKeys, openPasswordEnvelope } from './passwordEnvelope';

type PasswordRecoveryInput = Readonly<{
    request: ServerFetch;
    email: string;
    password: string;
    signal?: AbortSignal;
}>;

export async function withPasswordRecoveryEnvelope<T>(
    input: PasswordRecoveryInput,
    use: (unlocked: Readonly<{
        secret: Uint8Array;
        locator: Uint8Array | undefined;
        homeId: string | undefined;
        accountId: string;
        authKey: Uint8Array;
        wrappingKey: Uint8Array;
        kdf: PasswordEnvelopeKdfV1;
    }>) => Promise<T>,
): Promise<T> {
    const prelogin = await preloginEmailPassword(input.request, input.email);
    if (prelogin.kind !== 'e2ee_password_unlock') throw new Error('password_authentication_failed');
    const keys = await derivePasswordKeys(input.password, prelogin.kdf, { signal: input.signal });
    let secret: Uint8Array | undefined;
    try {
        const unlocked = await unlockEmailPassword(input.request, {
            v: 1, email: input.email, authKey: encodePasswordCredentialFieldV1(keys.authKey),
        });
        const { envelope } = unlocked;
        if (!arePasswordEnvelopeKdfsEqual(prelogin.kdf, envelope.kdf)
            || (envelope.v === 2 && (envelope.accountId !== unlocked.expectedAccountId
                || envelope.homeId !== unlocked.challenge.audience.serverIdentityId
                || unlocked.proofSuite !== 'ml-dsa-65'))) throw new Error('password_authentication_failed');
        secret = await openPasswordEnvelope(envelope, keys.wrapKey);
        if (input.signal?.aborted) throw new Error('action_account_scope_changed');
        return await use({ secret, locator: envelope.v === 2 ? decodePasswordCredentialFieldV1(envelope.accountSigningPublicKey) : undefined,
            homeId: unlocked.challenge.audience.serverIdentityId,
            accountId: unlocked.expectedAccountId, authKey: keys.authKey, wrappingKey: keys.wrapKey, kdf: prelogin.kdf });
    } finally {
        keys.authKey.fill(0);
        keys.wrapKey.fill(0);
        secret?.fill(0);
    }
}

/** The disclosure modal owns the recovered backup while visible. */
export async function recoverPasswordEnvelopeSecret(input: PasswordRecoveryInput): Promise<Uint8Array | string> {
    return await withPasswordRecoveryEnvelope(input, async ({ secret, locator }) => (
        locator ? formatRecoveryKey(secret, locator) : secret.slice()
    ));
}
