import { findActionSpec, isActionEffectHookableV1, listActionSpecMcpToolBindings } from '../actions/actionSpecs.js';
import { REVIEW_START_ACTION_ID_V1 } from '../actions/actionIds.js';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '../actions/notificationConfigurationActionIds.js';
import { BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID } from '../account/notifications/notifyMeV1.js';
import { parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { isChangeTitleToolLikeName } from '../tools/v2/aliases.js';
import { ARTIFACT_GET_ACTION_ID_V1 } from '../artifacts/artifactActionIdsV1.js';
import { ArtifactActionInputSchemasV1, type ArtifactActionInputV1, type ArtifactRevisionV1 } from '../artifacts/artifactActionsV1.js';
import type { JsonValue } from '../json/strictJsonValue.js';
import { readComposerReferenceChipLabelV1 } from '../runtime/input/inlineReferenceTokenV1.js';
import { MENTION_KIND_V1, readMentionRefOpaqueForKindV1 } from '../runtime/input/mentionRefV1.js';
import type { WorkflowRunAcceptedContextV1 } from './actionsV1.js';
import { collectWorkflowLeavesV1 } from './workflowDestinationsV1.js';
import { findWorkflowBlock, removeWorkflowBlock, rewriteWorkflowBlocks, updateWorkflowBlock } from './workflowDefinitionEditV1.js';
import { prepareWorkflowRunStartV1, type WorkflowRunStartPreparationV1 } from './workflowStartPreparationV1.js';
import { workflowBlockReferenceLabel } from './workflowStepLabel.js';
import { validateWorkflowDefinition } from './workflowValidationV1.js';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefaultsV1, type WorkflowDefinitionV1, type WorkflowLeafV1 } from './workflowV1.js';

function retainPrivateTool(entry: string, tools: ReadonlyMap<string, string>): boolean {
    const name = entry.toLowerCase();
    // A provider alias, wildcard, or generic Action tool cannot carry an old grant into this Run.
    if (name.startsWith('mcp__') || /^(?:happier|happy)_/.test(name)
        || name === 'action_execute' || isChangeTitleToolLikeName(name) || parseQualifiedPluginActionId(entry)) return false;
    const spec = findActionSpec(entry) ?? findActionSpec(tools.get(name) ?? name);
    return !spec || !isActionEffectHookableV1(spec.sideEffectClass);
}

function privateSelection(selection: WorkflowDefaultsV1, tools: ReadonlyMap<string, string>): WorkflowDefaultsV1 {
    const { conversation, allowedTools, providerSessionResume: _resume, connectedServices: _connections,
        secretReferenceOverlay: _secrets, teamCredentialBindings: _teamCredentials, primaryTeamId: _team,
        organizationPlacement: _organization, approvalProfileId: _approval, profileId: _profile,
        settings: _settings, environmentVariables: _environment, initialToolCalls: _initialTools,
        workspace: _previousWorkspace, projectContext: _project, browserProfileId: _browserProfile,
        permissionMode, permissionModeUpdatedAt: _updated, capabilitySelection: _capabilities, ...rest } = selection;
    return {
        ...rest,
        ...(allowedTools === undefined ? {} : { allowedTools: allowedTools.filter(entry => retainPrivateTool(entry, tools)) }),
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
        // Named Session inputs belong to the whole frame. A private start drops their values and admits new choices.
        if (leaf.kind !== 'action' || !leaf.sessionAuthorityBindings?.some(binding => binding.inputName === undefined && binding.targets.length > 0)) continue;
        const actions = sessionActionsBySource.get(leaf.sourceKey) ?? new Set<string>();
        actions.add(leaf.blockId);
        sessionActionsBySource.set(leaf.sourceKey, actions);
    }
    const definitions = [['$root', definition] as const, ...Object.entries(acceptedContext.frozenChildren)];
    return definitions.flatMap(([sourceKey, frozen]) => {
        const sessionActions = sessionActionsBySource.get(sourceKey);
        return collectWorkflowLeavesV1(frozen).flatMap(block => {
            if (block.kind !== 'action') return [];
            const name = readRepeatedActionName(block, sessionActions?.has(block.id) === true);
            return name === undefined ? [] : [{ sourceKey, blockId: block.id, name }];
        });
    });
}

export type PrivateWorkflowFileEditionV1 = Readonly<{
    sourceKey: string;
    blockId: string;
    name: string;
    request: Readonly<ArtifactActionInputV1<typeof ARTIFACT_GET_ACTION_ID_V1>> & {
        readonly revision: NonNullable<ArtifactActionInputV1<typeof ARTIFACT_GET_ACTION_ID_V1>['revision']>;
    };
}>;

type PrivateWorkflowLiveFileV1 = Readonly<{ blockId: string; name: string; path: string }>;
type PrivateWorkflowArtifactReplacementV1 = Readonly<{
    artifactId: PrivateWorkflowFileEditionV1['request']['artifactId'];
    revision: ArtifactRevisionV1;
}>;

type PrivateWorkflowRunStartRefusalV1 = Readonly<{
    kind: 'unavailable';
    reason: 'child_workflow' | 'file_edition_unavailable' | 'unavailable_reference' | 'invalid_definition';
    sourceKey?: string;
    blockId?: string;
    name?: string;
}>;

export type PrivateWorkflowRunStartReviewV1 =
    | Readonly<{
        kind: 'ready';
        omittedBlockIds: readonly string[];
        omittedBlocks: readonly Readonly<{ blockId: string; name: string }>[];
        prepared: WorkflowRunStartPreparationV1;
        acceptedFileEditions: readonly PrivateWorkflowFileEditionV1[];
        liveFiles: readonly PrivateWorkflowLiveFileV1[];
    }>
    | PrivateWorkflowRunStartRefusalV1;

type PreparedPrivateDefinition =
    | { kind: 'ready'; definition: WorkflowDefinitionV1 }
    | { kind: 'empty' }
    | PrivateWorkflowRunStartRefusalV1;

function projectPrivateWorkflowDefinition(
    definition: WorkflowDefinitionV1,
    tools: ReadonlyMap<string, string>,
    setupOnly = false,
): WorkflowDefinitionV1 {
    const { pullRequests: _publication, ...authored } = definition;
    const projected = {
        ...authored,
        defaults: privateSelection(authored.defaults, tools),
        inputs: authored.inputs.map(input => {
            if (!setupOnly && !input.inputType) return input;
            const { default: _default, defaultFrom: _origin, ...field } = input;
            return field;
        }),
    };
    return rewriteWorkflowBlocks(projected, block => {
        let authoredBlock = block;
        if (block.kind === 'step' && block.discussionReplyTo) {
            const { discussionReplyTo: _reply, ...step } = block;
            authoredBlock = step;
        }
        const clean = 'execution' in authoredBlock && authoredBlock.execution
            ? { ...authoredBlock, execution: privateSelection(authoredBlock.execution, tools) }
            : authoredBlock;
        if (clean.kind !== 'action' || clean.actionId !== NOTIFICATION_NOTIFY_ME_ACTION_ID) return clean;
        // An omitted channel list also dispatches to configured outbound channels.
        const { channels: _channels, channelDestinations: _destinations, open: _link,
            allowTaskWork: _taskRecovery, ...input } = clean.input;
        return { ...clean, input: { ...input, channels: { kind: 'literal', value: [BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID] } } };
    });
}

function retainPrivateWorkflowInputs(
    definition: WorkflowDefinitionV1,
    inputs: WorkflowRunAcceptedContextV1['inputs'],
): WorkflowRunAcceptedContextV1['inputs'] {
    return Object.fromEntries(definition.inputs.flatMap(input => {
        const value = inputs[input.name];
        // Routed participants and plugin inputs can name another person or resource.
        return input.inputType || value === undefined ? [] : [[input.name, value]];
    }));
}

type PrivateWorkflowCopyV1 = Readonly<{
    /** Authored graph for the editor. It has not been admitted as a Run. */
    definition: WorkflowDefinitionV1;
    /** Values of ordinary declared inputs. Typed resources must be chosen again. */
    inputs: WorkflowRunAcceptedContextV1['inputs'];
}>;

/** Carry a finished Run's reusable content into an editable definition. */
export function projectPrivateWorkflowCopyV1(params: Readonly<{
    content: PrivateWorkflowCopyV1;
    acceptedContext: WorkflowRunAcceptedContextV1;
    /** Keep the declared fields so an editor can ask for fresh values. */
    setupOnly?: true;
}>): PrivateWorkflowCopyV1 {
    const { content, acceptedContext, setupOnly } = params;
    const repeated = new Set(projectWorkflowRepeatedEffectsV1({ definition: content.definition, acceptedContext })
        .filter(effect => effect.sourceKey === '$root').map(effect => effect.blockId));
    const isImplicit = (block: WorkflowLeafV1) => block.kind === 'action'
        // An authored Review start makes a new Review through its own admission.
        && block.actionId !== REVIEW_START_ACTION_ID_V1 && repeated.has(block.id);
    let definition = content.definition;
    for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(content.definition), 'execution')) {
        if (block.kind === 'action' && isImplicit(block)
            || block.kind === 'loop' && block.repetition.kind === 'evaluate' && isImplicit(block.repetition.evaluator)) {
            definition = removeWorkflowBlock(definition, block.id).draft;
        }
    }
    definition = projectPrivateWorkflowDefinition(definition, new Map(listActionSpecMcpToolBindings()), setupOnly);
    return { definition, inputs: setupOnly ? {} : retainPrivateWorkflowInputs(definition, content.inputs) };
}

function preparePrivateDefinition(
    original: WorkflowDefinitionV1,
    omittedNames: ReadonlyMap<string, string> | undefined,
    prepareChild: (block: Extract<WorkflowLeafV1, { kind: 'workflow' }>) => PreparedPrivateDefinition,
    omittedBlocks: Array<{ blockId: string; name: string }>,
    liveFiles: PrivateWorkflowLiveFileV1[],
    tools: ReadonlyMap<string, string>,
): PreparedPrivateDefinition {
    let definition = original;
    let removedStep = false;
    for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(original), 'execution')) {
        // Removing a step removes its failure path from this draft as well.
        if (removedStep && !findWorkflowBlock(definition, block.id)) continue;
        let omission = omittedNames?.get(block.id);
        if (block.kind === 'workflow') {
            const child = prepareChild(block);
            if (child.kind === 'unavailable') return child;
            if (child.kind === 'empty') omission = workflowBlockReferenceLabel(block);
        }
        if (omission !== undefined) {
            const removal = removeWorkflowBlock(definition, block.id);
            if (removal.removed === null) return { kind: 'unavailable', reason: 'invalid_definition', blockId: block.id };
            definition = removal.draft;
            omittedBlocks.push({ blockId: block.id, name: omission });
            removedStep = true;
            continue;
        }
        if ('document' in block) {
            const artifact = block.document.references.find(ref => ref.kind === MENTION_KIND_V1.artifact);
            if (artifact) return { kind: 'unavailable', reason: 'file_edition_unavailable', blockId: block.id,
                name: readComposerReferenceChipLabelV1(artifact) ?? artifact.token };
            for (const reference of block.document.references) {
                if (reference.kind !== MENTION_KIND_V1.file) continue;
                const path = readMentionRefOpaqueForKindV1(MENTION_KIND_V1.file, reference.ref);
                if (path !== null) liveFiles.push({ blockId: block.id, name: readComposerReferenceChipLabelV1(reference) ?? path, path });
            }
            const attachment = block.document.attachments[0];
            const audienceReference = block.document.references.find(ref =>
                ref.kind === MENTION_KIND_V1.session || ref.kind === MENTION_KIND_V1.discussion);
            if (attachment || audienceReference) return { kind: 'unavailable', reason: 'unavailable_reference',
                blockId: block.id, name: attachment?.presentation.label
                    ?? (audienceReference ? readComposerReferenceChipLabelV1(audienceReference) : undefined)
                    ?? workflowBlockReferenceLabel(block) };
        }
    }

    if (removedStep && collectWorkflowLeavesV1(definition).length === 0) return { kind: 'empty' };
    const checked = validateWorkflowDefinition(projectPrivateWorkflowDefinition(definition, tools));
    if (!checked.valid || !checked.normalizedDefinition) {
        const blockId = checked.issues.find(issue => issue.severity === 'error')?.blockId;
        return { kind: 'unavailable', reason: 'invalid_definition', ...(blockId === undefined ? {} : { blockId }) };
    }
    return { kind: 'ready', definition: checked.normalizedDefinition };
}

/** Prepare ordinary admission from the requester's already opened authored Run. */
export function preparePrivateWorkflowRunStartV1(params: Readonly<{
    definition: WorkflowDefinitionV1;
    acceptedContext: WorkflowRunAcceptedContextV1;
    inputs?: Readonly<Record<string, JsonValue>>;
    /** Keyed by sourceKey and blockId. Supply an edition to use it or null to leave out the read. */
    artifactReplacements?: Readonly<Record<string, Readonly<Record<string, PrivateWorkflowArtifactReplacementV1 | null>>>>;
}>): PrivateWorkflowRunStartReviewV1 {
    const { acceptedContext } = params;
    const omissions = [...projectWorkflowRepeatedEffectsV1(params)];
    const fileEditions = acceptedContext.materializedLeaves.flatMap(({ kind, actionId, sourceKey, blockId, actionInput }) => {
        if (kind !== 'action' || actionId !== ARTIFACT_GET_ACTION_ID_V1) return [];
        const original = sourceKey === '$root' ? params.definition
            : Object.hasOwn(acceptedContext.frozenChildren, sourceKey) ? acceptedContext.frozenChildren[sourceKey] : undefined;
        const block = original && findWorkflowBlock(original, blockId);
        if (block?.kind !== 'action' || block.actionId !== ARTIFACT_GET_ACTION_ID_V1) return [];
        const read = ArtifactActionInputSchemasV1[ARTIFACT_GET_ACTION_ID_V1].safeParse(actionInput);
        if (!read.success || read.data.revision === undefined) return [];
        const replacements = params.artifactReplacements && Object.hasOwn(params.artifactReplacements, sourceKey)
            ? params.artifactReplacements[sourceKey] : undefined;
        const chosen = replacements && Object.hasOwn(replacements, blockId) ? replacements[blockId] : undefined;
        const request: PrivateWorkflowFileEditionV1['request'] = chosen ?? { ...read.data, revision: read.data.revision };
        const edition: PrivateWorkflowFileEditionV1 = { sourceKey, blockId, name: block.name ?? request.artifactId, request };
        if (chosen === null) omissions.push(edition);
        return [{ edition, omitted: chosen === null }];
    });

    const omittedBySource = new Map<string, Map<string, string>>();
    for (const { sourceKey, blockId, name } of omissions) {
        const omitted = omittedBySource.get(sourceKey) ?? new Map<string, string>();
        omitted.set(blockId, name);
        omittedBySource.set(sourceKey, omitted);
    }

    const tools = new Map(listActionSpecMcpToolBindings());
    const sources = new Map<string, PreparedPrivateDefinition>();
    const omittedBlocks: Array<{ blockId: string; name: string }> = [];
    const liveFiles: PrivateWorkflowLiveFileV1[] = [];
    function prepareSource(sourceKey: string, original: WorkflowDefinitionV1): PreparedPrivateDefinition {
        const existing = sources.get(sourceKey);
        if (existing) return existing;
        const prepared = preparePrivateDefinition(original, omittedBySource.get(sourceKey), block => {
            const key = block.workflowRef;
            const child = Object.hasOwn(acceptedContext.frozenChildren, key) ? acceptedContext.frozenChildren[key] : undefined;
            if (!child) return { kind: 'unavailable', reason: 'child_workflow',
                blockId: block.id, name: workflowBlockReferenceLabel(block) };
            return prepareSource(key, child);
        }, omittedBlocks, liveFiles, tools);
        sources.set(sourceKey, prepared);
        return prepared;
    }

    const root = prepareSource('$root', params.definition);
    if (root.kind === 'unavailable') return root;
    if (root.kind === 'empty') return { kind: 'unavailable', reason: 'invalid_definition' };

    const reviewedFileEditions = fileEditions.filter(({ edition, omitted }) => {
        if (omitted) return true;
        const { sourceKey, blockId, request } = edition;
        const source = sources.get(sourceKey);
        if (source?.kind !== 'ready' || !findWorkflowBlock(source.definition, blockId)) return false;
        source.definition = updateWorkflowBlock(source.definition, blockId, current => current.kind === 'action' ? {
            ...current,
            input: {
                artifactId: { kind: 'literal', value: request.artifactId },
                revision: { kind: 'literal', value: request.revision },
                ...(request.projectSourceId === undefined ? {} : {
                    projectSourceId: { kind: 'literal', value: request.projectSourceId },
                }),
            },
        } : current);
        return true;
    });
    for (const [sourceKey, blocks] of Object.entries(params.artifactReplacements ?? {})) {
        for (const blockId of Object.keys(blocks)) {
            if (!reviewedFileEditions.some(({ edition }) => edition.sourceKey === sourceKey && edition.blockId === blockId)) {
                return { kind: 'unavailable', reason: 'file_edition_unavailable', sourceKey, blockId };
            }
        }
    }

    const { definition } = root;
    const frozenChildren = [...sources].flatMap(([key, source]) =>
        key !== '$root' && source.kind === 'ready' ? [[key, source.definition] as const] : []);
    const retainedInputs = retainPrivateWorkflowInputs(definition, params.acceptedContext.inputs);
    return {
        kind: 'ready',
        omittedBlockIds: omittedBlocks.map(block => block.blockId),
        omittedBlocks,
        acceptedFileEditions: reviewedFileEditions.flatMap(({ edition, omitted }) => omitted ? [] : [edition]),
        liveFiles,
        prepared: prepareWorkflowRunStartV1({
            definition,
            ...(frozenChildren.length === 0 ? {} : { frozenChildren: Object.fromEntries(frozenChildren) }),
            inputs: { ...retainedInputs, ...params.inputs },
        }),
    };
}
