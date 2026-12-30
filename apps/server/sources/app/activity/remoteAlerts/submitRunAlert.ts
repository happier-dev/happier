import { WORKFLOW_RUN_UPDATE_NOTIFICATIONS_V1, WorkflowRunUpdateNotificationV1Schema, type WorkflowRunUpdateKindV1, type WorkflowRunUpdateNotificationV1 } from '@happier-dev/protocol/activity/webhookPayload';
import { resolveFollowDeliveryV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { resolveWorkflowRunFollowEventV1 } from '@happier-dev/protocol/workflows/composeWorkflowRunWorkerUpdateV1';

import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readOwnWorkflowRunFollowPolicy } from '@/app/session/follow/accountFollowService';

import { submitHomeAlert } from './submitHomeAlert';

/** For these a choice made for a followed Run replaces the general one, as it does on a computer. */
const FOLLOWED_STATES: Partial<Record<WorkflowRunUpdateKindV1, 'succeeded' | 'failed' | 'interrupted'>> = {
    completed: 'succeeded', failed: 'failed', interrupted: 'interrupted',
};

async function isQuietForFollower(accountId: string, runId: string, updateKind: WorkflowRunUpdateKindV1): Promise<boolean> {
    const state = FOLLOWED_STATES[updateKind];
    const event = state ? resolveWorkflowRunFollowEventV1({ state, attentionRequired: false }) : null;
    if (!event) return false;
    const policy = await readOwnWorkflowRunFollowPolicy({ accountId, runId });
    return policy !== null && !resolveFollowDeliveryV1({ policies: [policy], event }).person.push;
}

/**
 * Tells a person what no computer can tell them: that this Home ended their Run before any computer began it, or what
 * became of it on a Restricted one, which may not read their devices. It uses the words the computer that ran it
 * would use, and does so for a Run they follow too: that report comes from one of their computers, and none may be on.
 */
export async function submitRunAlert({ accountId, runId, updateKind, review }: Readonly<{
    accountId: string; runId: string; updateKind: WorkflowRunUpdateKindV1; review?: WorkflowRunUpdateNotificationV1['review'];
}>): Promise<void> {
    const update = WorkflowRunUpdateNotificationV1Schema.parse({ topic: 'workflow_run_update', runId, updateKind, ...(review ? { review } : {}) });
    const { title, body, policyEvent } = WORKFLOW_RUN_UPDATE_NOTIFICATIONS_V1[updateKind];
    await submitHomeAlert({ accountId, event: policyEvent, title, body, logModule: 'run-alerts',
        keepsQuiet: async () => await isQuietForFollower(accountId, runId, updateKind),
        readData: async ({ clientServerUrl }) => ({
            ...update, accountId, ...(clientServerUrl ? { serverUrl: clientServerUrl } : {}),
            ...(review ? { homeServerIdentityId: await getOrCreateServerIdentityId(process.env) } : {}),
        }) });
}
