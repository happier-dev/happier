import type { WorkflowDocumentV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { readWorkflowPublicationDisclosureV1 } from '@happier-dev/protocol/workflows/workflowEnvironmentNamesV1';
import { Modal } from '@/modal';
import { t } from '@/text';
import {
    saveWorkflowDocument,
    workflowDocumentFileName,
} from '@/sync/domains/workflows/workflowDocumentFile';

/**
 * One UI owner for the exported file. Choosing Export is the whole question,
 * except when the file would carry environment values the person entered.
 * Definition validation and serialization stay with the canonical Workflow
 * codec before this function is called.
 */
export async function confirmWorkflowDocumentExport(params: Readonly<{
    name: string;
    json: string;
    /** Re-check Account/route lifetime after the asynchronous confirmation. */
    isCurrent?: () => boolean;
}>): Promise<boolean> {
    // Written by the canonical codec just before this call.
    const { definition }: WorkflowDocumentV1 = JSON.parse(params.json);
    const holdsEnvironmentValues = readWorkflowPublicationDisclosureV1(definition).environmentNames.length > 0;
    const confirmed = !holdsEnvironmentValues || await Modal.confirm(
        t('workflows.exportJson'),
        t('workflows.interchange.exportPrivacyNote'),
        { confirmText: t('workflows.exportJson') },
    );
    if (!confirmed || params.isCurrent?.() === false) return false;
    await saveWorkflowDocument({
        fileName: workflowDocumentFileName(params.name),
        json: params.json,
    });
    return true;
}
