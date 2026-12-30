import { ACCOUNT_API_TOKENS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { accountApiTokenLabelBindingV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import type { PrivateLabelReadV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { listCurrentAccountApiTokens } from '@/sync/api/account/apiTokens';
import { isActionApprovalRequiredInState } from '@/sync/domains/settings/actionsSettings';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createPrivateLabelClientForActionAccountContext } from '@/sync/ops/privateLabels/privateLabelClient';

/** An already admitted display reference may read the Account's private label without opening a new Ask. */
export async function readAccountApiTokenLabel(
    tokenId: string,
    account: LazyActionAccountContext,
    options: Readonly<{ includeChildren?: true; signal?: AbortSignal }> = {},
): Promise<{ name: string; createdAt: string } | null> {
    const { includeChildren, signal } = options;
    account.assertCurrent();
    const settings = await account.readSettings();
    account.assertCurrent();
    if (isActionApprovalRequiredInState({ settings }, ACCOUNT_API_TOKENS_LIST_ACTION_ID_V1, { surface: 'ui' })) return null;
    const read = await listCurrentAccountApiTokens({ tokenId, includeChildren }, { accountContext: account, signal });
    const token = 'tokens' in read ? read.tokens.find(row => row.tokenId === tokenId) : undefined;
    if (!token) return null;
    const name = await openAccountApiTokenLabel(tokenId, token.label, account, signal);
    return name ? { name, createdAt: token.createdAt } : null;
}

export async function openAccountApiTokenLabel(
    tokenId: string,
    label: PrivateLabelReadV1,
    account: LazyActionAccountContext,
    signal?: AbortSignal,
): Promise<string | null> {
    return createPrivateLabelClientForActionAccountContext(account).open({
        binding: accountApiTokenLabelBindingV1(tokenId), label, signal,
        readPolicy: { kind: 'account-owned', contentEncryptionMode: await account.resolveAccountMode(signal) },
    });
}
