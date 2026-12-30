import * as React from 'react';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { ProjectSourceRepositorySelectorV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { SelectionListSectionFailure } from '@/components/ui/selectionList/selectionListSectionFailure';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readGithubRepositoryDirectory, repositoryDirectoryFailure, useConnectedGithubAccounts } from './githubRepositoryDirectory';

type UnreadPage = Readonly<{ credentialRef: QualifiedConnectedAccountRef; cursor?: string }>;
type Directory = Readonly<{
    key: string;
    repositories: readonly ProjectSourceRepositorySelectorV1[];
    unread: readonly UnreadPage[];
    status: 'reading' | 'settled' | 'failed';
    failure: string | null;
}>;

export type GithubRepositories = Readonly<{
    repositories: readonly ProjectSourceRepositorySelectorV1[];
    /** Pages GitHub still holds; a new key whenever they change. */
    unreadKey: string | null;
    reading: boolean;
    failure: string | null;
    readMore: () => void;
    /** No account here can name a repository: none is connected, or those that are answered with none. */
    needsAccount: boolean;
}>;

const NONE: readonly ProjectSourceRepositorySelectorV1[] = Object.freeze([]);

/**
 * What the Account's connected GitHub accounts can open, without a Machine: the first page of each when `presented`,
 * the next ones when the list's end asks for them or while the person searches (a name may stand on any page).
 */
export function useGithubRepositories(
    scope: ServerAccountScope | null,
    options: Readonly<{ profileMatchesTarget: boolean; presented: boolean; searching: boolean }>,
): GithubRepositories {
    const { connected, background } = useConnectedGithubAccounts(scope, options.profileMatchesTarget);
    const key = scope && connected.length > 0
        ? JSON.stringify([scope.serverId, scope.accountId, connected.map(account => account.ref)]) : null;
    const [held, setHeld] = React.useState<Directory | null>(null);
    const directory = held && held.key === key ? held : null;
    const readRef = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => {
        readRef.current?.abort();
        readRef.current = null;
    }, [key]);
    const readMore = useEventCallback(() => {
        if (!scope || !key || readRef.current) return;
        const controller = new AbortController();
        readRef.current = controller;
        const before = directory ?? { repositories: NONE, unread: connected.map((account): UnreadPage => ({ credentialRef: account.ref })) };
        setHeld({ key, repositories: before.repositories, unread: before.unread, status: 'reading', failure: null });
        void Promise.all(before.unread.map(async (page) => {
            try {
                return { page, read: await readGithubRepositoryDirectory({ scope, ...page }, controller.signal) };
            } catch (error) {
                return { page, failure: error instanceof SelectionListSectionFailure ? error.hint : repositoryDirectoryFailure(undefined).hint };
            }
        })).then((results) => {
            if (controller.signal.aborted) return;
            readRef.current = null;
            const failure = results.find((result) => result.failure !== undefined)?.failure ?? null;
            setHeld({
                key,
                repositories: [...before.repositories, ...results.flatMap(({ read }) => read?.repositories.map((repository) => repository.source) ?? [])],
                // An account that could not be read keeps its page, so Retry asks only for that one.
                unread: results.flatMap(({ page, read, failure: failed }): UnreadPage[] => failed !== undefined ? [page]
                    : read?.nextCursor ? [{ credentialRef: page.credentialRef, cursor: read.nextCursor }] : []),
                status: failure ? 'failed' : 'settled',
                failure,
            });
        });
    });
    const wanted = key !== null && options.presented
        && (directory === null || (directory.status === 'settled' && options.searching && directory.unread.length > 0));
    React.useEffect(() => {
        if (wanted) readMore();
    }, [directory, key, readMore, wanted]);
    const accountsUnread = !options.profileMatchesTarget && background.status === 'failed';
    return React.useMemo((): GithubRepositories => accountsUnread
        ? { repositories: NONE, unreadKey: null, reading: false,
            failure: repositoryDirectoryFailure(background.errorCode).hint, readMore: background.retry, needsAccount: false }
        : {
            repositories: directory?.repositories ?? NONE,
            unreadKey: directory && directory.unread.length > 0 ? JSON.stringify(directory.unread.map((page) => page.cursor ?? null)) : null,
            reading: key !== null && (directory === null || directory.status === 'reading'),
            failure: directory?.failure ?? null,
            readMore,
            // Only the Account's own profile hears of a new sign-in, so only there is one offered.
            needsAccount: options.profileMatchesTarget && (key === null || (directory?.status === 'settled'
                && directory.repositories.length === 0 && directory.unread.length === 0)),
        }, [accountsUnread, background.errorCode, background.retry, directory, key, options.profileMatchesTarget, readMore]);
}
