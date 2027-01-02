import { useReducer } from 'react';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { PageEditorSessionError, type PreparePageEditorDraft } from '@/sync/domains/browser/pageEdits/sessionBinding';
import { conditionWords } from '@/components/projects/deployments/versions/versionWords';
import type { PageEditorRecord, PageEditorRecordDraft, PageEditorRecordSnapshot } from '@/sync/domains/browser/pageEdits/record';
import type { PageEditorOperationResult, PageEditorPublishInput, PageEditorPublishResult, PageEditorPublishState, PageEditorWhere } from '@/sync/domains/browser/pageEdits/types';
import type { createPageEditorVersions } from '@/sync/domains/browser/pageEdits/versions';

export type PageEditorRecordBinding = Readonly<{ key: string; pageAddress: string; owner: PageEditorRecord }>;

type DraftSource = ReturnType<typeof createPageEditorVersions>;
type Snapshot = ReturnType<DraftSource['getSnapshot']>;
type Publication = Readonly<NonNullable<PageEditorRecordSnapshot['publication']> & {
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

type HeldRecord = Readonly<{ revision: number; name: string | null; draft: Pick<PageEditorRecordDraft, 'versions' | 'where'>; publication: Publication | null }>;
type Held = Readonly<{ where: PageEditorWhere; record: HeldRecord | null }>;
/** What the Home knows of a draft stands with the draft, so it is still there when the person comes back to it. */
const heldBySource = new WeakMap<DraftSource, Held>();
const nothingHeld: Held = { where: thisPage, record: null };

/** Whether the Home has this draft under its key, and whether it lacks something of it. */
export function readPageEditorDraftState(source: DraftSource): Readonly<{ saved: boolean; changed: boolean }> {
    const { where, record } = heldBySource.get(source) ?? nothingHeld;
    const { versions, canUndo } = source.getSnapshot();
    return record ? { saved: true, changed: !isSameVersions(versions, record.draft.versions) || !isSameWhere(where, record.draft.where) }
        : { saved: false, changed: where !== thisPage || canUndo || versions.some(version => version.entries.length > 0) };
}

// Undo restores individual versions from history, leaving a new array around them.
function isSameVersions(a: Snapshot['versions'], b: Snapshot['versions'] | null): boolean {
    return a === b || (b !== null && a.length === b.length && a.every((version, index) => version === b[index]));
}

function isSameWhere(a: PageEditorWhere, b: PageEditorWhere): boolean {
    return a === thisPage || b === thisPage ? a === b : a.pattern === b.pattern;
}

export function usePageEditorRecord(source: DraftSource | undefined, binding: PageEditorRecordBinding | undefined) {
    const [, redraw] = useReducer((count: number) => count + 1, 0);
    const { where, record: current } = (source && heldBySource.get(source)) ?? nothingHeld;
    const hold = (draft: DraftSource, next: Partial<Held>) => {
        heldBySource.set(draft, { ...(heldBySource.get(draft) ?? nothingHeld), ...next });
        redraw();
    };
    const isCurrent = useEventCallback((draft: DraftSource, owner: PageEditorRecord) =>
        draft === source && owner === binding?.owner);
    const publishState = binding && source && current?.publication ? {
        key: binding.key,
        revision: current.publication.revision,
        audience: current.publication.audience,
        share: current.publication.share ?? null,
        named: [...(current.publication.named ?? noNames), ...conditionWords(current.publication)],
        changedSince: !isSameVersions(source.getSnapshot().versions, current.publication.versions) || !isSameWhere(where, current.publication.where),
    } : 'never' as const;

    const setWhere = useEventCallback((next: PageEditorWhere) => {
        if (source) hold(source, { where: next });
    });
    const saveDraft = async (binding: PageEditorRecordBinding, source: DraftSource) => {
        const { where, record: current } = heldBySource.get(source) ?? nothingHeld;
        const name = current?.name ?? null;
        const { versions } = source.getSnapshot();
        const result = await binding.owner.save(current?.revision ?? null, { name, where, pageAddress: binding.pageAddress, versions });
        if (result.kind === 'ok' && isCurrent(source, binding.owner)) {
            hold(source, { record: { revision: result.value.revision, name, draft: { versions, where }, publication: current?.publication ?? null } });
        }
        return result;
    };
    const save = useEventCallback(async (): Promise<PageEditorOperationResult> =>
        binding && source ? saveDraft(binding, source) : unavailable);
    const prepareAgentDraft = (environmentId: string, projectSourceId: string): PreparePageEditorDraft => async signal => {
        if (!source || !binding) throw new PageEditorSessionError('deployment_content_unavailable');
        if (signal.aborted || !isCurrent(source, binding.owner)) throw new PageEditorSessionError('action_account_scope_changed');
        const { activeVersionId } = source.getSnapshot();
        if (readPageEditorDraftState(source).changed) {
            const result = await saveDraft(binding, source);
            if ('failure' in result) throw new PageEditorSessionError(result.failure.errorCode, result.failure);
            if (result.kind === 'approvalNeeded') throw new PageEditorSessionError('approval_required');
            if (result.kind !== 'ok') throw new PageEditorSessionError('deployment_content_unavailable');
            if (readPageEditorDraftState(source).changed) throw new PageEditorSessionError('deployment_conflict');
        }
        if (signal.aborted || !isCurrent(source, binding.owner)) throw new PageEditorSessionError('action_account_scope_changed');
        return { environmentId, projectSourceId, key: binding.key,
            versionId: activeVersionId === 'today' ? null : activeVersionId,
            revision: heldBySource.get(source)?.record?.revision ?? null };
    };
    const reopen = useEventCallback(async (): Promise<PageEditorOperationResult> => {
        if (!binding || !source) return unavailable;
        const result = await binding.owner.reopen();
        if (result.kind !== 'ok' || !isCurrent(source, binding.owner)) return result;
        if (!result.value) {
            hold(source, { record: null });
            return result;
        }
        const { revision, draft, publication } = result.value;
        source.replaceVersions(draft.versions);
        hold(source, { where: draft.where, record: { revision, name: draft.name, draft,
            publication: publication && { ...publication, where: draft.where, versions: publication.revision === revision ? draft.versions : null } } });
        return result;
    });
    const publish = useEventCallback(async (input: PageEditorPublishInput): Promise<PageEditorPublishResult> => {
        if (!binding || !source) return unavailable;
        const { activeVersionId, versions } = source.getSnapshot();
        if (activeVersionId === 'today') return unavailable;
        const draft: PageEditorRecordDraft = { name: input.name, where, pageAddress: binding.pageAddress, versions };
        if (input.compareWithToday) {
            const result = await binding.owner.prepareComparison(current?.revision ?? null, draft, activeVersionId, input);
            if (result.kind !== 'ok') return result;
            return { kind: 'ok', comparison: { ...result.value, reopenStarted: () =>
                isCurrent(source, binding.owner) ? reopen() : Promise.resolve({ kind: 'ok' }) } };
        }
        const result = await binding.owner.publish(current?.revision ?? null, draft, activeVersionId, input);
        if (result.kind !== 'ok') return result;
        const { revision, publication } = result.value;
        if (isCurrent(source, binding.owner)) {
            hold(source, { record: { revision, name: input.name, draft, publication: publication ? { ...publication, versions, where } : null } });
        }
        return { kind: 'ok' };
    });
    const turnOff = useEventCallback(async (): Promise<PageEditorOperationResult> => {
        if (!binding || !source || !current) return unavailable;
        const result = await binding.owner.turnOff(current.revision);
        if (result.kind === 'ok' && isCurrent(source, binding.owner)) {
            hold(source, { record: { ...current, revision: result.value.revision, publication: null } });
        }
        return result;
    });

    return { where, setWhere, publishState, save, reopen, publish, turnOff, prepareAgentDraft };
}
