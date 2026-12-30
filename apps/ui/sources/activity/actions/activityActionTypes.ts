import type { WorkflowRunUpdateNotificationV1 } from '@happier-dev/protocol/activity/webhookPayload';

import type { ActivityQuestionTarget } from './activityQuestionTarget';

export type ActivityPermissionAction = Readonly<{
    action: 'allow' | 'deny';
    sessionId: string;
    requestId: string;
    turnId?: string;
    requestCreatedAt?: number;
}>;

/**
 * The validated Run and, for an addressed review notice, its physical invocation.
 * Navigation derives the destination from these identities.
 */
export type ActivityWorkflowRunTarget = Readonly<{
    runId: string;
    updateKind?: WorkflowRunUpdateNotificationV1['updateKind'];
    review?: WorkflowRunUpdateNotificationV1['review'];
}>;

export type ParsedActivityInteraction = Readonly<{
    actionIdentifier: string;
    isDefaultTap: boolean;
    isOpenAction: boolean;
    route: string | null;
    serverUrl: string | null;
    permissionAction: ActivityPermissionAction | null;
    questionTarget?: ActivityQuestionTarget;
    questionAction?: Readonly<{ sessionId: string; requestId: string; turnId: string; requestCreatedAt?: number; answers: Readonly<Record<string, readonly string[]>> }> | null;
    workflowRun: ActivityWorkflowRunTarget | null;
    guardAction?: 'keepRunning' | 'stopNow';
}>;
