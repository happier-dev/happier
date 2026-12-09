import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountRecipientKeyUnavailableError, requireVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

export async function readAccountResourceSealRecipient(input: Readonly<{
    request: (path: string, init?: RequestInit) => Promise<Response>;
    homeId: string | null | undefined;
    accountId: string | null | undefined;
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
    if (!currentness.success || currentness.data.mode !== 'e2ee') throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    const recipient = await requireVerifiedResourceRecipientV1({ ...currentness.data, homeId, accountId });
    assertCurrent?.();
    signal?.throwIfAborted();
    return recipient;
}
