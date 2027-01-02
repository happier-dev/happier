import type { TriageLinkEntryToSessionActionResultV1 } from '../actions/sessionLinksProtocol.js';
import type { TriageTaskClaimReceiptV1 } from '../actions/taskTakeProtocol.js';
import { TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/triage-protocol/v1';
import { INTERNAL_TASK_ACCOUNT_DATA_INSTANCE_V1 } from '../internalTasks/configuration.js';
import { INTERNAL_TASK_SOURCE_LABEL_V1 } from '../internalTasks/identity.js';
import { internalTaskRef } from '../internalTasks/source.js';
import { buildTriageEntryAttachmentDraftV1, buildTriageEntryAttachmentPresentation } from './mutationPlan.js';

/** `title` is what the start took: the Task carries the same one. */
export function buildClaimedTriageTaskAttachment(
    claimedTask: TriageTaskClaimReceiptV1['task'],
    title?: string,
    taskSourceLabel = INTERNAL_TASK_SOURCE_LABEL_V1,
): NonNullable<TriageLinkEntryToSessionActionResultV1['firstMessageAttachment']> | null {
    if (claimedTask === undefined) return null;
    const entryRef = internalTaskRef(claimedTask.taskId, claimedTask.ownerAccountId, '');
    const draft = buildTriageEntryAttachmentDraftV1({
        entryRef,
        sourceInstance: { source: entryRef.source, sourceInstanceId: INTERNAL_TASK_ACCOUNT_DATA_INSTANCE_V1.sourceInstanceId },
        presentation: buildTriageEntryAttachmentPresentation({
            entryRef, title: title ?? claimedTask.taskId, scopeLabel: taskSourceLabel,
        }),
    });
    return draft && { ...draft, attachmentLocalId: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1.localId };
}
