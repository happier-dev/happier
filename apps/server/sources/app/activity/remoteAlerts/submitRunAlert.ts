import { WORKFLOW_RUN_FAILED_NOTIFICATION_TEXT_V1, WORKFLOW_RUN_INTERRUPTED_NOTIFICATION_TEXT_V1, WorkflowRunUpdateNotificationV1Schema } from '@happier-dev/protocol/activity/webhookPayload';

import { submitHomeAlert } from './submitHomeAlert';

const TEXTS = { failed: WORKFLOW_RUN_FAILED_NOTIFICATION_TEXT_V1, interrupted: WORKFLOW_RUN_INTERRUPTED_NOTIFICATION_TEXT_V1 };

/**
 * Tells a person what no computer can tell them: that this Home ended their Run before any computer began it, or that
 * it broke off on a Restricted one, which may not read their devices. It uses the words the computer that ran it
 * would use, and does so for a Run they follow too: that report comes from one of their computers, and none may be on.
 */
export async function submitRunAlert({ accountId, runId, updateKind }: Readonly<{ accountId: string; runId: string; updateKind: keyof typeof TEXTS }>): Promise<void> {
    const update = WorkflowRunUpdateNotificationV1Schema.parse({ topic: 'workflow_run_update', runId, updateKind });
    await submitHomeAlert({ accountId, event: 'task_failed', ...TEXTS[updateKind], logModule: 'run-alerts',
        readData: ({ clientServerUrl }) => ({ ...update, accountId, ...(clientServerUrl ? { serverUrl: clientServerUrl } : {}) }) });
}
