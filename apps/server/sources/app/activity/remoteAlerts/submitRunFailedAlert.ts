import { WORKFLOW_RUN_FAILED_NOTIFICATION_TEXT_V1, WorkflowRunUpdateNotificationV1Schema } from '@happier-dev/protocol/activity/webhookPayload';

import { submitHomeAlert } from './submitHomeAlert';

/**
 * Tells a person that this Home ended their Run before any computer began it, in the words the computer that ran it
 * would use. It does so for a Run they follow too: that report comes
 * from one of their computers, and none may be on.
 */
export async function submitRunFailedAlert({ accountId, runId }: Readonly<{ accountId: string; runId: string }>): Promise<void> {
    const update = WorkflowRunUpdateNotificationV1Schema.parse({ topic: 'workflow_run_update', runId, updateKind: 'failed' });
    await submitHomeAlert({ accountId, event: 'task_failed', ...WORKFLOW_RUN_FAILED_NOTIFICATION_TEXT_V1, logModule: 'run-failed-alerts',
        readData: ({ clientServerUrl }) => ({ ...update, accountId, ...(clientServerUrl ? { serverUrl: clientServerUrl } : {}) }) });
}
