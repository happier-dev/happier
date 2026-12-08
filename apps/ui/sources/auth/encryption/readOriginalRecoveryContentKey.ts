import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, readVerifiedAccountRecoveryHistoryCapsuleV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { openAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { HappyError } from '@/utils/errors/errors';
import type { ServerFetch } from '@/sync/http/client';

export async function readOriginalRecoveryContentKey(input: Readonly<{
    request: ServerFetch;
    homeId: string;
    accountId: string;
    locator: Uint8Array;
    secret: Uint8Array;
    assertCurrent: () => void;
}>): Promise<string> {
    const { homeId, accountId, locator, secret, assertCurrent } = input;
    const unavailable = () => new HappyError('Account recovery history is unavailable', false, {
        kind: 'auth', code: 'history_unavailable',
    });
    const response = await input.request(ACCOUNT_RECOVERY_HISTORY_PATH_V1, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ homeId, accountId, locator: encodeBase64(locator, 'base64url') }),
    }, { retry: 'none' });
    assertCurrent();
    if (!response.ok) throw unavailable();

    const received = await response.json().catch(() => null);
    const admitted = await readVerifiedAccountRecoveryHistoryCapsuleV1(received, { homeId, accountId, locator });
    assertCurrent();
    if (!admitted) throw unavailable();

    const contentRoot = deriveAccountContentRootV2(secret);
    const seed = deriveAccountXWingSeedV1(contentRoot);
    try {
        const recipient = await createXWingDraft11Recipient(seed);
        recipient.secretKey.fill(0);
        assertCurrent();
        if (encodeBase64(recipient.publicKey, 'base64url') !== admitted.binding.xWingDraft11Pk) throw unavailable();
        const history = openAccountRecoveryHistoryV1({ ...admitted, contentRoot });
        if (!history) throw unavailable();
        try {
            return encodeBase64(history.legacyContentKey, 'base64url');
        } finally {
            history.legacyContentKey.fill(0);
            for (const root of history.predecessorContentRoots) root.fill(0);
        }
    } finally {
        seed.fill(0);
        contentRoot.fill(0);
    }
}
