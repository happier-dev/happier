import * as React from 'react';
import type { AccountProfile } from '@happier-dev/protocol/account/profile';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { ScmCredentialFreeRepositorySelectorV1Schema, type ScmCredentialFreeRepositorySelectorV1 } from '@happier-dev/protocol/scm/repositoryClone';
import { GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID } from '@happier-dev/protocol/identity/githubApps';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { GITHUB_REPOSITORY_DIRECTORY_ACTION_ID_V1, GithubRepositoryDirectoryResultV1Schema,
    GITHUB_SCM_HOSTING_PROVIDER_ID } from '@happier-dev/plugins-scm-github/repository-directory';

import { SelectionListSectionFailure } from '@/components/ui/selectionList/selectionListSectionFailure';
import { useScopedConnectedAccounts } from '@/hooks/server/connectedServices/useScopedConnectedAccounts';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { useProfile } from '@/sync/store/hooks';
import { t } from '@/text';

export type GithubDirectoryRepository = Readonly<{
    repositoryId: string;
    source: ScmCredentialFreeRepositorySelectorV1;
    defaultBranch: string | null;
}>;
export type GithubRepositoryDirectoryPage = Readonly<{
    repositories: readonly GithubDirectoryRepository[];
    nextCursor: string | null;
    partial: boolean;
}>;

/** Why a repository directory could not be read, in the sentence every picker shows for it. */
export function repositoryDirectoryFailure(code: string | undefined): SelectionListSectionFailure {
    const cause = code ?? 'repository_directory_unavailable';
    const hint = cause === 'github_unauthorized' ? t('connectedServices.purposeTargets.accountReconnect')
        : cause === 'github_rate_limited' || cause === 'github_secondary_rate_limited' ? t('session.providerEndpointFailure.rateLimited')
        : t('errors.errorWithCode', { message: t('common.error'), code: cause });
    return new SelectionListSectionFailure({ hint, causeKey: cause });
}

/** A credential-free selector for one github.com repository; null when the name is not one. */
export function githubRepositorySelector(nameWithOwner: string, defaultBranch: string | null): ScmCredentialFreeRepositorySelectorV1 | null {
    const source = ScmCredentialFreeRepositorySelectorV1Schema.safeParse({
        provider: { id: GITHUB_SCM_HOSTING_PROVIDER_ID, kind: 'github', displayName: t('settings.github'), baseUrl: 'https://github.com' },
        repository: { nameWithOwner, ...(defaultBranch ? { defaultBranch } : {}) }, protocol: 'https',
    });
    return source.success ? source.data : null;
}

/**
 * One page of what a connected GitHub account can open, read by the GitHub plugin on that account; no Machine takes
 * part. Null once aborted.
 */
export async function readGithubRepositoryDirectory(input: Readonly<{
    scope: ServerAccountScope;
    credentialRef: QualifiedConnectedAccountRef;
    query?: string;
    cursor?: string;
}>, signal: AbortSignal): Promise<GithubRepositoryDirectoryPage | null> {
    const query = input.query?.trim();
    const result = await scopedHomeActionExecutor(input.scope)(ACTION_INVOKE_ACTION_ID_V1, {
        action: { pluginId: GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId, localId: GITHUB_REPOSITORY_DIRECTORY_ACTION_ID_V1 },
        input: { credentialRef: input.credentialRef, ...(query ? { query } : {}), ...(input.cursor ? { cursor: input.cursor } : {}) },
    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal });
    if (signal.aborted) return null;
    if (!result.ok) throw repositoryDirectoryFailure(result.errorCode);
    const parsed = GithubRepositoryDirectoryResultV1Schema.safeParse(result.result);
    if (!parsed.success) throw new Error('github_repository_directory_invalid');
    if (parsed.data.kind === 'failed') throw repositoryDirectoryFailure(parsed.data.code);
    return {
        repositories: parsed.data.repositories.flatMap(({ repositoryId, repositoryKey, defaultBranch }) => {
            const source = githubRepositorySelector(repositoryKey, defaultBranch);
            return source ? [{ repositoryId, source, defaultBranch }] : [];
        }),
        nextCursor: parsed.data.nextCursor,
        partial: parsed.data.partial,
    };
}

export function filterConnectedGithubAccounts(listed: Readonly<AccountProfile['connectedAccountsV4']>) {
    return listed.filter(account => account.status === 'connected'
        && account.authenticationModeId !== GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID
        && account.ref.service.pluginId === GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId
        && account.ref.service.localId === GITHUB_CONNECTED_ACCOUNT_SERVICE.localId);
}

/** The Account's connected GitHub accounts that can read a directory (an App installation only serves its Channel): the active Account's own profile, or a read of the selected Home's. */
export function useConnectedGithubAccounts(scope: ServerAccountScope | null, profileMatchesTarget: boolean) {
    const profileAccounts = useProfile(profile => profile.connectedAccountsV4 ?? [], ['connectedAccountsV4']);
    const background = useScopedConnectedAccounts(scope, Boolean(scope && !profileMatchesTarget));
    // Signed-out accounts keep their number, so a name here is the same as in Settings.
    const listed = profileMatchesTarget ? profileAccounts : background.accounts;
    const connected = React.useMemo(() => scope ? filterConnectedGithubAccounts(listed) : [], [listed, scope]);
    return { listed, connected, background };
}
