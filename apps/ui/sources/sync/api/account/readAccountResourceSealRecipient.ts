import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountRecipientKeyUnavailableError, requireOwnAccountSealRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

/** The caller's own Account recipient: the Home supplies the current proof, local custody decides the key. */
export async function readAccountResourceSealRecipient(input: Readonly<{
    request: (path: string, init?: RequestInit) => Promise<Response>;
    homeId: string | null | undefined;
    accountId: string | null | undefined;
    readLocalXWingPublicKey: () => Promise<Uint8Array | null | undefined>;
    signal?: AbortSignal;
    assertCurrent?: () => void;
}>) {
    const { request, homeId, accountId, signal, assertCurrent } = input;
    if (!homeId || !accountId) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    assertCurrent?.();
    signal?.throwIfAborted();
    const response = await request(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, { method: 'GET', signal });
    if (!response.ok) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    const currentness = AccountEncryptionCurrentnessResponseSchema.safeParse(await response.json());
    if (!currentness.success || currentness.data.mode !== 'e2ee' || !currentness.data.signedXWingRecipient) {
        throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    }
    const { signedXWingRecipient } = currentness.data;
    const xWingPublicKey = await input.readLocalXWingPublicKey();
    const recipient = await requireOwnAccountSealRecipientV1({ signedXWingRecipient, homeId,
        own: xWingPublicKey ? { accountId, xWingPublicKey } : null });
    assertCurrent?.();
    signal?.throwIfAborted();
    return { ...recipient, signedXWingRecipient };
}
