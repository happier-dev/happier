import type { ToolCall } from '@happier-dev/session-core/messages';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { isTranscriptSessionBoardItemReplyCallV1 } from '@happier-dev/protocol/sessions/board';
import { CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { SKILL_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/prompts/library/skills/skillActionIdsV1';
import { BOT_TEMPLATE_DRAFT_ACTION_ID_V1 } from '@happier-dev/protocol/bots/templates/botTemplateActionIdsV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ArtifactRevisionV1Schema } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { ARTIFACT_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { isMemoryWriteActionV1, MemoryMutationResultV1Schema } from '@happier-dev/protocol/prompts/library/memoryActionsV1';
import { isRecord, readHappierActionCallId, readHappierActionCallInput, readHappierActionExecuteActionId, readHappierActionToolPayload, readHappierActionToolResultCandidates } from './happierActionToolResult';
import { readTranscriptBrowserActionIdentity } from './transcriptBrowserActionReference';
import { resolveTranscriptComputerActionReference } from './transcriptComputerActionReference';
import { isTranscriptWorkflowDefinitionWrite } from './transcriptWorkflowDefinitionReference';
import { isChannelAnswerCall } from '@/components/sessions/channelAnswers/channelAnswerModel';
import { isTranscriptDeploySuggestionCheckCall } from './transcriptDeploySuggestionReference';
import { OFFICE_ACTION_REFS, OfficeEditResultSchema } from '@happier-dev/plugins-document-previews/office-action-contract';
import { isDesignBuildSaveCall, readDesignBuildActionResultReference } from './designBuildActionResultModel';

const officeEditActionId = formatQualifiedPluginActionId(OFFICE_ACTION_REFS.edit);

export { readDesignBuildActionResultReference };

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
    if (isChannelAnswerCall(tool)) return 'channel-answer';
    if (isDesignProposalCall(tool, actionId)) return 'design-proposal';
    if (readHappierActionExecuteActionId(tool.name, tool.input, isDesignPanelStartActionId)) return 'design-panel';
    if (isDesignBuildSaveCall(tool)) return 'design-build';
    if (isTranscriptWorkflowDefinitionWrite(tool)) return 'workflow-definition';
    if (isTranscriptDeploySuggestionCheckCall(tool)) return 'deploy-suggestion';
    if (readTranscriptOfficeEditReference(tool)) return 'office-edit';
    if (readTranscriptBrowserActionIdentity({ toolName: tool.name, input: tool.input })) return 'browser';
    if (resolveTranscriptComputerActionReference({ toolName: tool.name, state: tool.state, input: tool.input, result: tool.result })) return 'computer';
    if (isTranscriptSessionBoardItemReplyCallV1({ toolName: tool.name, state: tool.state, input: tool.input, result: tool.result })) return 'board';
    return null;
}

/** A working-file edit points back to its checkout and its first changed place. */
export function readTranscriptOfficeEditReference(tool: ToolCall) {
    if (tool.state !== 'completed' || !readHappierActionExecuteActionId(tool.name, tool.input,
        (id): id is typeof officeEditActionId => id === officeEditActionId)) return null;
    for (const candidate of readHappierActionToolResultCandidates(tool.result, tool.input)) {
        const output = isRecord(candidate) && candidate.ok === true && 'result' in candidate ? candidate.result : candidate;
        const result = OfficeEditResultSchema.safeParse(output);
        if (!result.success || result.data.kind !== 'edited') continue;
        const { source, changes, after } = result.data.change;
        const place = changes[0]?.place;
        if (source.kind !== 'workspaceFile' || !place) return null;
        return {
            name: source.path.split(/[\\/]/).at(-1) || source.path,
            format: place.format,
            sha256: after.sha256,
            resource: {
                kind: 'workspace_file' as const,
                workspaceId: source.workspaceId,
                machineId: source.machineId,
                path: source.path,
                filePosition: { pluginId: OFFICE_ACTION_REFS.edit.pluginId, position: place },
            },
        };
    }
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

/** An agent proposes a Design change through the Action itself, or through the command the open design publishes for it. */
function isDesignProposalCall(tool: ToolCall, actionId: string | null): boolean {
    if (actionId === CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID) {
        return readTranscriptDesignProposalOutputs(tool).some(output => isRecord(output) && 'designName' in output && 'changeCount' in output);
    }
    return readHappierActionExecuteActionId(tool.name, tool.input, isDesignProposalCreateActionId) !== null;
}

function isDesignProposalCreateActionId(id: string): id is string {
    const action = parseQualifiedPluginActionId(id);
    return action?.pluginId === DESIGN_PLUGIN_ID && action.localId === DESIGN_ACTION_IDS.proposalsCreate;
}

function isDesignPanelStartActionId(id: string): id is string {
    const action = parseQualifiedPluginActionId(id);
    return action?.pluginId === DESIGN_PLUGIN_ID && action.localId === DESIGN_ACTION_IDS.panelStart;
}

/** The panel a start call drew: its Run is also its card on the Board. A refusal or a waiting approval has none. */
export function readTranscriptDesignPanelReference(tool: ToolCall) {
    for (const output of readTranscriptDesignProposalOutputs(tool)) {
        if (!isRecord(output) || !isRecord(output.run) || typeof output.run.id !== 'string') continue;
        const payload = readHappierActionToolPayload(tool.input);
        const input = isRecord(payload) ? readHappierActionToolPayload(payload.input) : null;
        return { itemId: output.run.id, brief: isRecord(input) && typeof input.brief === 'string' ? input.brief.trim() : '' };
    }
    return null;
}

/** What the call returned, out of the Action and page-command envelopes; the card parses it with Design's own schema. */
export function readTranscriptDesignProposalOutputs(tool: ToolCall): readonly unknown[] {
    if (tool.state !== 'completed') return [];
    return readHappierActionToolResultCandidates(tool.result, tool.input).flatMap(candidate => {
        const output = isRecord(candidate) && candidate.ok === true && 'result' in candidate ? candidate.result : candidate;
        return isRecord(output) && 'value' in output ? [output, output.value] : [output];
    });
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
