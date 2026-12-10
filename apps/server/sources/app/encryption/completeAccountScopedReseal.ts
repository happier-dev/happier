import type { AccountScopedResealCompletionRequest } from '@happier-dev/protocol/account/encryptionMode';

import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';

import { markAccountChanged } from '@/app/changes/markAccountChanged';
import type { Tx } from '@/storage/inTx';

import { publishAccountEncryptionCurrentnessAfterTx } from './accountEncryptionCurrentness';
import { acquireAccountEncryptionTransitionFenceInTx } from './accountEncryptionTransition';
import { readAccountScopedWritePolicyRejectionInTx } from './accountScopedWritePolicy';

/** Commit the Account fact only while the selected current revisions and root still match. */
export async function completeAccountScopedResealInTx(
    tx: Tx,
    accountId: string,
    request: AccountScopedResealCompletionRequest,
): Promise<boolean> {
    if (!pqcWriterActivationEnabled) return false;
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'exclusive', { includeSettings: true });
    if (fence.status !== 'ready'
        || fence.account.currentness.encryptionMode !== 'e2ee'
        || !fence.account.accountScopedWriteV2At) return false;

    const account = await tx.account.findUniqueOrThrow({
        where: { id: accountId },
        select: { accountScopedResealComplete: true, xWingContentPublicKey: true },
    });
    // The write switch commits only for an admitted binding. Rotation replaces
    // this same persisted key and clears the completion fact under the fence.
    if (!account.xWingContentPublicKey
        || Buffer.from(account.xWingContentPublicKey).toString('base64url') !== request.accountXWingPk) return false;
    if (account.accountScopedResealComplete) return true;
    if (fence.account.settingsVersion !== request.expectedSettingsVersion) return false;
    if (fence.account.settings !== null && await readAccountScopedWritePolicyRejectionInTx(tx, accountId, fence, {
        kind: 'account_settings', ciphertext: fence.account.settings,
    })) return false;

    const { verifySelectedCredentialResealRevisionsInTx } = await import(
        '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository'
    );
    if (!await verifySelectedCredentialResealRevisionsInTx(tx, accountId, fence, request.credentials)) return false;

    await tx.account.update({ where: { id: accountId }, data: { accountScopedResealComplete: true }, select: { id: true } });
    await markAccountChanged(tx, { accountId, kind: 'account', entityId: 'self' });
    await publishAccountEncryptionCurrentnessAfterTx(tx, accountId);
    return true;
}
