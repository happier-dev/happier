import {
    AccountAvatarRemoveRequestV1Schema,
    AccountAvatarSetRequestV1Schema,
    AccountAvatarUpdateResponseV1Schema,
    type AccountAvatarSourceV1,
    type AccountAvatarUpdateResponseV1,
} from '@happier-dev/protocol/account/profile';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { getStorage } from '@/sync/domains/state/storageStore';
import { captureAccountProfileAction, type AccountProfileActionExecution } from './accountProfileActions';
import { invalidateAccountProfileHttpCache } from './accountProfileHttpCache';

/** Upload a new Account avatar and publish only the Home's validated acknowledgment. */
export async function setAccountAvatar(
    credentials: AuthCredentials,
    image: AccountAvatarSourceV1,
    mounted?: AccountProfileActionExecution,
): Promise<AccountAvatarUpdateResponseV1> {
    const input = AccountAvatarSetRequestV1Schema.parse({ image });
    const action = captureAccountProfileAction(credentials, 'account.avatar.set', {
        staleScopeError: 'account_avatar_stale_scope',
        failureMessage: 'Failed to update account avatar',
        invalidResponseMessage: 'Failed to parse set account avatar response',
    }, mounted);
    const result = AccountAvatarUpdateResponseV1Schema.parse(await action.execute(input));
    action.assertCurrent();
    invalidateAccountProfileHttpCache({
        credentials,
        serverId: action.scope.serverId,
        accountId: action.scope.accountId,
    });

    const state = getStorage().getState();
    if (result.timestamp >= state.profile.timestamp) {
        state.applyProfile({ ...state.profile, avatar: result.avatar, timestamp: result.timestamp });
    }
    return result;
}

/** Remove the current Account avatar and publish only the Home's validated acknowledgment. */
export async function removeAccountAvatar(
    credentials: AuthCredentials,
    mounted?: AccountProfileActionExecution,
): Promise<AccountAvatarUpdateResponseV1> {
    const input = AccountAvatarRemoveRequestV1Schema.parse({});
    const action = captureAccountProfileAction(credentials, 'account.avatar.remove', {
        staleScopeError: 'account_avatar_stale_scope',
        failureMessage: 'Failed to remove account avatar',
        invalidResponseMessage: 'Failed to parse remove account avatar response',
    }, mounted);
    const result = AccountAvatarUpdateResponseV1Schema.parse(await action.execute(input));
    action.assertCurrent();
    invalidateAccountProfileHttpCache({
        credentials,
        serverId: action.scope.serverId,
        accountId: action.scope.accountId,
    });

    const state = getStorage().getState();
    if (result.timestamp >= state.profile.timestamp) {
        state.applyProfile({ ...state.profile, avatar: null, timestamp: result.timestamp });
    }
    return result;
}
