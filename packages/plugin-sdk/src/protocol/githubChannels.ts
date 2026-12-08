export {
    GITHUB_CHANNEL_ACTION_IDS,
    GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID,
    GITHUB_WEBHOOK_ACTION_ID,
    GITHUB_WEBHOOK_COMMENT_PERMISSION_ACTION_ID,
} from '@happier-dev/protocol/identity/githubApps';
import {
    GitHubChannelRepositoryCredentialSelectionV1Schema,
    type GitHubChannelRepositoryCredentialSelectionV1,
} from '@happier-dev/protocol/identity/githubApps';

export function tryReadGitHubChannelRepositoryCredentialSelectionV1(
    value: unknown,
): GitHubChannelRepositoryCredentialSelectionV1 | null {
    const result = GitHubChannelRepositoryCredentialSelectionV1Schema.safeParse(value);
    return result.success ? result.data : null;
}
