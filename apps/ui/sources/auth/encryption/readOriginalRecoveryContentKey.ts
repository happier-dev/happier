import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, readVerifiedAccountRecoveryHistoryCapsuleV1, type AccountRecoveryRotationBindingV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { openAccountRecoveryHistoryV1, openAccountRecoveryHistoryLegacySecretV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { HappyError } from '@/utils/errors/errors';
import type { ServerFetch } from '@/sync/http/client';
import { assertRecoveryHistoryResponseAvailable, isTemporaryRecoveryHistoryReadFailure } from '@/sync/encryption/readScopedRecoveryHistory';

type RecoveryHistoryInput = Readonly<{
    request: ServerFetch;
    homeId: string;
    accountId: string;
    locator: Uint8Array;
    secret: Uint8Array;
    assertCurrent: () => void;
}>;

function unavailable() {
    return new HappyError('Account recovery history is unavailable', false, {
        kind: 'auth', code: 'history_unavailable',
    });
}

async function withAdmittedRecoveryHistory<T>(
    input: RecoveryHistoryInput,
    use: (admitted: NonNullable<Awaited<ReturnType<typeof readVerifiedAccountRecoveryHistoryCapsuleV1>>>, contentRoot: Uint8Array) => Promise<T> | T,
    expectedProof?: AccountRecoveryRotationBindingV1,
): Promise<T> {
    const { homeId, accountId, locator, secret, assertCurrent } = input;
    const response = await input.request(ACCOUNT_RECOVERY_HISTORY_PATH_V1, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ homeId, accountId, locator: encodeBase64(locator, 'base64url') }),
    }, { retry: 'none' }).then(response => {
        assertCurrent();
        assertRecoveryHistoryResponseAvailable(response.status);
        return response;
    }).catch(async (error: unknown) => {
        if (!await isTemporaryRecoveryHistoryReadFailure(error)) throw error;
        assertCurrent();
        throw new HappyError('Account recovery history could not be read', true, { kind: 'network', cause: error });
    });
    if (!response.ok) throw unavailable();

    const received = await response.json().catch(() => null);
    const admitted = await readVerifiedAccountRecoveryHistoryCapsuleV1(received, { homeId, accountId, locator }, expectedProof);
    assertCurrent();
    if (!admitted) throw unavailable();

    const contentRoot = deriveAccountContentRootV2(secret);
    const seed = deriveAccountXWingSeedV1(contentRoot);
    try {
        const recipient = await createXWingDraft11Recipient(seed);
        recipient.secretKey.fill(0);
        assertCurrent();
        if (encodeBase64(recipient.publicKey, 'base64url') !== admitted.binding.xWingDraft11Pk) throw unavailable();
        return await use(admitted, contentRoot);
    } finally {
        seed.fill(0);
        contentRoot.fill(0);
    }
}

export function readOriginalRecoveryContentKey(input: RecoveryHistoryInput): Promise<string> {
    return withAdmittedRecoveryHistory(input, (admitted, contentRoot) => {
        const history = openAccountRecoveryHistoryV1({ ...admitted, contentRoot });
        if (!history) throw unavailable();
        try {
            return encodeBase64(history.legacyContentKey, 'base64url');
        } finally {
            history.legacyContentKey.fill(0);
            for (const root of history.predecessorContentRoots) root.fill(0);
        }
    });
}

/** Read the original secret for an incumbent proof after the current local key admits the Home's prepared binding. */
export function readOriginalRecoverySecretForModeConversion(
    input: RecoveryHistoryInput,
    expectedProof: AccountRecoveryRotationBindingV1,
): Promise<Uint8Array> {
    return withAdmittedRecoveryHistory(input, async admitted => {
        const signingSeed = deriveAccountSigningSeedV2(input.secret);
        try {
            const publicKey = await deriveAccountMlDsa65PublicKey(signingSeed);
            input.assertCurrent();
            if (encodeBase64(publicKey, 'base64url') !== admitted.binding.mlDsa65Pk) throw unavailable();
            const original = openAccountRecoveryHistoryLegacySecretV1({ ...admitted, recoverySecret: input.secret });
            if (!original) throw unavailable();
            return original;
        } finally {
            signingSeed.fill(0);
        }
    }, expectedProof);
}
