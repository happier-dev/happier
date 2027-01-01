import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readScmPullRequestReviewSetupSourceV1 } from '@happier-dev/protocol/automations/event';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { projectNativeJsonValueForTransport, sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { bindPullRequestReviewSourceEventV1, readPullRequestReviewEventSetupBindingsV1 } from '@happier-dev/protocol/workflows/builtins/pullRequestReview';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowProjectTargetV1, WorkflowRunsOnTargetV1, WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import {
    isTriageSourceConnectedAccountInstanceV1,
    projectTriageEventPrepareReviewWorkspaceSelectionV1,
    TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1,
    TriageReadConfiguredSourceInstancesResultV1Schema,
    type TriageReadConfiguredSourceInstancesInputV1,
    type TriageSelectedWorkspaceScopeV1,
} from '@happier-dev/triage-protocol/v1';

import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { presentNewSessionPlacementSelection } from '@/components/sessions/new/presentNewSessionPlacementSelection';
import { resolveUniquePluginEventAutomationEligibleEvent } from '@/sync/domains/automations/pluginEventAutomationCurrentness';
import { PLUGIN_EVENT_AUTOMATION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { callWorkflowAction, type WorkflowActionCallerContext } from '@/sync/domains/workflows/callWorkflowAction';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

import { projectWorkflowTriggerRows, readWorkflowTriggerRunsOn, type WorkflowTriggerDraft, type WorkflowTriggerSnapshot } from './workflowTriggerDraft';

export function bindWorkflowPullRequestReviewSourceEvent(
    draft: WorkflowEditorDraft, before: WorkflowTriggerSnapshot, next: WorkflowTriggerSnapshot,
): WorkflowEditorDraft {
    const previous = new Map(before.rows.map(row => [row.identity.clientId, row.trigger]));
    const selected = next.rows.find(row => row.trigger?.kind === 'pluginEvent'
        && !pluginJsonValuesEqual(row.trigger, previous.get(row.identity.clientId)));
    return selected?.trigger?.kind === 'pluginEvent' ? bindPullRequestReviewSourceEventV1(draft, selected.trigger.eventRef) : draft;
}

function setupRequired(): never {
    throw new WorkflowActionError({ rawCode: 'workflow_trigger_setup_required', message: 'workflow_trigger_setup_required' });
}

async function selectWorkspace(
    workspaces: readonly TriageSelectedWorkspaceScopeV1[],
    place: WorkflowRunsOnTargetV1 | null,
    lifetime: ServerAccountScopeLifetime,
    signal: AbortSignal | undefined,
    caller: WorkflowActionCallerContext | undefined,
): Promise<TriageSelectedWorkspaceScopeV1 | null> {
    const current = workspaces.find(workspace => workspace.machineId === place?.machineId && workspace.rootPath === place?.directory);
    if (current) return current;
    if (workspaces.length === 1) return workspaces[0]!;
    if (workspaces.length === 0 || (caller && caller.authority !== 'present_user')) setupRequired();
    const picker = presentNewSessionPlacementSelection(workspaces.map(workspace => ({
        ...workspace, projectKey: workspace, reachable: true, worktrees: [],
    })));
    const retirement = lifetime.onRetire(picker.close);
    signal?.addEventListener('abort', picker.close, { once: true });
    if (signal?.aborted || !lifetime.isCurrent()) picker.close();
    try {
        const selected = await picker.result;
        return selected ? workspaces.find(workspace => sameStrictJsonValue(workspace, selected.projectKey)) ?? null : null;
    } finally {
        signal?.removeEventListener('abort', picker.close);
        retirement.dispose();
    }
}

/** Resolve the selected Event's future PR review using the existing Triage source and workspace admission. */
export async function prepareWorkflowPullRequestReviewEvent(params: Readonly<{
    definition: WorkflowDefinitionV1;
    set: WorkflowTriggerSetV1 | null;
    draft: WorkflowTriggerDraft;
    project: WorkflowTriggerProjectV1 | null;
    lifetime: ServerAccountScopeLifetime;
    caller?: WorkflowActionCallerContext;
    signal?: AbortSignal;
}>): Promise<WorkflowTriggerDraft | null> {
    const { definition, set, draft, lifetime, caller } = params;
    const signal = params.signal ?? caller?.signal;
    const pendingInputs = new Map<string, JsonValue>();
    const place = readWorkflowTriggerRunsOn(set, draft, params.project);
    const serverId = lifetime.scope.serverId;
    const readSetup = (
        forReviewWorkspace: NonNullable<TriageReadConfiguredSourceInstancesInputV1['forReviewWorkspace']>,
        externalActionTarget?: WorkflowActionCallerContext['externalActionTarget'],
    ) => callWorkflowAction({
        actionId: ACTION_INVOKE_ACTION_ID_V1,
        input: { action: TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1, input: { v: 1, forReviewWorkspace } },
        context: { surface: 'ui', ...caller, externalActionTarget },
        parseResult: value => TriageReadConfiguredSourceInstancesResultV1Schema.parse(value),
        accountLifetime: lifetime,
        signal,
    });
    let selectedPlace: WorkflowProjectTargetV1 | undefined;
    for (const row of projectWorkflowTriggerRows(set, draft)) {
        const trigger = row.trigger;
        if (trigger.kind !== 'pluginEvent' || !row.effectiveEnabled) continue;
        if (row.kind === 'saved' && draft.updates[row.triggerId]?.enabled !== true && draft.updates[row.triggerId]?.trigger === undefined) continue;
        const bindings = readPullRequestReviewEventSetupBindingsV1(definition, [trigger.eventRef]);
        if (!bindings.some(binding => binding.request !== undefined || binding.prepareReviewWorkspaceSelection !== undefined)) continue;
        // A persisted Event opens its private source through the ordinary per-revision edit reader.
        const seed = 'sourceConfig' in trigger || row.kind !== 'saved' || set === null ? undefined
            : (await (await import('@/sync/sync')).sync.getAutomationPluginEventEditSeeds(
                [{ automationId: set.automationId, triggerId: row.triggerId, triggerRevision: set.triggers.find(saved => saved.id === row.triggerId)?.revision }],
                signal, { accountLifetime: lifetime },
            ))?.[0];
        if (signal?.aborted || !lifetime.isCurrent()) return null;
        const observation = 'sourceConfig' in trigger ? trigger.observationTransport : seed?.observation;
        const observerMachineId = observation?.kind === 'durablePush' ? observation.endpointMaterializationRef?.machineId
            : observation?.watcherMaterializationRef.machineId;
        const machineId = observerMachineId ?? place?.machineId;
        if (!machineId) setupRequired();
        const projection = await loadDaemonMergedProjectionInputs({
            machineId, serverId, sections: PLUGIN_EVENT_AUTOMATION_SECTIONS, accountLifetime: lifetime, signal,
        });
        if (signal?.aborted || !lifetime.isCurrent()) return null;
        const event = resolveUniquePluginEventAutomationEligibleEvent(projection?.automationEligibleEvents ?? [], trigger.eventRef);
        const source = readScmPullRequestReviewSetupSourceV1(event?.event.automation,
            'sourceConfig' in trigger ? trigger.sourceConfig : seed?.source.sourceConfig);
        if (!source) setupRequired();
        const locations = await readSetup({ kind: 'workspaceChoices', repository: source.repository });
        if (signal?.aborted || !lifetime.isCurrent()) return null;
        if (locations.kind !== 'read' || locations.status !== 'complete') setupRequired();
        const workspace = await selectWorkspace(locations.reviewWorkspaces ?? [], selectedPlace ?? place, lifetime, signal, caller);
        if (!workspace || signal?.aborted || !lifetime.isCurrent()) return null;
        const workspacePlace = { machineId: workspace.machineId, directory: workspace.rootPath };
        if (selectedPlace && !sameStrictJsonValue(workspacePlace, selectedPlace)) setupRequired();
        selectedPlace = workspacePlace;

        // Bind the live Prepare capability to the workspace daemon's contribution custody.
        const admitted = await readSetup({ kind: 'source', ...source }, {
            kind: 'machine', machineId: workspace.machineId, project: workspacePlace,
        });
        if (signal?.aborted || !lifetime.isCurrent()) return null;
        if (admitted.kind !== 'read' || admitted.status !== 'complete') setupRequired();
        const sources = admitted.instances.filter(instance => instance.prepareReviewWorkspaceSelection !== undefined);
        const configured = sources.length === 1 ? sources[0] : undefined;
        if (!configured?.prepareReviewWorkspaceSelection || !isTriageSourceConnectedAccountInstanceV1(configured.configured)) setupRequired();
        const request = { kind: 'eventSource' as const, instance: configured.configured,
            repository: source.repository, repositoryScope: source.repositoryScope, workspace };
        const selection = projectTriageEventPrepareReviewWorkspaceSelectionV1(request, configured.prepareReviewWorkspaceSelection);
        for (const binding of bindings) {
            for (const [reference, value] of [[binding.request, request], [binding.prepareReviewWorkspaceSelection, selection]] as const) {
                if (reference === undefined) continue;
                if (reference.path?.length) setupRequired();
                const projected = projectNativeJsonValueForTransport(value);
                if (pendingInputs.has(reference.name) && !sameStrictJsonValue(pendingInputs.get(reference.name), projected)) setupRequired();
                pendingInputs.set(reference.name, projected);
            }
        }
    }
    if (selectedPlace === undefined) return draft;
    return {
        ...draft,
        context: {
            ...draft.context,
            project: place?.machineId === selectedPlace.machineId && place.directory === selectedPlace.directory ? place : selectedPlace,
            inputs: { ...(draft.context?.inputs ?? set?.context?.inputs), ...Object.fromEntries(pendingInputs) },
        },
    };
}
