import { WorkflowRunListStorageOperationSchema } from './workflowRunStorageHttpOperation';
import { z } from "zod/mini";
import { type WorkflowRunSummariesRequestV1 } from "@happier-dev/protocol/workflows/actionsV1";

import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { listMachineControlWorkflowRuns, listWorkflowRuns, summarizeWorkflowRuns, WorkflowRunServiceError } from "@/app/workflows/workflowRunService";

export { WorkflowRunListStorageOperationSchema };

export async function listStoredWorkflowRuns(
    accountId: string,
    operation: z.infer<typeof WorkflowRunListStorageOperationSchema>,
    authentication?: SessionAccessAuthentication,
    retainedHistory?: true,
) {
    const { request, subjectIndex, includeSubjectActiveWaits, activeOrPendingCustody, pageByteLimit } = operation;
    if (request.subject !== undefined || subjectIndex && (request.projection !== undefined || request.includeTriggerDispositions || request.includeAnsweredReviews)
        || includeSubjectActiveWaits && !subjectIndex
        || activeOrPendingCustody && (request.projection !== "membership" || !request.machineId || !(request.automationId || request.runId))) {
        throw new WorkflowRunServiceError("invalid_input");
    }
    const { projection, ...selection } = request;
    const input = {
        accountId, ...selection, subjectIndex, pageByteLimit,
        ...(includeSubjectActiveWaits ? { includeActiveWaits: true as const } : {}),
    };
    if (projection === "machine_control") return await listMachineControlWorkflowRuns(input);
    return await listWorkflowRuns({ ...input, authentication, retainedHistory,
        ...(projection === undefined ? {} : { projection }),
        ...(activeOrPendingCustody ? { activeOrPendingCustody } : {}) });
}

export async function readStoredWorkflowRunSummaries(
    accountId: string,
    request: WorkflowRunSummariesRequestV1,
    pageByteLimit: number,
    authentication?: SessionAccessAuthentication,
) {
    const page = { accountId, ...request, pageByteLimit, authentication };
    return "runIds" in page
        ? await listWorkflowRuns({ ...page, addressedSummaries: true })
        : await summarizeWorkflowRuns(page);
}
