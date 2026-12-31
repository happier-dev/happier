import { readFileEditorApprovalReview } from '@happier-dev/protocol/actions/scopeActionFamily';
import { isFileEditorMutationActionId } from '@happier-dev/protocol/actions/scopeActionIdsV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import { t } from '@/text';

export type FileEditorApprovalPresentation = Readonly<{
    title: string;
    /** Whose text wins and what happens to the other one. */
    summary: string;
    confirmLabel: string;
    /** The person's edits are gone afterwards, with no way back. */
    destructive: boolean;
    path: string | null;
    /** The change reads in the direction it happens: what is there now, then what takes its place. */
    change: Readonly<{ title: string; direction: string; replaces: 'disk' | 'draft' }>;
}>;

/** What an Agent asks to do with a file the person is editing, in the words of the editor's own choices. */
export function presentFileEditorApproval(input: Readonly<{
    actionId: string; actionArgs?: unknown; preview?: unknown;
}>): FileEditorApprovalPresentation | null {
    if (!isFileEditorMutationActionId(input.actionId)) return null;
    const review = readFileEditorApprovalReview(input.preview);
    const resolution = input.actionId === 'file.editor.save' ? undefined
        : review?.resolution ?? readRecord(input.actionArgs).resolution;
    const path = review?.path ?? null;
    const file = path?.split(/[\\/]/u).filter(Boolean).at(-1) ?? null;
    const onDisk = { title: t('files.editing.approval.changesOnDisk'), direction: t('files.editing.approval.diskToEdits'), replaces: 'disk' } as const;
    const inEditor = { title: t('files.editing.approval.changesInEditor'), direction: t('files.editing.approval.editsToDisk'), replaces: 'draft' } as const;
    if (input.actionId === 'file.editor.save') return {
        title: t('files.editing.approval.saveTitle', { file }), summary: t('files.editing.approval.saveSummary'),
        confirmLabel: t('common.save'), destructive: false, path, change: onDisk,
    };
    switch (resolution) {
        case 'useMine': return {
            title: t('files.editing.approval.useMineTitle', { file }), summary: t('files.editing.approval.useMineSummary'),
            confirmLabel: t('files.editing.useMine'), destructive: false, path, change: onDisk,
        };
        case 'useTheirs': return {
            title: t('files.editing.approval.useTheirsTitle', { file }), summary: t('files.editing.approval.useTheirsSummary'),
            confirmLabel: t('files.editing.useTheirs'), destructive: false, path, change: inEditor,
        };
        case 'discardDraft': return {
            title: t('files.editing.approval.discardTitle', { file }), summary: t('files.editing.approval.discardSummary'),
            confirmLabel: t('files.editing.discardEdits'), destructive: true, path, change: inEditor,
        };
        default: return null;
    }
}
