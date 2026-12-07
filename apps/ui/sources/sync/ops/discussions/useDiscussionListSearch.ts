import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { getStorage, useSessionDisplayNameProjections } from '@/sync/domains/state/storage';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readableSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { useDiscussionTaskSources } from '@/components/discussions/useDiscussionTaskSources';
import { selectDiscussionListSearch, type DiscussionListScope, type DiscussionRepository, type DiscussionRepositoryListSnapshot } from './discussionRepository';

const RETIRED_LIST: DiscussionRepositoryListSnapshot = Object.freeze({
    items: [], status: 'revoked', errorCode: 'discussion_read_denied', nextCursor: null, incomplete: true,
});

const EMPTY_SOURCE_DISPLAY = { labels: new Map<string, readonly string[]>(), unavailable: false };
const EMPTY_DOC_TITLES: readonly (string | null)[] = [];
const noSearchSubscription = () => () => {};

export type DiscussionListSearchSnapshot = DiscussionRepositoryListSnapshot & Readonly<{
    /** Active-query availability only, not pending work or corpus incompleteness; false when not searching. */
    sourceLabelsUnavailable: boolean;
}>;

/** Open-list demand only: paginate the selected corpus, then search its already-opened display facts. */
export function useDiscussionListSearch(input: Readonly<{
    repository: DiscussionRepository;
    scope: ServerAccountScope;
    accountLifetime: ServerAccountScopeLifetime;
    query: string;
    state: 'active' | 'archived';
    listScope?: DiscussionListScope;
    list?: DiscussionRepositoryListSnapshot;
}>): DiscussionListSearchSnapshot {
    const { repository, scope, accountLifetime, query, state, listScope } = input;
    const hasQuery = query.trim().length > 0;
    const readList = React.useCallback(() => input.list ?? repository.getListSnapshot(listScope).lists[state],
        [input.list, repository, listScope, state]);
    const list = React.useSyncExternalStore(input.list ? noSearchSubscription : repository.subscribe, readList, readList);
    const subscribeLifetime = React.useCallback((notify: () => void) => {
        const retirement = accountLifetime.onRetire(notify);
        return () => retirement.dispose();
    }, [accountLifetime]);
    const readCurrent = React.useCallback(() => accountLifetime.isCurrent()
        && areServerAccountScopesEqual(accountLifetime.scope, scope), [accountLifetime, scope.serverId, scope.accountId]);
    const current = React.useSyncExternalStore(hasQuery ? subscribeLifetime : noSearchSubscription, readCurrent, readCurrent);
    const searching = current && hasQuery;
    const visible = current ? list : RETIRED_LIST;
    const abort = React.useMemo(() => searching ? new AbortController() : null, [searching, repository, listScope, state, accountLifetime]);
    React.useEffect(() => {
        if (!abort) return;
        const retirement = accountLifetime.onRetire(() => abort.abort());
        return () => { retirement.dispose(); abort.abort(); };
    }, [abort, accountLifetime]);
    React.useEffect(() => {
        if (!abort || abort.signal.aborted || !accountLifetime.isCurrent()) return;
        if (list.status === 'idle' || ((list.status === 'ready' || list.status === 'locked') && list.nextCursor)) {
            void repository.loadCompleteList(state, abort.signal, listScope);
        }
    }, [abort, accountLifetime, repository, listScope, state, list.status, list.nextCursor]);

    const addresses = React.useMemo(() => [...new Set(searching ? visible.items.flatMap(row => [
        ...(row.anchor?.kind === 'session' ? [row.anchor.sessionId] : []), ...(row.participantSessionIds ?? []),
    ]) : [])].map(sessionId => ({ serverId: scope.serverId, sessionId })), [searching, visible.items, scope.serverId]);
    const sessionTitles = useSessionDisplayNameProjections(addresses, readableSessionDisplayTitle);
    const docIds = React.useMemo(() => searching ? [...new Set(visible.items.flatMap(row =>
        row.anchor?.kind === 'doc' && areServerProfileIdentifiersEquivalent(row.anchor.doc.ref.serverId, scope.serverId)
            ? [row.anchor.doc.ref.artifactId] : []))] : [], [searching, visible.items, scope.serverId]);
    // Artifact headers already opened for this exact Account/Home are sufficient. No source body read.
    const storage = getStorage();
    const selectDocTitles = useShallow((storeState: ReturnType<typeof storage.getState>) => {
        if (docIds.length === 0) return EMPTY_DOC_TITLES;
        const inScope = areServerAccountScopesEqual(storeState.profileScope, scope);
        return docIds.map(id => {
            const artifact = inScope ? storeState.artifacts[id] : undefined;
            return artifact?.isDecrypted === true && !artifact.draft ? artifact.title : null;
        });
    });
    const readDocTitles = React.useCallback(() => selectDocTitles(storage.getState()), [selectDocTitles, storage]);
    const docTitles = React.useSyncExternalStore(docIds.length ? storage.subscribe : noSearchSubscription, readDocTitles, readDocTitles);
    // The native Task owner reads the authorized Task list once for all requested ids.
    const taskEntries = React.useMemo(() => searching ? visible.items.flatMap(row =>
        row.anchor?.kind === 'task' ? [row.anchor.entry] : [])
        : [], [searching, visible.items]);
    const { resolve: resolveTask, settled: tasksSettled } = useDiscussionTaskSources(scope, taskEntries, searching);
    const sourceDisplay = React.useMemo(() => {
        if (!searching) return EMPTY_SOURCE_DISPLAY;
        const sessions = new Map(addresses.map((address, index) => [address.sessionId, sessionTitles[index]]));
        const docs = new Map(docIds.map((id, index) => [id, docTitles[index]]));
        let unavailable = false;
        const labels = new Map(visible.items.map(row => {
            const values = [
                ...(row.anchor?.kind === 'session' ? [sessions.get(row.anchor.sessionId)] : []),
                ...(row.anchor?.kind === 'doc' ? [areServerProfileIdentifiersEquivalent(row.anchor.doc.ref.serverId, scope.serverId)
                    ? docs.get(row.anchor.doc.ref.artifactId) : undefined] : []),
                ...(row.participantSessionIds ?? []).map(id => sessions.get(id)),
            ];
            if (values.some(label => !label)) unavailable = true;
            if (row.anchor?.kind === 'task') {
                const task = resolveTask(row.anchor.entry);
                if (task) values.push(task.title);
                else if (tasksSettled) unavailable = true;
            }
            return [row.id, values.filter((label): label is string => typeof label === 'string' && label.length > 0)] as const;
        }));
        return { labels, unavailable };
    }, [searching, visible.items, addresses, sessionTitles, docIds, docTitles, resolveTask, scope.serverId, tasksSettled]);
    const previous = React.useRef<DiscussionListSearchSnapshot | undefined>(undefined);
    return React.useMemo(() => {
        const selected = hasQuery ? selectDiscussionListSearch(visible, query, sourceDisplay.labels, previous.current) : visible;
        const result = selected === previous.current && previous.current.sourceLabelsUnavailable === sourceDisplay.unavailable
            ? previous.current : { ...selected, sourceLabelsUnavailable: sourceDisplay.unavailable };
        previous.current = result;
        return result;
    }, [visible, hasQuery, query, sourceDisplay]);
}
