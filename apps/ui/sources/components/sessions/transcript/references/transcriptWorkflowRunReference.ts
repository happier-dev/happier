import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    parseWorkflowRunStartActionResultReferenceV1,
    type WorkflowRunActionResultReferenceV1,
} from '@happier-dev/protocol/workflows/actionsV1';

import type { ToolCall } from '@happier-dev/session-core/messages';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import type { WorkflowRunListRow } from '@/sync/store/domains/workflowRuns';

import {
    readHappierActionCallId,
    readHappierActionToolResultCandidates,
} from './happierActionToolResult';

/**
 * The one projection from a transcript tool call to a managed Workflow Run.
 *
 * The agent-origin journey is Agent Action -> exact Session card -> Run detail,
 * and this module owns its only discriminating step: deciding whether a row's
 * recorded tool result *is* the canonical `workflow.run.start` acknowledgement
 * of one exact admitted Run.
 *
 * The shared Action reader recognizes the dedicated tool binding and the
 * Action operand of the general tool. The Protocol's start-result parser
 * accepts the bare start result and the executor envelope and yields the
 * exact `runId` plus the declared origin. Prose, partial JSON, a lookalike tool
 * from a foreign MCP server, a failure envelope, a deferred approval and the
 * read/control Actions whose results also carry a `run` all produce no
 * reference: only a start acknowledges an admission this row can claim.
 */

export type TranscriptWorkflowRunReference = WorkflowRunActionResultReferenceV1;

export const TRANSCRIPT_WORKFLOW_RUN_TITLE_BLOCK_ID = 'tool-workflow-run-title';

export function formatTranscriptWorkflowRunTitle(row: Pick<WorkflowRunListRow, 'metadata' | 'summary'> | null | undefined): string {
    return formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(row?.metadata), row?.summary?.state);
}

export function resolveTranscriptWorkflowRunReference(call: Readonly<{
    toolName: string;
    state: ToolCall['state'];
    input: unknown;
    result: unknown;
}>): TranscriptWorkflowRunReference | null {
    // A running, errored or permission-blocked call has admitted nothing. Only a
    // completed call can carry an acknowledgement worth mounting.
    if (call.state !== 'completed') return null;
    if (readHappierActionCallId(call.toolName, call.input) !== WORKFLOW_RUN_START_ACTION_ID_V1) return null;

    for (const candidate of readHappierActionToolResultCandidates(call.result, call.input)) {
        const reference = parseWorkflowRunStartActionResultReferenceV1(candidate);
        if (reference) return Object.freeze(reference);
    }
    return null;
}
