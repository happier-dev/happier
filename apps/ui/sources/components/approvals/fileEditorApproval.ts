import { readFileEditorApprovalReview } from '@happier-dev/protocol/actions/scopeActionFamily';
import { isFileEditorMutationActionId } from '@happier-dev/protocol/actions/scopeActionIdsV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import type { ApprovalRequest, StoredApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { t } from '@/text';

export type FileEditorApprovalPresentation = Readonly<{
    title: string;
    /** Whose text wins and what happens to the other one; once settled, what became of both, when the record says it. */
    summary: string | null;
    confirmLabel: string;
    /** The person's edits are gone afterwards, with no way back. */
    destructive: boolean;
    path: string | null;
    /** The change reads in the direction it happens: what is there now, then what takes its place. */
    change: Readonly<{ title: string; direction: string; replaces: 'disk' | 'draft' }>;
}>;

const WAITING_STATUSES: ReadonlySet<ApprovalRequest['status']> = new Set(['open', 'approved', 'executing']);

/** What the editor reported back. A decline or a failure is said by the request's status and reason, not here. */
function describeFileEditorOutcome(resolution: unknown, execution: ApprovalRequest['execution']): string | null {
    if (execution?.ok !== true) return null;
    const status = readRecord(execution.result).status;
    if (status === 'conflict') return `${t('files.editing.conflictOnDisk')} ${t('files.editing.editsKept')}`;
    if (status !== 'saved' && status !== 'resolved') return null;
    switch (resolution) {
        case 'useTheirs': return t('files.editing.editsSetAside');
        case 'discardDraft': return t('files.editing.approval.discardedSummary');
        default: return t('files.editing.approval.savedSummary');
    }
}

/** What an Agent asks to do with a file the person is editing, in the words of the editor's own choices. */
export function presentFileEditorApproval(input: Readonly<{
    actionId: string; actionArgs?: unknown; preview?: unknown;
    status?: ApprovalRequest['status']; execution?: ApprovalRequest['execution'];
    settledReceiptV1?: StoredApprovalRequestV2['settledReceiptV1'];
}>): FileEditorApprovalPresentation | null {
    if (!isFileEditorMutationActionId(input.actionId)) return null;
    // A settled request keeps only which file and which choice; the reviewed edits are gone.
    const review = readFileEditorApprovalReview(input.preview) ?? input.settledReceiptV1?.fileEdit;
    const resolution = input.actionId === 'file.editor.save' ? undefined
        : review?.resolution ?? readRecord(input.actionArgs).resolution;
    const path = review?.path ?? null;
    const file = path?.split(/[\\/]/u).filter(Boolean).at(-1) ?? null;
    const onDisk = { title: t('files.editing.approval.changesOnDisk'), direction: t('files.editing.approval.diskToEdits'), replaces: 'disk' } as const;
    const inEditor = { title: t('files.editing.approval.changesInEditor'), direction: t('files.editing.approval.editsToDisk'), replaces: 'draft' } as const;
    const outcome = input.status && !WAITING_STATUSES.has(input.status)
        ? { summary: describeFileEditorOutcome(resolution, input.execution) } : {};
    if (input.actionId === 'file.editor.save') return {
        title: t('files.editing.approval.saveTitle', { file }), summary: t('files.editing.approval.saveSummary'),
        confirmLabel: t('common.save'), destructive: false, path, change: onDisk, ...outcome,
    };
    switch (resolution) {
        case 'useMine': return {
            title: t('files.editing.approval.useMineTitle', { file }), summary: t('files.editing.approval.useMineSummary'),
            confirmLabel: t('files.editing.useMine'), destructive: false, path, change: onDisk, ...outcome,
        };
        case 'useTheirs': return {
            title: t('files.editing.approval.useTheirsTitle', { file }), summary: t('files.editing.approval.useTheirsSummary'),
            confirmLabel: t('files.editing.useTheirs'), destructive: false, path, change: inEditor, ...outcome,
        };
        case 'discardDraft': return {
            title: t('files.editing.approval.discardTitle', { file }), summary: t('files.editing.approval.discardSummary'),
            confirmLabel: t('files.editing.discardEdits'), destructive: true, path, change: inEditor, ...outcome,
        };
        default: return null;
    }
}
