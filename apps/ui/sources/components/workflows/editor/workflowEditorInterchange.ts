import * as React from 'react';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { useClipboardWriteResult } from '@/hooks/ui/useClipboardWrite';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import {
    exportWorkflowDocumentViaAction, importWorkflowDocumentViaAction, type WorkflowImportResult,
} from '@/sync/domains/workflows/workflowInterchange';
import { t } from '@/text';
import { getClipboardStringSafe, writeResolvedClipboardTextFromUi } from '@/utils/ui/clipboard';
import { formatWorkflowProblemMessage } from '../presentation/workflowProblemPresentation';
import { WorkflowImportReview } from './WorkflowImportReview';

export async function reviewImportedWorkflowDocument({ source, draft, draftId, accountLifetime, sourceIsCurrent, pasted, openReviewDraft }: Readonly<{
    source: string;
    draft: WorkflowEditorDraft;
    draftId: string;
    accountLifetime?: ServerAccountScopeLifetime | null;
    sourceIsCurrent: () => boolean;
    pasted?: boolean;
    openReviewDraft: (draft: WorkflowEditorDraft, description?: string) => void | Promise<void>;
}>) {
    const failedTitle = t(pasted ? 'workflows.interchange.importFailedPastedTitle' : 'workflows.interchange.importFailedTitle');
    let imported: WorkflowImportResult;
    try {
        imported = await importWorkflowDocumentViaAction({ source, currentDraft: draft, draftId, accountLifetime });
    } catch (error) {
        // The import Action's own refusal (a Machine or Home it could not reach) passes through as its typed cause,
        // never as "not a Happier workflow".
        if (sourceIsCurrent()) await Modal.alert(failedTitle, formatWorkflowProblemMessage(error));
        return;
    }
    if (!sourceIsCurrent()) return;
    if (!imported.ok) {
        if (imported.messageKey !== null || imported.issues.length === 0) {
            await Modal.alert(
                failedTitle,
                imported.yamlLocation === undefined
                    ? t(imported.messageKey ?? 'workflows.interchange.importFailedInvalidDocument')
                    : t('workflows.interchange.importFailedInvalidYamlAt', imported.yamlLocation),
            );
            return;
        }
        Modal.show({
            component: WorkflowImportReview,
            props: {
                issues: imported.issues,
                ...(imported.repairDraft === undefined ? {} : { repairDraft: imported.repairDraft }),
                onOpenRepair: (review: WorkflowEditorDraft) => { void openReviewDraft(review, imported.description); },
            },
            closeOnBackdrop: true,
            chrome: {
                kind: 'card',
                title: t('workflows.interchange.importIssuesTitle'),
                testID: 'workflow-import-review-modal',
                bodyScroll: 'auto',
                dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.92, size: 'md' },
            },
        });
        return;
    }
    await openReviewDraft(imported.draft, imported.description);
}

export async function readWorkflowDocumentClipboard(): Promise<string | null> {
    const text = await getClipboardStringSafe();
    return text === null || text.trim() === '' ? null : text;
}

export function useCopyWorkflowDocument() {
    const writeClipboard = useClipboardWriteResult();
    return React.useCallback(async (
        format: 'yaml' | 'json',
        params: Parameters<typeof exportWorkflowDocumentViaAction>[0],
        sourceIsCurrent: () => boolean,
    ) => {
        try {
            await writeResolvedClipboardTextFromUi(async () => {
                const exported = await exportWorkflowDocumentViaAction({ ...params, ...(format === 'yaml' ? { format } : {}) });
                return !sourceIsCurrent() ? undefined : format === 'yaml' ? exported.yaml ?? exported.json : exported.json;
            }, writeClipboard);
        } catch (error) {
            if (sourceIsCurrent()) await Modal.alert(t('common.error'), formatWorkflowProblemMessage(error));
        }
    }, [writeClipboard]);
}

export function workflowClipboardMenuActions(
    prefix: string, copy: (format: 'yaml' | 'json') => void, paste?: () => void,
) {
    return [
        { id: 'copyYaml', title: t('workflows.copyYaml'), testID: `${prefix}-menu-copy-yaml`, onSelect: () => copy('yaml') },
        { id: 'copyJson', title: t('workflows.copyJson'), testID: `${prefix}-menu-copy-json`, onSelect: () => copy('json') },
        ...(paste === undefined ? [] : [{ id: 'paste', title: t('workflows.pasteWorkflow'),
            testID: `${prefix}-menu-paste`, onSelect: paste }]),
    ];
}
