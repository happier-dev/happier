import { useEffect, useMemo, useReducer, useState } from 'react';

import { usePageEditorRecordSource } from '@/components/browser/pageEditor/usePageEditorRecordSource';
import type { PageEditorRecordResult, PageEditorRecordSnapshot } from '@/sync/domains/browser/pageEdits/record';
import type { PageEditorEntry, PageEditorVersionId, PageEditorWhere } from '@/sync/domains/browser/pageEdits/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { DeploymentVersionView } from './deploymentVersionViews';
import { servedChoice } from './servedChange';

export type PageChangeSource = Readonly<{
    projectSourceId: string;
    environmentId: string;
    key: string;
    revision: number;
}>;

export type PageChangeVersion = Readonly<{
    id: PageEditorVersionId;
    name: string | null;
    entries: readonly PageEditorEntry[];
}>;

type PageChangeDraft = Readonly<{
    key: string;
    environmentId: string;
    revision: number;
    pageAddress: string;
    where: PageEditorWhere;
    versions: readonly PageChangeVersion[];
}>;

type EmptyPageChange = Readonly<{ pageAddress: null; where: null; versions: readonly [] }>;
type PageChangeRead =
    | (EmptyPageChange & Readonly<{ status: 'loading' }>)
    | (EmptyPageChange & Readonly<{ status: 'unavailable';
        failure?: Exclude<PageEditorRecordResult<PageEditorRecordSnapshot | null>, { kind: 'ok' }>;
    }>)
    | (Readonly<{ status: 'ready' }> & PageChangeDraft);

/** Select from the already loaded change so opening other details never reads a private Page Editor record. */
export function pageChangeSource(projectSourceId: string, version: Pick<DeploymentVersionView,
    'key' | 'environmentId' | 'revision' | 'serving' | 'choices'>): PageChangeSource | null {
    const choice = servedChoice(version);
    if (!choice || choice.original || choice.value.kind !== 'page') return null;
    const { environmentId, key, revision } = version;
    return { projectSourceId, environmentId, key, revision };
}

const pending = { status: 'loading', pageAddress: null, where: null, versions: [] } as const;
const unavailable = { ...pending, status: 'unavailable' } as const;

export function usePageChange(lifetime: ServerAccountScopeLifetime | null, selection: PageChangeSource | null) {
    const { projectSourceId, environmentId, key, revision } = selection ?? {};
    const source = usePageEditorRecordSource(lifetime, projectSourceId, environmentId);
    const owner = useMemo(() => source && key !== undefined ? source.recordForKey(key) : undefined, [source, key]);
    const [attempt, retry] = useReducer((current: number) => current + 1, 0);
    const [settled, setSettled] = useState<{
        owner: NonNullable<typeof owner>; revision: number; attempt: number; read: PageChangeRead;
    }>();
    useEffect(() => {
        if (!owner || key === undefined || !lifetime?.isCurrent() || environmentId === undefined || revision === undefined) return;
        const cancellation = new AbortController();
        const retirement = lifetime.onRetire(() => cancellation.abort());
        const finish = (read: PageChangeRead) => {
            if (!cancellation.signal.aborted && lifetime.isCurrent()) setSettled({ owner, revision, attempt, read });
        };
        void owner.reopen(cancellation.signal).then(result => {
            if (result.kind !== 'ok') return finish({ ...unavailable, failure: result });
            if (result.value?.revision !== revision) return finish(unavailable);
            const { pageAddress, where, versions } = result.value.draft;
            finish({ status: 'ready', environmentId, key, revision, pageAddress, where,
                versions: versions.map(({ id, name, entries }) => ({ id, name: name ?? null, entries })) });
        }, () => finish(unavailable));
        return () => { retirement.dispose(); cancellation.abort(); };
    }, [lifetime, owner, environmentId, key, revision, attempt]);
    if (!selection || !owner || !lifetime?.isCurrent()) return null;
    const read = settled && settled.owner === owner && settled.revision === revision && settled.attempt === attempt
        ? settled.read : pending;
    return { ...read, retry };
}
