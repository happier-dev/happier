import { z } from "zod/mini";
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from "@happier-dev/protocol/actions/externalActionLimits";
import { WorkflowRunTriageSubjectIndexV1Schema } from "@happier-dev/protocol/automations/automationSubjectV1";
import { WorkflowRunListRequestV1Schema, type WorkflowRunSummariesRequestV1 } from "@happier-dev/protocol/workflows/actionsV1";

import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { listMachineControlWorkflowRuns, listWorkflowRuns, summarizeWorkflowRuns, WorkflowRunServiceError } from "@/app/workflows/workflowRunService";

export const WorkflowRunPageByteLimitSchema = z.number().check(z.int(), z.positive(),
    z.maximum(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES));

export const WorkflowRunListStorageOperationSchema = z.strictObject({
    operation: z.literal("list"),
    publisherMachineId: z.optional(z.string().check(z.minLength(1))),
    request: WorkflowRunListRequestV1Schema,
    subjectIndex: z.optional(WorkflowRunTriageSubjectIndexV1Schema),
    includeSubjectActiveWaits: z.optional(z.literal(true)),
    activeOrPendingCustody: z.optional(z.literal(true)),
    pageByteLimit: WorkflowRunPageByteLimitSchema,
});

export async function listStoredWorkflowRuns(
    accountId: string,
    operation: z.infer<typeof WorkflowRunListStorageOperationSchema>,
    authentication?: SessionAccessAuthentication,
    retainedHistory?: true,
) {
    const { request, subjectIndex, includeSubjectActiveWaits, activeOrPendingCustody, pageByteLimit } = operation;
    if (request.subject !== undefined || subjectIndex && (request.projection !== undefined || request.includeTriggerDispositions)
        || includeSubjectActiveWaits && !subjectIndex
        || activeOrPendingCustody && (request.projection !== "membership" || !request.machineId || !(request.automationId || request.runId))) {
        throw new WorkflowRunServiceError("invalid_input");
    }
    const input = {
        accountId, ...request, subjectIndex, pageByteLimit,
        includeActiveWaits: includeSubjectActiveWaits ?? request.includeActiveWaits,
    };
    if (request.projection === "machine_control") return await listMachineControlWorkflowRuns(input);
    return await listWorkflowRuns({ ...input, projection: request.projection, authentication, retainedHistory,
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
