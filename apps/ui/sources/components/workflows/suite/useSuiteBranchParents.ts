import * as React from 'react';

import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type { SuiteDatabaseChoice, SuiteDatabaseParentPage, SuiteStartingStateSources } from './suiteStartingStateSources';

type Database = Pick<SuiteDatabaseChoice, 'environmentId' | 'targetLinkId'>;
type Read = Readonly<{ key: string; pages: readonly SuiteDatabaseParentPage[]; error: string | null }>;

export type SuiteBranchParents = Readonly<{
    branches: SuiteDatabaseParentPage['branches'];
    /** The branch a run is made from: the one asked for, else the one the database is linked to. */
    selectedId: string | null;
    name: string | null;
    linkedId: string | null;
    /** Every page is read and the asked for branch is on none of them. */
    gone: boolean;
    error: string | null;
    retry: () => void;
    /** The person looks at the list, so it is read to its end. */
    readAll: () => void;
}>;

/** The branches a database can be branched from, page by page: as far as the chosen one's name, and to the end once the list is opened. */
export function useSuiteBranchParents(read: SuiteStartingStateSources['readDatabaseParents'] | null, database: Database | null, wantedId: string | undefined): SuiteBranchParents {
    const environmentId = database?.environmentId;
    const targetLinkId = database?.targetLinkId;
    const key = `${environmentId}|${targetLinkId}`;
    const [state, setState] = React.useState<Read | null>(null);
    const [openedKey, setOpenedKey] = React.useState<string | null>(null);
    const current = state?.key === key ? state : null;
    const pages = current?.pages ?? [];
    const branches = React.useMemo(() => (current?.pages ?? []).flatMap(page => page.branches), [current?.pages]);
    const last = pages.at(-1);
    const linkedId = pages[0]?.linkedParentId ?? null;
    const selectedId = wantedId ?? linkedId;
    const found = branches.find(branch => branch.branchId === selectedId);
    const complete = last !== undefined && last.nextCursor === null;
    const error = current?.error ?? null;
    const wanted = error === null && !complete && (last === undefined || openedKey === key || found === undefined);
    const cursor = last?.nextCursor ?? undefined;
    React.useEffect(() => {
        if (!read || environmentId === undefined || targetLinkId === undefined || !wanted) return;
        const controller = new AbortController();
        const keep = (next: (pages: readonly SuiteDatabaseParentPage[]) => Omit<Read, 'key'>) => {
            if (!controller.signal.aborted) setState(previous => ({ key, ...next(previous?.key === key ? previous.pages : []) }));
        };
        read({ environmentId, targetLinkId, ...(cursor === undefined ? {} : { cursor }) }, controller.signal).then(
            page => keep(known => ({ pages: [...known, page], error: null })),
            (reason: unknown) => keep(known => ({ pages: known, error: resolveActionExecutionErrorMessage(reason, t('common.requestFailed')) })),
        );
        return () => controller.abort();
    }, [cursor, environmentId, key, read, targetLinkId, wanted]);
    return {
        branches, selectedId, linkedId, error, gone: complete && wantedId !== undefined && found === undefined,
        name: found?.name ?? (complete && wantedId === undefined ? linkedId : null),
        retry: () => setState(previous => previous && { ...previous, error: null }),
        readAll: () => setOpenedKey(key),
    };
}
