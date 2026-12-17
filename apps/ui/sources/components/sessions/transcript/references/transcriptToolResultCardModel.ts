import type { ToolCall } from '@happier-dev/session-core/messages';
import { isTranscriptSessionBoardItemReplyCallV1 } from '@happier-dev/protocol/sessions/board';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { SKILL_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/prompts/library/skills/skillActionIdsV1';
import { BOT_TEMPLATE_DRAFT_ACTION_ID_V1 } from '@happier-dev/protocol/bots/templates/botTemplateActionIdsV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ArtifactRevisionV1Schema } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { ARTIFACT_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { isMemoryWriteActionV1, MemoryMutationResultV1Schema } from '@happier-dev/protocol/prompts/library/memoryActionsV1';
import { isRecord, readHappierActionCallId, readHappierActionCallInput, readHappierActionToolResultCandidates } from './happierActionToolResult';
import { readTranscriptBrowserActionIdentity } from './transcriptBrowserActionReference';
import { resolveTranscriptComputerActionReference } from './transcriptComputerActionReference';
import { isTranscriptWorkflowDefinitionWrite } from './transcriptWorkflowDefinitionReference';
import { isTranscriptDeploySuggestionCheckCall } from './transcriptDeploySuggestionReference';

/** Result placement belongs to the transcript, shared by grouping and both tool chromes.
 * Card-producing calls keep their place while an approval supplies the eventual result. */
export function readTranscriptToolResultCardKind(tool: ToolCall) {
    if (tool.mcpApp && tool.state === 'completed') return 'mcp-app';
    const actionId = readHappierActionCallId(tool.name, tool.input);
    switch (actionId) {
        case SKILL_CREATE_ACTION_ID_V1: return 'saved-skill';
        case BOT_TEMPLATE_DRAFT_ACTION_ID_V1: return 'template-draft';
        case ARTIFACT_UPDATE_ACTION_ID_V1: return 'artifact-update';
        case WORKFLOW_RUN_START_ACTION_ID_V1: return 'workflow-run';
        case WORKFLOW_TRIGGER_ADD_ACTION_ID: return 'automation-draft';
    }
    if (actionId && isMemoryWriteActionV1(actionId)) return 'memory-mutation';
    if (isTranscriptWorkflowDefinitionWrite(tool)) return 'workflow-definition';
    if (isTranscriptDeploySuggestionCheckCall(tool)) return 'deploy-suggestion';
    if (readTranscriptBrowserActionIdentity({ toolName: tool.name, input: tool.input })) return 'browser';
    if (resolveTranscriptComputerActionReference({ toolName: tool.name, state: tool.state, input: tool.input, result: tool.result })) return 'computer';
    if (isTranscriptSessionBoardItemReplyCallV1({ toolName: tool.name, state: tool.state, input: tool.input, result: tool.result })) return 'board';
    return null;
}

/** A document the agent saved directly, with the version it replaced when the call named one. */
export function readTranscriptArtifactUpdateReference(tool: ToolCall) {
    if (tool.state !== 'completed') return null;
    for (const candidate of readHappierActionToolResultCandidates(tool.result, tool.input)) {
        const output = isRecord(candidate) && candidate.ok === true && 'result' in candidate ? candidate.result : candidate;
        const saved = ArtifactActionOutputSchemasV1['artifact.update'].safeParse(output);
        if (!saved.success) continue;
        const input = readHappierActionCallInput(tool.name, tool.input);
        const header = isRecord(input) && isRecord(input.header) ? input.header : null;
        const replaced = ArtifactRevisionV1Schema.safeParse(isRecord(input) ? input.expectedRevision : null);
        return {
            ...saved.data,
            title: typeof header?.title === 'string' && header.title.trim() ? header.title.trim() : null,
            replacedBodyVersion: replaced.success ? replaced.data.bodyVersion : null,
        };
    }
    return null;
}

export function readTranscriptMemoryMutationReference(tool: ToolCall) {
    if (tool.state !== 'completed') return null;
    for (const candidate of readHappierActionToolResultCandidates(tool.result, tool.input)) {
        const output = isRecord(candidate) && candidate.ok === true && 'result' in candidate ? candidate.result : candidate;
        const parsed = MemoryMutationResultV1Schema.safeParse(output);
        if (parsed.success && parsed.data.receipt && parsed.data.revision) {
            return { ...parsed.data, receipt: parsed.data.receipt, revision: parsed.data.revision };
        }
    }
    return null;
}
