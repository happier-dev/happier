import {
    decodePasswordCredentialFieldV1,
    parseAccountPasswordCredentialV1,
    type AccountPasswordCredentialV1,
    type E2eeAccountPasswordCredentialV1,
    type PasswordWrappedRecoverySecretV2,
} from '@happier-dev/protocol/auth/accountPasswordCredential';
import { db } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { verifyPasswordMaterial } from './passwordMaterialVerifier';

type RotationPasswordCredential = Readonly<{ revision: null } | {
    revision: number;
    credential: E2eeAccountPasswordCredentialV1;
    /** The email identity lifetime that the Key Challenge password evidence names. */
    nativeIdentityId: string;
}>;

async function readRotationPasswordCredential(
    reader: Pick<Tx, 'accountPasswordCredential'>,
    accountId: string,
): Promise<RotationPasswordCredential | null> {
    const row = await reader.accountPasswordCredential.findUnique({
        where: { accountId }, select: { revision: true, credential: true,
            account: { select: { AccountIdentity: { where: { provider: 'email' }, select: { id: true } } } } },
    });
    if (!row) return { revision: null };
    const parsed = parseAccountPasswordCredentialV1('e2ee', row.credential);
    const nativeIdentityId = row.account.AccountIdentity[0]?.id;
    if (!parsed.ok || parsed.mode !== 'e2ee' || !nativeIdentityId) return null;
    return { revision: row.revision, credential: parsed.credential, nativeIdentityId };
}

/** Run the existing password verifier before taking the Account write fence. */
export async function verifyPasswordForRecoveryRotation(
    accountId: string,
    expectedRevision: number,
    passwordAuthKey: string,
): Promise<string | null> {
    const password = await readRotationPasswordCredential(db, accountId);
    if (!password || password.revision !== expectedRevision) return null;
    const { hash } = password.credential.authVerifier;
    const key = decodePasswordCredentialFieldV1(passwordAuthKey);
    try {
        return await verifyPasswordMaterial(hash, key) ? hash.digest : null;
    } finally {
        key.fill(0);
    }
}

/** Read the same credential under Account admission and validate its envelope binding. */
export async function readPasswordCredentialForRecoveryRotationInTx(tx: Tx, scope: Readonly<{
    homeId: string; accountId: string; locator: string; mlDsa65Pk: string; rotated: boolean;
}>): Promise<RotationPasswordCredential | null> {
    const password = await readRotationPasswordCredential(tx, scope.accountId);
    if (!password || password.revision === null) return password;
    const { envelope } = password.credential;
    if (envelope.accountSigningPublicKey !== scope.locator) return null;
    if (scope.rotated !== (envelope.v === 2)) return null;
    if (envelope.v === 2 && (envelope.homeId !== scope.homeId || envelope.accountId !== scope.accountId
        || envelope.mlDsa65Pk !== scope.mlDsa65Pk)) return null;
    return password;
}

/** The password derived-authentication verifier survives; only its recovery envelope is replaced. */
export async function replacePasswordEnvelopeForRecoveryRotationInTx(tx: Tx, value: Readonly<{
    accountId: string;
    password: Extract<RotationPasswordCredential, { revision: number }>;
    envelope: PasswordWrappedRecoverySecretV2;
}>): Promise<boolean> {
    return await replaceAccountPasswordCredentialAtRevisionInTx(tx, {
        accountId: value.accountId, revision: value.password.revision,
        credential: { ...value.password.credential, envelope: value.envelope },
    });
}

/** All Account Password Security replacements must retain the caller's fenced credential revision. */
export async function replaceAccountPasswordCredentialAtRevisionInTx(tx: Tx, value: Readonly<{
    accountId: string;
    revision: number;
    credential: AccountPasswordCredentialV1;
}>): Promise<boolean> {
    const changed = await tx.accountPasswordCredential.updateMany({
        where: { accountId: value.accountId, revision: value.revision },
        data: { credential: value.credential, revision: { increment: 1 } },
    });
    return changed.count === 1;
}
