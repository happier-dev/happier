import * as React from 'react';
import { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1, type HomeViewCheckBindingV1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { WorkflowMetricGranularityV1Schema } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowDefinition, deleteWorkflowDefinition, getWorkflowDefinition, updateWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { addWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { t } from '@/text';

import type { CheckLookStep, ViewCheckSource } from './viewCheck';

type HomeCheckIdentity = Readonly<{ automationId: string; triggerId: string }>;
type SavedWorkflow = Awaited<ReturnType<typeof getWorkflowDefinition>>;

/** The Workflow that looks into what a check of the Home told, as it was saved. */
export type HomeCheckLook = Readonly<{ saved: SavedWorkflow; step: CheckLookStep; machineId: string }>;
/** What a save makes of it: `step` null takes it away. */
export type HomeCheckLookEdit = Readonly<{
    stored: HomeCheckLook | null;
    step: CheckLookStep | null;
    name: string;
    machineId: string;
    source: Pick<HomeViewCheckBindingV1, 'viewRef' | 'granularity'>;
}>;

/** The Home has no Agent. What looks into its check is a saved Workflow whose trigger names that check. */
export function findHomeCheckLookSet(sets: readonly WorkflowTriggerSetV1[], check: HomeCheckIdentity): WorkflowTriggerSetV1 | undefined {
    return sets.find(set => set.triggers.some(trigger => trigger.kind === 'pluginEvent'
        && trigger.homeViewCheck?.automationId === check.automationId && trigger.homeViewCheck.triggerId === check.triggerId));
}

/** The numbers an Agent can read again for the Home; null for a View it can't read by finished days or hours. */
export function readHomeLookSource(source: ViewCheckSource): HomeCheckLookEdit['source'] | null {
    const granularity = WorkflowMetricGranularityV1Schema.safeParse(source.granularity);
    const { artifactId, revision } = source.viewRef;
    return granularity.success ? { viewRef: { artifactId, revision }, granularity: granularity.data } : null;
}

export const readHomeCheckLookEdit = ({ stored, step }: HomeCheckLookEdit) =>
    stored ? step === null ? 'remove' : sameStrictJsonValue(stored.step, step, { omitUndefinedObjectMembers: true }) ? null : 'change' : step && 'add';

const ACCOUNT_AUTOMATIONS = { scope: 'account_all' } as const;
type HomeCheckLookRead = Readonly<{ kind: 'loading' | 'closed' }> | Readonly<{ kind: 'ready'; look: HomeCheckLook | null }>;
const LOADING = { kind: 'loading' } as const;
const CLOSED = { kind: 'closed' } as const;
const NONE = { kind: 'ready', look: null } as const;

/** Reads it once for the window that changes the check. `closed`: it is there, but this window can't show it. */
export function useHomeCheckLook(check: HomeCheckIdentity | null, lifetime: ServerAccountScopeLifetime | null): HomeCheckLookRead {
    const { sets, status } = useWorkflowTriggerSets(check ? ACCOUNT_AUTOMATIONS : null, lifetime);
    const set = check ? findHomeCheckLookSet(sets, check) : undefined;
    const definitionId = set?.target?.kind === 'workflow' && parseWorkflowDefinitionRefV1(set.target.ref)?.kind === 'artifact' ? set.target.ref : null;
    const machineId = set?.project?.machineId ?? null;
    const [read, setRead] = React.useState<HomeCheckLookRead>(check ? LOADING : NONE);
    const settled = status === 'ready';
    React.useEffect(() => {
        if (!check || !lifetime?.isCurrent() || (!settled && status !== 'failed')) return;
        if (!set && settled) { setRead(NONE); return; }
        if (definitionId === null || machineId === null) { setRead(CLOSED); return; }
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        void getWorkflowDefinition({ definitionId, accountLifetime: lifetime, signal: controller.signal }).then(saved => {
            const step = saved.definition.blocks.find(block => block.kind === 'step');
            if (!controller.signal.aborted) setRead(step ? { kind: 'ready', look: { saved, step, machineId } } : CLOSED);
        }, () => { if (!controller.signal.aborted) setRead(CLOSED); });
        return () => { retirement.dispose(); controller.abort(); };
        // The set's own revision stands for everything read from it.
    }, [check?.automationId, check?.triggerId, lifetime, settled, status, set?.automationId, set?.revision, definitionId, machineId]);
    return read;
}

/** The check is saved first: only one that is on can start the Workflow. */
export async function saveHomeCheckLook(check: HomeCheckIdentity, edit: HomeCheckLookEdit, accountLifetime: ServerAccountScopeLifetime): Promise<void> {
    const { stored, step, source } = edit;
    const what = readHomeCheckLookEdit(edit);
    if (what === null) return;
    if (stored) {
        const { definitionId, revision, definition, metadata } = stored.saved;
        if (step === null) { await deleteWorkflowDefinition({ definitionId, confirmed: true, accountLifetime }); return; }
        await updateWorkflowDefinition({ definitionId, expectedRevision: revision, metadata, accountLifetime,
            definition: { ...definition, blocks: definition.blocks.map(block => block.id === stored.step.id ? { ...block, ...step } : block) } });
        return;
    }
    const { definitionId } = await createWorkflowDefinition({ accountLifetime, metadata: { title: `${edit.name}: ${t('viewChecks.lookInto')}` },
        definition: { version: 1, blocks: [step], homeViewCheck: { automationId: check.automationId, triggerId: check.triggerId, ...source } } });
    try {
        await addWorkflowTrigger({ workflow: definitionId, project: { machineId: edit.machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 },
            executionTarget: { kind: 'session' }, inputs: {}, trigger: { kind: 'pluginEvent', enabled: true, eventRef: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1,
                sourceSelectorId: randomUUID(), sourceContractVersion: 1, observationTransport: { kind: 'checkpointedPull' },
                homeViewCheck: { automationId: check.automationId, triggerId: check.triggerId, viewId: source.viewRef.artifactId, viewRevision: source.viewRef.revision.bodyVersion } } },
        { accountLifetime });
    } catch (error) {
        // Nothing would ever start it. One that can't be taken back stays in the library, where the person can delete it.
        await deleteWorkflowDefinition({ definitionId, confirmed: true, accountLifetime }).catch(() => undefined);
        throw error;
    }
}
