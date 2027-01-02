import { walkWorkflowBlocks, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { listWorkflowBlockOrdinalsV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import type { AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import type { AutomationEventTestInputV1 } from '@happier-dev/protocol/automations/automationEventTestV1';
import type { WorkflowStarterSessionTarget } from '@happier-dev/protocol/workflows/builtins/examples';
import type { WorkflowDefinitionCaptureResultV1, WorkflowSessionCaptureResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowDefinitionMetadataV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkflowPluginSourceV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceContractV1';
import type { WorkflowDraftSettingsPatchV1 } from '@happier-dev/protocol/actions/workflowAuthoringAction';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import type { WorkflowEditorDraft } from './workflowEditorDraft';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowTriggerSnapshot } from '@/components/workflows/triggers/workflowTriggerDraft';
import type { WorkflowTriggerAddRequestV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WorkflowTriggerIncomplete, WorkflowTriggerDraftSeedIntent, WorkflowTriggerStartContext } from '@/components/workflows/triggers/workflowTriggerStarts';

import { readWorkflowEditorDraftSeed, storeWorkflowEditorDraftSeed } from './workflowEditorDraftSeed';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import type { WorkflowCaptureMetadata } from './workflowCaptureMetadata';

export type WorkflowRetainedEventDraftRef = Readonly<{
    automationId: string;
    runId: string;
    occurrenceKey: string;
}> & Pick<NonNullable<AutomationEventTestInputV1['trigger']>, 'eventRef' | 'sourceInstanceId' | 'sourceContractVersion'>;

/** The Review checks that can prove a matching failure, and the precise draft already tried if any. */
export type ReviewTestEditorTrial = Readonly<{
    failedCheckBlockIds: readonly string[];
    provenDefinition: WorkflowDefinitionV1 | null;
}>;

/** Unsaved authoring copy only: no Artifact identity or grants. Source selection is not placement. */
export type WorkflowDefinitionDraftSeed = Readonly<WorkflowCaptureMetadata & {
    name: string;
    /** Retains the allocated Workflow ID when a Store setup draft is reopened. */
    draftId?: string;
    description?: string;
    definition?: WorkflowDefinitionV1;
    reviewTestTrial?: ReviewTestEditorTrial;
    /** A mounted authoring draft can be incomplete; only Save parses a stored definition. */
    draft?: WorkflowEditorDraft;
    /** Initial Run form values only; Save keeps them outside the reusable definition and triggers. */
    inputValues?: Readonly<Record<string, JsonValue>>;
    /** Desired trigger rows and unfinished choices travel together through private navigation. */
    triggers?: WorkflowTriggerSnapshot;
    incompleteTriggers?: WorkflowTriggerIncomplete;
    trigger?: AutomationTriggerDefinitionInput;
    /** Exact source evidence for explicit filter preview; stays out of the saved Workflow. */
    retainedEvent?: WorkflowRetainedEventDraftRef;
    /** Event declaration retained with its trigger for local validation and history. */
    payloadSchema?: PluginJsonSchemaV2 | null;
    /** An unconfigured source stays with the ordinary When editor until enrollment completes. */
    eventSeed?: WorkflowTriggerDraftSeedIntent['eventSeed'];
    /** A selected observation can reopen exact endpoint configuration through the existing Event editor. */
    eventEditSeed?: WorkflowTriggerDraftSeedIntent['eventEditSeed'];
    /** Native source intent resolves after the author chooses a Runs-on controller. */
    nativeEvent?: WorkflowTriggerDraftSeedIntent['nativeEvent'];
    deploymentEvent?: WorkflowTriggerDraftSeedIntent['deploymentEvent'];
    deploymentEnvironmentName?: string;
    scheduleEnvironment?: import('@happier-dev/protocol/deployments/deploymentEnvironmentRefV1').DeploymentEnvironmentRefV1 | null;
    /** This page's after-deployment trigger is shared with `scheduleEnvironment` the way its schedules are. */
    shareDeployTrigger?: boolean;
    /** `null`: the page's own place can't run a Workflow, so the person picks one and nothing is filled in. */
    project?: WorkflowTriggerProjectV1 | null;
    /** Session lifetime is independent of the event's watched subject and execution placement. */
    lifetimeSession?: Extract<WorkflowTriggerAddRequestV1, { observationOnly?: never }>['lifetimeSession'];
    /** In-memory Session/resource intake follows the draft into the ordinary editor. */
    startContext?: WorkflowTriggerStartContext;
    executionTarget?: WorkflowDraftSettingsPatchV1['executionTarget'];
    /** The sentence and full editor share the same draft and Save. */
    initialView?: 'sentence';
    sessionTarget?: WorkflowStarterSessionTarget;
    /** A Store listing that names no Agent opens unsaved, so the person chooses one first. */
    storeCopy?: WorkflowDefinitionMetadataV1['storeCopy'];
    onStoreCopySaved?: () => void;
    /** The offer owns this draft and receives edits from its retained editor. */
    onPlanDraftChange?: (draft: WorkflowEditorDraft) => void;
    /** A Store bundle allocates its private members at the editor's first Save. */
    storeBundle?: WorkflowEditorDraft['storeBundle'];
}>;

type WorkflowCaptureEditorDraft = Pick<WorkflowDefinitionCaptureResultV1 | WorkflowSessionCaptureResultV1,
    'name' | 'definition' | 'provenance'>;

/** An Agent that each Run still asks for is asked for by its step ("Agent for step 1"), in the editor and in every Run form. */
export function nameCapturedAgentInputs(definition: WorkflowDefinitionV1): WorkflowDefinitionV1 {
    const ordinals = listWorkflowBlockOrdinalsV1(definition.blocks);
    const titles = new Map<string, string>();
    for (const block of walkWorkflowBlocks(definition.blocks)) {
        const participant = block.kind === 'step' ? block.execution?.participant : undefined;
        if (participant?.kind === 'input') titles.set(participant.name, t('workflows.start.capture.session.agentFor', { number: Number(ordinals.get(block.id)) }));
    }
    return titles.size === 0 ? definition : { ...definition, inputs: definition.inputs.map(input => {
        const title = titles.get(input.name);
        return title === undefined || input.presentation?.title !== undefined ? input : { ...input, presentation: { ...input.presentation, title } };
    }) };
}

/** Reuse the ordinary private editor intake for captures with a definition the person can edit. */
export function prepareWorkflowCaptureEditorEntry(draft: WorkflowCaptureEditorDraft, accountLifetime: ServerAccountScopeLifetime) {
    if (!draft.definition || !accountLifetime.isCurrent()) return null;
    const { provenance } = draft;
    const fromSession = 'session' in provenance;
    const source = fromSession ? provenance.session : provenance.discussion;
    if (!areServerProfileIdentifiersEquivalent(source.serverId, accountLifetime.scope.serverId)) return null;
    const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({
        name: draft.name,
        definition: nameCapturedAgentInputs(draft.definition),
        ...(fromSession ? { sessionCaptureProvenance: provenance } : { captureProvenance: provenance }),
    }, accountLifetime);
    return { pathname: '/workflows/[id]' as const, params: { id: 'new', definitionDraftSeedId, serverId: accountLifetime.scope.serverId } };
}

const WORKFLOW_DEFINITION_DRAFT_SEED_KIND = 'workflow-definition-draft-seed';

export function storeWorkflowDefinitionDraftSeed(seed: WorkflowDefinitionDraftSeed, accountLifetime?: ServerAccountScopeLifetime | null): string {
    return storeWorkflowEditorDraftSeed(WORKFLOW_DEFINITION_DRAFT_SEED_KIND, seed, accountLifetime);
}

export function readWorkflowDefinitionDraftSeed(id: string, scope?: ServerAccountScope | null): WorkflowDefinitionDraftSeed | null {
    return readWorkflowEditorDraftSeed(WORKFLOW_DEFINITION_DRAFT_SEED_KIND, id, scope);
}

/**
 * Open a private authoring copy. The regular editor owns saving it. A page that opens the template for one subject
 * (an Environment's regression check) passes its known values, for a Run by hand and for its triggers, and its trigger intent; saving and arming stay with
 * the editor and its native trigger owner.
 */
export async function preparePluginWorkflowTemplateDraft(input: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    signal?: AbortSignal;
    seed?: Pick<WorkflowDefinitionDraftSeed, 'inputValues' | 'triggers' | 'eventSeed' | 'scheduleEnvironment' | 'shareDeployTrigger'>;
}> & (Readonly<{
    workflow: string;
    /** The subject's own Machine, for a person with no Machine of their own that offers this Workflow. */
    machineId?: string;
}> | Readonly<{
    source: Pick<WorkflowPluginSourceV1, 'title' | 'description' | 'definition'>;
    name?: string;
}>)) {
    const { accountLifetime, signal } = input;
    if (!accountLifetime.isCurrent()) return null;
    signal?.throwIfAborted();
    const source = 'source' in input ? input.source : await (async () => {
        const { listWorkflowDefinitions } = await import('./workflowDefinitionActions');
        const result = await listWorkflowDefinitions({ workflow: input.workflow, accountLifetime, signal });
        const own = result.pluginWorkflows?.[0];
        if (own || !input.machineId || !accountLifetime.isCurrent()) return own;
        const { readMachineWorkflowPluginSource } = await import('@/sync/ops/machineWorkflowPluginSource');
        return readMachineWorkflowPluginSource({ ...accountLifetime.scope, machineId: input.machineId, workflow: input.workflow, signal });
    })();
    signal?.throwIfAborted();
    if (!source || !accountLifetime.isCurrent()) return null;
    const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({
        name: ('name' in input ? input.name : undefined) ?? source.title,
        ...(source.description === undefined ? {} : { description: source.description }),
        definition: source.definition,
        initialView: 'sentence',
        ...input.seed,
    }, accountLifetime);
    return { pathname: '/workflows/new' as const, params: { definitionDraftSeedId, serverId: accountLifetime.scope.serverId } };
}
