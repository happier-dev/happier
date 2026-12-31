import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { AutomationTriggerId } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type {
    WorkflowTriggerAddRequestV1,
    WorkflowTriggerSetV1,
} from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import {
    addWorkflowTrigger,
    listWorkflowTriggerPage,
    listWorkflowTriggerSets,
    updateWorkflowTrigger,
    type WorkflowTriggerWriteResult,
} from '@/sync/domains/workflows/workflowTriggerActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';
import { readAutomationTriggerSuccessor } from '@/sync/api/automations/apiAutomations';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';

import { prepareAssignmentAutomationSeed } from './assignmentAutomation';
import { configurePluginEventAutomationSetup, type PluginEventAutomationSetupSeed } from './pluginEventAutomationSetup';

type EditorSetup = Parameters<typeof configurePluginEventAutomationSetup>[0];
type ConfiguredSource = Extract<Awaited<ReturnType<typeof configurePluginEventAutomationSetup>>, { kind: 'configured' }>;
type AddRequest = Extract<WorkflowTriggerAddRequestV1, { observationOnly?: never }>;
type SavedWorkflow = NonNullable<AddRequest['workflow']>;
type WriteOptions = Parameters<typeof updateWorkflowTrigger>[1];

export async function configureAssignmentSource({
    initialSetupSeed, profile, scopeInputPaths, ...editor
}: Omit<EditorSetup, 'initialSetupSeed' | 'filter' | 'boundSetupInputPaths'> & Readonly<{
    initialSetupSeed: PluginEventAutomationSetupSeed;
    scopeInputPaths?: readonly string[];
    profile: Parameters<typeof prepareAssignmentAutomationSeed>[2];
}>) {
    const assignment = editor.eligibleEvent.event.automation.source.assignment;
    if (!assignment) return { kind: 'assignmentUnavailable' } as const;
    const prepared = prepareAssignmentAutomationSeed(assignment, initialSetupSeed, profile);
    if (prepared.kind !== 'ready') return prepared;

    const outcome = await configurePluginEventAutomationSetup({
        ...editor,
        initialSetupSeed: prepared.seed,
        filter: prepared.seed.initialFilter ?? null,
        boundSetupInputPaths: [
            assignment.connectedAccountInputPath,
            ...(scopeInputPaths ?? []),
            ...(assignment.assignee.kind === 'setupInput' ? [assignment.assignee.path] : []),
        ],
    });
    return { kind: 'editor', viewer: prepared.viewer, outcome } as const;
}

function readAssignmentAutomation(sets: readonly WorkflowTriggerSetV1[], workflow: SavedWorkflow | null) {
    return {
        set: sets.find(set => set.target?.kind === 'workflow' && set.target.ref === workflow && !set.scopeSessionId) ?? null,
        unavailable: sets.find(set => set.health === 'source_unavailable') ?? null,
    };
}

/** The saved Workflow's normal Automation query, shared with the Workflow editor. */
export async function loadAssignmentAutomation(workflow: SavedWorkflow, options?: Parameters<typeof listWorkflowTriggerSets>[1]) {
    return readAssignmentAutomation(await listWorkflowTriggerSets({ workflow }, options), workflow);
}

export function useAssignmentAutomation(workflow: SavedWorkflow | null, accountLifetime: ServerAccountScopeLifetime) {
    const { sets, status, failure, retry, readCurrentSets } = useWorkflowTriggerSets(workflow ? { workflow } : null, accountLifetime);
    return { ...readAssignmentAutomation(sets, workflow), status, failure, retry,
        readCurrent: () => readAssignmentAutomation(readCurrentSets(), workflow) };
}

async function resolveAssignmentTriggerId(triggerId: AutomationTriggerId, accountLifetime: ServerAccountScopeLifetime, signal?: AbortSignal) {
    const account = await captureActionAccountTransport(accountLifetime.scope, signal);
    try {
        return await readAutomationTriggerSuccessor(account.credentials, triggerId, { ...account, accountLifetime, serverId: accountLifetime.scope.serverId }, signal);
    } finally {
        account.dispose();
    }
}

/** Open the retained trigger definition when restoring a source's editor input. */
export async function loadAssignmentSource(automationId: string, triggerId: AutomationTriggerId,
    options?: Parameters<typeof listWorkflowTriggerPage>[1]) {
    return (await listWorkflowTriggerPage({ automationId, triggerId }, options)).triggerDefinition ?? null;
}

type SourceChange =
    | (Pick<ConfiguredSource, 'trigger' | 'surfaceHold'> & Readonly<{ kind: 'add' | 'replace'; triggerId: AutomationTriggerId }>)
    | Readonly<{ kind: 'enable' | 'disable'; triggerId: AutomationTriggerId }>;

type AssignmentAutomationSave = Readonly<{
    workflow: SavedWorkflow;
    project: NonNullable<AddRequest['project']>;
    previousSet: WorkflowTriggerSetV1 | null;
    enabled: boolean;
    /** Add and replace consume editor setup receipts. Omit an unchanged source. */
    sources: readonly SourceChange[];
    maxActiveRuns: Exclude<AddRequest['maxActiveRuns'], undefined>;
    roleOverrides: NonNullable<AddRequest['roleOverrides']>;
}>;

function closeAppliedSetup(change: SourceChange) {
    if ('surfaceHold' in change) change.surfaceHold?.close();
}

/** The ordinary trigger Actions join sources to this Workflow's single saved Account Automation. */
export async function saveAssignmentAutomation(input: AssignmentAutomationSave, options: WriteOptions & Readonly<{ accountLifetime: ServerAccountScopeLifetime }>) {
    let set = input.previousSet;
    const choices = { maxActiveRuns: input.maxActiveRuns, roleOverrides: input.roleOverrides };
    const appliedTriggerIds: AutomationTriggerId[] = [];
    let pending = input.sources;
    try {
        if (set && (set.enabled !== input.enabled || set.maxActiveRuns !== input.maxActiveRuns
            || !sameStrictJsonValue(set.context?.roleOverrides ?? [], input.roleOverrides, { omitUndefinedObjectMembers: true }))) {
            const receipt = await updateWorkflowTrigger({
                automationId: set.automationId, expectedRevision: set.revision,
                patch: { enabled: input.enabled, ...choices },
            }, { ...options, previousSet: set });
            set = receipt.set;
            if (receipt.postWriteFailure) return { kind: 'postWriteFailure', set, appliedTriggerIds, failure: receipt.postWriteFailure } as const;
        }
        if (!input.enabled) return { kind: 'saved', set } as const;

        for (const change of pending) {
            let receipt: WorkflowTriggerWriteResult;
            if (change.kind === 'add') {
                const triggerId = await resolveAssignmentTriggerId(change.triggerId, options.accountLifetime, options.signal);
                receipt = await addWorkflowTrigger({
                    workflow: input.workflow, project: set?.project ?? input.project,
                    trigger: change.trigger, ...(!set ? choices : {}),
                }, { ...options, newTriggerId: triggerId });
            } else {
                if (!set) return { kind: 'sourceUnavailable', set, appliedTriggerIds } as const;
                let patch: Parameters<typeof updateWorkflowTrigger>[0]['patch'];
                if (change.kind === 'replace') {
                    const { enabled, ...trigger } = change.trigger;
                    patch = { trigger, enabled };
                } else {
                    patch = { enabled: change.kind === 'enable' };
                }
                receipt = await updateWorkflowTrigger({
                    automationId: set.automationId, expectedRevision: set.revision, triggerId: change.triggerId, patch,
                }, { ...options, previousSet: set });
            }
            set = receipt.set;
            appliedTriggerIds.push(receipt.triggerId ?? change.triggerId);
            pending = pending.slice(1);
            closeAppliedSetup(change);
            if (receipt.postWriteFailure) return { kind: 'postWriteFailure', set, appliedTriggerIds, failure: receipt.postWriteFailure } as const;
        }
        return { kind: 'saved', set } as const;
    } catch (error) {
        return { kind: 'writeFailed', set, appliedTriggerIds, error } as const;
    } finally {
        for (const change of pending) closeAppliedSetup(change);
    }
}
