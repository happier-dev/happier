import { useState } from 'react';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { PageEditorRecord, PageEditorRecordDraft } from '@/sync/domains/browser/pageEdits/record';
import type { PageEditorOperationResult, PageEditorPublishInput, PageEditorPublishState, PageEditorWhere } from '@/sync/domains/browser/pageEdits/types';
import type { createPageEditorVersions } from '@/sync/domains/browser/pageEdits/versions';

export type PageEditorRecordBinding = Readonly<{ key: string; pageAddress: string; owner: PageEditorRecord }>;

type DraftSource = ReturnType<typeof createPageEditorVersions>;
type Snapshot = ReturnType<DraftSource['getSnapshot']>;
type Publication = Readonly<{
    revision: number;
    audience: Exclude<PageEditorPublishState, 'never'>['audience'];
    share?: number | null;
    named?: readonly string[];
    versions: Snapshot['versions'] | null;
    where: PageEditorWhere;
}>;

const unavailable = { kind: 'unavailable' } as const;
const thisPage = 'thisPage' as const;
const noNames: readonly string[] = [];

function isSameWhere(a: PageEditorWhere, b: PageEditorWhere): boolean {
    return a === thisPage || b === thisPage ? a === b : a.pattern === b.pattern;
}

export function usePageEditorRecord(source: DraftSource | undefined, binding: PageEditorRecordBinding | undefined) {
    const [whereState, setWhereState] = useState<{ source: DraftSource; where: PageEditorWhere } | null>(null);
    const where = whereState && whereState.source === source ? whereState.where : thisPage;
    const [record, setRecord] = useState<{
        source: DraftSource;
        owner: PageEditorRecord;
        revision: number;
        name: string | null;
        publication: Publication | null;
    } | null>(null);
    const current = record && record.source === source && record.owner === binding?.owner ? record : null;
    const isCurrent = useEventCallback((draft: DraftSource, owner: PageEditorRecord) =>
        draft === source && owner === binding?.owner);
    const publishState = binding && source && current?.publication ? {
        key: binding.key,
        revision: current.publication.revision,
        audience: current.publication.audience,
        share: current.publication.share ?? null,
        named: current.publication.named ?? noNames,
        changedSince: current.publication.versions !== source.getSnapshot().versions || !isSameWhere(where, current.publication.where),
    } : 'never' as const;

    const setWhere = useEventCallback((next: PageEditorWhere) => {
        if (source) setWhereState({ source, where: next });
    });
    const save = useEventCallback(async (): Promise<PageEditorOperationResult> => {
        if (!binding || !source) return unavailable;
        const name = current?.name ?? null;
        const result = await binding.owner.save(current?.revision ?? null, {
            name, where, pageAddress: binding.pageAddress, versions: source.getSnapshot().versions,
        });
        if (result.kind === 'ok' && isCurrent(source, binding.owner)) {
            setRecord({ source, owner: binding.owner, revision: result.value.revision, name, publication: current?.publication ?? null });
        }
        return result;
    });
    const reopen = useEventCallback(async (): Promise<PageEditorOperationResult> => {
        if (!binding || !source) return unavailable;
        const result = await binding.owner.reopen();
        if (result.kind !== 'ok' || !isCurrent(source, binding.owner)) return result;
        if (!result.value) {
            setRecord(null);
            return result;
        }
        const { revision, draft, publication } = result.value;
        source.replaceVersions(draft.versions);
        setWhereState({ source, where: draft.where });
        setRecord({
            source, owner: binding.owner, revision, name: draft.name,
            publication: publication && { ...publication, where: draft.where, versions: publication.revision === revision ? draft.versions : null },
        });
        return result;
    });
    const publish = useEventCallback(async (input: PageEditorPublishInput): Promise<PageEditorOperationResult> => {
        if (!binding || !source) return unavailable;
        const { activeVersionId, versions } = source.getSnapshot();
        if (activeVersionId === 'today') return unavailable;
        const draft: PageEditorRecordDraft = { name: input.name, where, pageAddress: binding.pageAddress, versions };
        const result = await binding.owner.publish(current?.revision ?? null, draft, activeVersionId, input);
        if (result.kind !== 'ok') return result;
        const { revision, publication } = result.value;
        if (isCurrent(source, binding.owner)) {
            setRecord({
                source, owner: binding.owner, revision, name: input.name,
                publication: publication ? { ...publication, versions, where } : null,
            });
        }
        return input.compareWithToday ? { kind: 'ok', key: binding.key, revision } : { kind: 'ok' };
    });
    const turnOff = useEventCallback(async (): Promise<PageEditorOperationResult> => {
        if (!binding || !current) return unavailable;
        const result = await binding.owner.turnOff(current.revision);
        if (result.kind === 'ok' && isCurrent(current.source, binding.owner)) {
            setRecord({ ...current, revision: result.value.revision, publication: null });
        }
        return result;
    });

    return { where, setWhere, publishState, save, reopen, publish, turnOff };
}
