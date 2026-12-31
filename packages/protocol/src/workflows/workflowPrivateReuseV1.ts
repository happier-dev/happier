import { findActionSpec, isActionEffectHookableV1 } from '../actions/actionSpecs.js';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '../actions/notificationConfigurationActionIds.js';
import type { JsonValue } from '../json/strictJsonValue.js';
import { readComposerReferenceChipLabelV1 } from '../runtime/input/inlineReferenceTokenV1.js';
import { MENTION_KIND_V1 } from '../runtime/input/mentionRefV1.js';
import type { WorkflowRunAcceptedContextV1 } from './actionsV1.js';
import { collectWorkflowLeavesV1 } from './workflowDestinationsV1.js';
import { findWorkflowBlock, removeWorkflowBlock, updateWorkflowBlock } from './workflowDefinitionEditV1.js';
import { prepareWorkflowRunStartV1, type WorkflowRunStartPreparationV1 } from './workflowStartPreparationV1.js';
import { workflowBlockReferenceLabel } from './workflowStepLabel.js';
import { validateWorkflowDefinition } from './workflowValidationV1.js';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefaultsV1, type WorkflowDefinitionV1, type WorkflowLeafV1 } from './workflowV1.js';

function privateSelection(selection: WorkflowDefaultsV1): WorkflowDefaultsV1 {
    const { conversation, providerSessionResume: _resume, connectedServices: _connections,
        secretReferenceOverlay: _secrets, teamCredentialBindings: _teamCredentials, primaryTeamId: _team,
        organizationPlacement: _organization, approvalProfileId: _approval, profileId: _profile,
        settings: _settings, environmentVariables: _environment, initialToolCalls: _initialTools,
        workspace: _previousWorkspace, projectContext: _project, browserProfileId: _browserProfile,
        permissionMode, permissionModeUpdatedAt: _updated, capabilitySelection: _capabilities, ...rest } = selection;
    return {
        ...rest,
        ...(permissionMode === 'read-only' ? { permissionMode } : {}),
        ...(conversation?.kind === 'fresh' ? { conversation: { kind: 'fresh' } }
            : conversation?.kind === 'shared_run' || conversation?.kind === 'from_step' ? { conversation } : {}),
    };
}

function readRepeatedActionName(
    block: Extract<WorkflowLeafV1, { kind: 'action' }>,
    hasAcceptedSessionAuthority: boolean,
): string | undefined {
    const spec = findActionSpec(block.actionId);
    if (block.canvasDiscussionPublication || (block.actionId !== NOTIFICATION_NOTIFY_ME_ACTION_ID
        && (hasAcceptedSessionAuthority || isActionEffectHookableV1(spec?.sideEffectClass)))) {
        return block.name ?? spec?.title ?? block.actionId;
    }
}

export type WorkflowRepeatedEffectV1 = Readonly<{ sourceKey: string; blockId: string; name: string }>;

/** The shared repeat can rerun these actions regardless of whether a private start can be prepared. */
export function projectWorkflowRepeatedEffectsV1(params: Readonly<{
    definition: WorkflowDefinitionV1;
    acceptedContext: WorkflowRunAcceptedContextV1;
}>): readonly WorkflowRepeatedEffectV1[] {
    const { definition, acceptedContext } = params;
    const sessionActionsBySource = new Map<string, Set<string>>();
    for (const leaf of acceptedContext.materializedLeaves) {
        if (leaf.kind !== 'action' || !leaf.sessionAuthorityBindings?.length) continue;
        const actions = sessionActionsBySource.get(leaf.sourceKey) ?? new Set<string>();
        actions.add(leaf.blockId);
        sessionActionsBySource.set(leaf.sourceKey, actions);
    }
    const definitions = [['$root', definition] as const, ...Object.entries(acceptedContext.frozenChildren ?? {})];
    return definitions.flatMap(([sourceKey, frozen]) => {
        const sessionActions = sessionActionsBySource.get(sourceKey);
        return collectWorkflowLeavesV1(frozen).flatMap(block => {
            if (block.kind !== 'action') return [];
            const name = readRepeatedActionName(block, sessionActions?.has(block.id) === true);
            return name === undefined ? [] : [{ sourceKey, blockId: block.id, name }];
        });
    });
}

export type PrivateWorkflowRunStartReviewV1 =
    | Readonly<{
        kind: 'ready';
        omittedBlockIds: readonly string[];
        omittedBlocks: readonly Readonly<{ blockId: string; name: string }>[];
        prepared: WorkflowRunStartPreparationV1;
    }>
    | Readonly<{
        kind: 'unavailable';
        reason: 'child_workflow' | 'file_edition_unavailable' | 'unavailable_reference' | 'invalid_definition';
        blockId?: string;
        name?: string;
    }>;

/** Prepare ordinary admission from the requester's already opened authored Run. */
export function preparePrivateWorkflowRunStartV1(params: Readonly<{
    definition: WorkflowDefinitionV1;
    acceptedContext: WorkflowRunAcceptedContextV1;
    inputs?: Readonly<Record<string, JsonValue>>;
}>): PrivateWorkflowRunStartReviewV1 {
    const { pullRequests: _publication, ...authored } = params.definition;
    let definition = {
        ...authored,
        defaults: privateSelection(authored.defaults),
        inputs: authored.inputs.map(input => {
            if (!input.inputType) return input;
            const { default: _default, defaultFrom: _origin, ...field } = input;
            return field;
        }),
    };
    const omittedBlocks: Array<{ blockId: string; name: string }> = [];
    const acceptedSessionActions = new Set(params.acceptedContext.materializedLeaves
        .filter(leaf => leaf.sourceKey === '$root' && 'sessionAuthorityBindings' in leaf && leaf.sessionAuthorityBindings?.length)
        .map(leaf => leaf.blockId));

    for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(params.definition), 'execution')) {
        if (omittedBlocks.length && !findWorkflowBlock(definition, block.id)) continue;
        if (block.kind === 'workflow') {
            return { kind: 'unavailable', reason: 'child_workflow', blockId: block.id, name: workflowBlockReferenceLabel(block) };
        }
        if ('document' in block) {
            // A plain file path or Artifact chip has no admitted body edition.
            const file = block.document.references.find(ref => ref.kind === MENTION_KIND_V1.file || ref.kind === MENTION_KIND_V1.artifact);
            if (file) return { kind: 'unavailable', reason: 'file_edition_unavailable', blockId: block.id,
                name: readComposerReferenceChipLabelV1(file) ?? file.token };
            const attachment = block.document.attachments[0];
            const audienceReference = block.document.references.find(ref =>
                ref.kind === MENTION_KIND_V1.session || ref.kind === MENTION_KIND_V1.discussion);
            if (attachment || audienceReference) return { kind: 'unavailable', reason: 'unavailable_reference',
                blockId: block.id, name: attachment?.presentation.label
                    ?? (audienceReference ? readComposerReferenceChipLabelV1(audienceReference) : undefined)
                    ?? workflowBlockReferenceLabel(block) };
        }
        if (block.kind === 'action') {
            const name = readRepeatedActionName(block, acceptedSessionActions.has(block.id));
            if (name !== undefined) {
                const removal = removeWorkflowBlock(definition, block.id);
                if (removal.removed === null) return { kind: 'unavailable', reason: 'invalid_definition', blockId: block.id };
                definition = removal.draft;
                omittedBlocks.push({ blockId: block.id, name });
                continue;
            }
            if (block.actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID) {
                // Use the new requester's delivery settings and the executor's link to the new Run.
                const { channels: _channels, channelDestinations: _destinations, open: _link, ...input } = block.input;
                definition = updateWorkflowBlock(definition, block.id, current =>
                    current.kind === 'action' ? { ...current, input } : current);
            }
        }
        if (('execution' in block && block.execution) || (block.kind === 'step' && block.discussionReplyTo)) {
            definition = updateWorkflowBlock(definition, block.id, current => {
                if (current.kind === 'step') {
                    const { discussionReplyTo: _reply, ...step } = current;
                    return step.execution ? { ...step, execution: privateSelection(step.execution) } : step;
                }
                return 'execution' in current && current.execution
                    ? { ...current, execution: privateSelection(current.execution) }
                    : current;
            });
        }
    }

    const checked = validateWorkflowDefinition(definition);
    if (!checked.valid || !checked.normalizedDefinition) return { kind: 'unavailable', reason: 'invalid_definition' };
    const retainedInputs = Object.fromEntries(definition.inputs.flatMap(input => {
        const value = params.acceptedContext.inputs[input.name];
        // Routed participants and plugin inputs can name another person or resource.
        return input.inputType || value === undefined
            ? [] : [[input.name, value]];
    }));
    return {
        kind: 'ready',
        omittedBlockIds: omittedBlocks.map(block => block.blockId),
        omittedBlocks,
        prepared: prepareWorkflowRunStartV1({
            definition: checked.normalizedDefinition,
            inputs: { ...retainedInputs, ...params.inputs },
        }),
    };
}
