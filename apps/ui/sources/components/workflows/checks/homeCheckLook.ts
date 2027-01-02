import type { WorkflowRoleV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import { bindReviewedExperimentCommandsV1, readSavedExperimentCommandsV1 } from '@happier-dev/protocol/workflows/builtins/improveThroughExperiments';
import * as React from 'react';
import type { z } from 'zod';
import { AutomationTriggerIdSchema, AutomationTriggerReferenceV1Schema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1, type HomeViewCheckBindingV1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';
import { WorkflowProjectTargetV1Schema, type WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkflowDefinitionV1, WorkflowHomeMetricThresholdV1, WorkflowNestedLeafV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowResolvedInputsV1 } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { WorkflowMetricGranularityV1Schema } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { createWorkflowDefinition, deleteWorkflowDefinition, getWorkflowDefinition, updateWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { addWorkflowTrigger, listWorkflowTriggerSets, removeWorkflowTrigger, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { t } from '@/text';

import { findExperimentStarter } from '@/components/experiments/experimentStarter';

import type { NotificationSendTo } from '../triggers/sessionTriggerForm';
import { CHECK_LOOK_STEP_ID, readCheckSavedResponse, readCheckWorkflowInputs, readHomeCheckChannelDelivery, splitCheckLookStep,
    writeCheckSavedResponse, writeCheckWorkflowInputs, writeHomeCheckChannelDelivery,
    type CheckLookStep, type CheckOwnWorkflow, type CheckSavedResponse, type ViewCheckSource } from './viewCheck';

type HomeCheckIdentity = Readonly<z.input<typeof AutomationTriggerReferenceV1Schema>>;
type SavedWorkflow = Awaited<ReturnType<typeof getWorkflowDefinition>>;

export type HomeCheckImprove = Readonly<{ project: WorkflowProjectTargetV1; inputs: WorkflowResolvedInputsV1; roles?: readonly WorkflowRoleV1[] }>;

export function checkImproveRecipe() {
    const starter = findExperimentStarter();
    if (!starter) throw new WorkflowActionError({ rawCode: 'source_unavailable', message: 'source_unavailable' });
    return starter.definition;
}

export async function createCheckImproveCompanion(improve: HomeCheckImprove, accountLifetime: ServerAccountScopeLifetime) {
    const recipe = checkImproveRecipe();
    const { definition, inputs } = bindReviewedExperimentCommandsV1({ ...recipe, roles: improve.roles ?? recipe.roles }, improve.inputs);
    const { definitionId } = await createWorkflowDefinition({ accountLifetime, metadata: { title: t('experiments.improve') }, definition });
    return { definitionId, inputs };
}

export async function readCheckImproveCompanion(improve: HomeCheckImprove, definitionId: string, accountLifetime: ServerAccountScopeLifetime): Promise<HomeCheckImprove> {
    const { definition } = await getWorkflowDefinition({ definitionId, accountLifetime });
    return { ...improve, roles: definition.roles, inputs: { ...improve.inputs, ...readSavedExperimentCommandsV1(definition) } };
}

type HomeCheckOwnWorkflow = Readonly<{ ownWorkflow?: CheckOwnWorkflow; savedResponse?: CheckSavedResponse; homeThreshold?: WorkflowHomeMetricThresholdV1;
    sendTo?: readonly NotificationSendTo[] }>;

/** The Workflow that looks into what a check of the Home told, as it was saved. */
export type HomeCheckLook = Readonly<{ saved: SavedWorkflow; step: CheckLookStep | null; machineId: string; set: WorkflowTriggerSetV1; improve?: HomeCheckImprove }> & HomeCheckOwnWorkflow;
/** Whether something runs after a crossing, or only the message to further places goes out. Known once the Workflow was read. */
export const readHomeCheckHolds = (look: HomeCheckLook) => look.step || look.improve || look.ownWorkflow || look.savedResponse ? 'response' as const : 'message' as const;

/** What a save makes of it, including any channels that need the companion. */
export type HomeCheckLookEdit = Readonly<{
    stored: HomeCheckLook | null;
    step: CheckLookStep | null;
    name: string;
    machineId: string;
    source: Pick<HomeViewCheckBindingV1, 'viewRef' | 'granularity'>;
    improve?: HomeCheckImprove;
}> & HomeCheckOwnWorkflow;

function findHomeCheckLookTrigger(set: WorkflowTriggerSetV1, check: HomeCheckIdentity) {
    return set.triggers.find(trigger => trigger.kind === 'pluginEvent'
        && trigger.homeViewCheck?.automationId === check.automationId && trigger.homeViewCheck.triggerId === check.triggerId);
}

/** The Home has no Agent. What looks into its check is a saved Workflow whose trigger names that check. */
export function findHomeCheckLookCompanion(sets: readonly WorkflowTriggerSetV1[], check: HomeCheckIdentity) {
    for (const set of sets) {
        const trigger = findHomeCheckLookTrigger(set, check);
        if (trigger?.kind === 'pluginEvent' && trigger.homeViewCheck) {
            return { set, triggerId: trigger.id, sourceSelectorId: trigger.sourceSelectorId, source: trigger.homeViewCheck };
        }
    }
}

export function findHomeCheckLookSet(sets: readonly WorkflowTriggerSetV1[], check: HomeCheckIdentity): WorkflowTriggerSetV1 | undefined {
    return findHomeCheckLookCompanion(sets, check)?.set;
}

function readHomeCheckLookTarget(set: WorkflowTriggerSetV1 | undefined) {
    const definitionId = set?.target?.kind === 'workflow' && parseWorkflowDefinitionRefV1(set.target.ref)?.kind === 'artifact' ? set.target.ref : null;
    return { definitionId, machineId: set?.project?.machineId ?? null };
}

/** The numbers an Agent can read again for the Home; null for a View it can't read by finished days or hours. */
export function readHomeLookSource(source: ViewCheckSource): HomeCheckLookEdit['source'] | null {
    const granularity = WorkflowMetricGranularityV1Schema.safeParse(source.granularity);
    const { artifactId, revision } = source.viewRef;
    return granularity.success ? { viewRef: { artifactId, revision }, granularity: granularity.data } : null;
}

export const readHomeCheckLookEdit = (edit: HomeCheckLookEdit) => {
    const { stored, step, improve, ownWorkflow, savedResponse, homeThreshold, sendTo } = edit;
    if (!step && !improve && !ownWorkflow && !savedResponse && !sendTo?.length) return stored ? 'remove' : null;
    if (!stored) return 'add';
    // An experiment's computer stands in its own project.
    if (!improve && stored.machineId !== edit.machineId) return 'change';
    return sameStrictJsonValue({ step: stored.step, improve: stored.improve, ownWorkflow: stored.ownWorkflow, savedResponse: stored.savedResponse,
        homeThreshold: stored.homeThreshold, sendTo: stored.sendTo, source: stored.saved.definition.homeViewCheck?.viewRef },
        { step, improve, ownWorkflow, savedResponse, homeThreshold, sendTo, source: edit.source.viewRef }, { omitUndefinedObjectMembers: true })
        ? null : 'change';
};

const ACCOUNT_AUTOMATIONS = { scope: 'account_all' } as const;
type HomeCheckLookRead = Readonly<{ kind: 'loading' | 'closed' }> | Readonly<{ kind: 'ready'; look: HomeCheckLook | null }>;
const LOADING = { kind: 'loading' } as const;
const CLOSED = { kind: 'closed' } as const;
const NONE = { kind: 'ready', look: null } as const;

/** Reads it once for the window that changes the check. `closed`: it is there, but this window can't show it. */
export function useHomeCheckLook(
    check: HomeCheckIdentity | null, lifetime: ServerAccountScopeLifetime | null,
    related?: Pick<ReturnType<typeof useWorkflowTriggerSets>, 'sets' | 'status'>,
): HomeCheckLookRead {
    const account = useWorkflowTriggerSets(check && !related ? { homeViewCheckSource: AutomationTriggerReferenceV1Schema.parse(check) } : null, lifetime);
    const { sets, status } = related ?? account;
    const set = check ? findHomeCheckLookSet(sets, check) : undefined;
    const { definitionId, machineId } = readHomeCheckLookTarget(set);
    const project = set?.project;
    const [read, setRead] = React.useState<HomeCheckLookRead>(check ? LOADING : NONE);
    const settled = status === 'ready';
    React.useEffect(() => {
        if (!check || !lifetime?.isCurrent() || (!settled && status !== 'failed')) return;
        if (!set && settled) { setRead(NONE); return; }
        if (!set || definitionId === null || machineId === null) { setRead(CLOSED); return; }
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        void getWorkflowDefinition({ definitionId, accountLifetime: lifetime, signal: controller.signal }).then(saved => {
            const experiment = saved.definition.starterOrigin === IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN;
            const nested = saved.definition.blocks.find((block): block is WorkflowNestedLeafV1 =>
                block.id === CHECK_LOOK_STEP_ID && block.kind === 'workflow');
            const reply = saved.definition.blocks.find(block => block.id === CHECK_LOOK_STEP_ID
                && (block.kind === 'step' || block.kind === 'action'));
            const reaction = nested?.metricReaction ?? (reply?.kind === 'step' || reply?.kind === 'action' ? reply.metricReaction : undefined);
            const bound = reaction && 'homeThreshold' in reaction ? reaction : undefined;
            const selected = bound && nested ? readCheckWorkflowInputs(nested) : undefined;
            const ownWorkflow = selected && bound?.crossingInputs ? { ...selected, crossingInputs: bound.crossingInputs } : undefined;
            const savedResponse = bound && (reply?.kind === 'step' || reply?.kind === 'action') ? readCheckSavedResponse(reply) : undefined;
            const delivery = saved.definition.blocks.map(readHomeCheckChannelDelivery).find(Boolean);
            const step = experiment || bound ? null : saved.definition.blocks.find(block => block.kind === 'step') ?? null;
            const inputs = set.context?.inputs;
            const checkout = WorkflowProjectTargetV1Schema.safeParse(project);
            const improve = experiment && inputs && checkout.success
                ? { project: checkout.data, roles: saved.definition.roles, inputs: { ...inputs, ...readSavedExperimentCommandsV1(saved.definition) } } : undefined;
            if (!controller.signal.aborted) setRead(step || improve || ownWorkflow || savedResponse || delivery
                ? { kind: 'ready', look: { saved, step, machineId, set, ...delivery, ...(improve ? { improve } : {}),
                    ...(ownWorkflow ? { ownWorkflow } : {}), ...(savedResponse ? { savedResponse } : {}),
                    ...(bound ? { homeThreshold: bound.homeThreshold } : {}) } } : CLOSED);
        }, () => { if (!controller.signal.aborted) setRead(CLOSED); });
        return () => { retirement.dispose(); controller.abort(); };
        // The set's own revision stands for everything read from it.
    }, [check?.automationId, check?.triggerId, lifetime, settled, status, set?.automationId, set?.revision, definitionId, machineId]);
    return read;
}

/** Deleting a Workflow takes every trigger on it. One the person gave a trigger of their own, or whose triggers can't be read, stays in the library. */
async function removeHomeCheckLook(set: WorkflowTriggerSetV1, trigger: WorkflowTriggerSetV1['triggers'][number] | undefined,
    { definitionId, title }: Readonly<{ definitionId: string; title?: string }>, accountLifetime: ServerAccountScopeLifetime): Promise<void> {
    if (trigger) await removeWorkflowTrigger({ automationId: set.automationId, triggerId: trigger.id, expectedRevision: trigger.revision },
        { accountLifetime, confirmed: true });
    await deleteUnusedCheckCompanion(definitionId, accountLifetime, title);
}

/** A trigger of the person's own keeps its Workflow. If the triggers can't be read, keep it too. */
export async function deleteUnusedCheckCompanion(definitionId: string, accountLifetime: ServerAccountScopeLifetime, title?: string): Promise<boolean> {
    const sets = await listWorkflowTriggerSets(ACCOUNT_AUTOMATIONS, { accountLifetime }).catch(() => null);
    if (!sets || sets.some(set => set.triggers.length > 0 && readHomeCheckLookTarget(set).definitionId === definitionId)) return false;
    try {
        await deleteWorkflowDefinition({ definitionId, title, confirmed: true, accountLifetime });
        return true;
    } catch (error) {
        warnHomeCheckLookKept(definitionId, error, accountLifetime);
        return false;
    }
}

function warnHomeCheckLookKept(definitionId: string, error: unknown, accountLifetime: ServerAccountScopeLifetime): void {
    if (!accountLifetime.isCurrent()) return;
    const problem = resolveWorkflowProblemPresentation(error);
    publishPresentationNotice({ key: `workflow-definition-follow-up:${definitionId}`, severity: 'warning',
        message: problem.message, ...(problem.code === null ? {} : { code: problem.code }) });
}

function bindHomeCheckLook(check: HomeCheckIdentity, source: HomeCheckLookEdit['source']): HomeViewCheckBindingV1 {
    return { ...check, triggerId: AutomationTriggerIdSchema.parse(check.triggerId), viewRef: source.viewRef, granularity: source.granularity };
}

/** The check is saved first: only one that is on can start the Workflow. */
export async function saveHomeCheckLook(check: HomeCheckIdentity, edit: HomeCheckLookEdit, accountLifetime: ServerAccountScopeLifetime): Promise<void> {
    const { stored, step, source, improve, ownWorkflow, savedResponse, homeThreshold } = edit;
    const trigger = stored && findHomeCheckLookTrigger(stored.set, check);
    const locator = trigger?.kind === 'pluginEvent' ? trigger.homeViewCheck : undefined;
    const viewChanged = locator !== undefined && (locator.viewId !== source.viewRef.artifactId
        || locator.viewRevision !== source.viewRef.revision.bodyVersion);
    if (!viewChanged && readHomeCheckLookEdit(edit) === null) return;
    if (!step && !improve && !ownWorkflow && !savedResponse) {
        if (!edit.sendTo?.length) {
            if (stored) await removeHomeCheckLook(stored.set, trigger ?? undefined, stored.saved, accountLifetime);
            return;
        }
    }
    const binding = bindHomeCheckLook(check, source);
    const recipe = improve ? checkImproveRecipe() : undefined;
    const prepared = improve && recipe ? bindReviewedExperimentCommandsV1({ ...recipe, roles: improve.roles ?? recipe.roles }, improve.inputs) : undefined;
    if ((ownWorkflow || savedResponse || edit.sendTo?.length) && !homeThreshold) throw new WorkflowActionError({ rawCode: 'source_unavailable', message: 'source_unavailable' });
    const nested: WorkflowNestedLeafV1 | undefined = ownWorkflow && homeThreshold ? {
        kind: 'workflow', id: CHECK_LOOK_STEP_ID, ...writeCheckWorkflowInputs(ownWorkflow),
        metricReaction: { name: edit.name, homeThreshold, crossingInputs: ownWorkflow.crossingInputs },
    } : undefined;
    const blocks = stored && !stored.improve ? stored.saved.definition.blocks : [];
    const owned = blocks.find(block => block.id === CHECK_LOOK_STEP_ID);
    const response = savedResponse && homeThreshold ? writeCheckSavedResponse(savedResponse, { name: edit.name, homeThreshold }) : undefined;
    const followup = nested ?? response ?? (step && owned?.kind === 'step' && !owned.promptArtifactId ? { ...splitCheckLookStep(owned).checkFields, ...step } : step);
    const existing = stored && !stored.improve ? stored.saved.definition : { version: 1 as const, inputs: [], defaults: {} };
    const otherBlocks = (prepared?.definition.blocks ?? blocks).flatMap(block => {
        if (readHomeCheckChannelDelivery(block)) return [];
        return block === owned ? (followup ? [followup] : []) : [block];
    });
    if (followup && !owned && !prepared) otherBlocks.push(followup);
    const notice = homeThreshold && edit.sendTo?.length
        ? writeHomeCheckChannelDelivery(edit.name, edit.sendTo, homeThreshold, otherBlocks.length > 0) : undefined;
    const definition = { ...(prepared?.definition ?? existing), homeViewCheck: binding,
        blocks: notice ? [notice, ...otherBlocks] : otherBlocks };
    const fixed = improve && prepared ? { project: improve.project, inputs: prepared.inputs } : undefined;
    const metadata = stored?.saved.metadata ?? { title: followup || prepared ? `${edit.name}: ${t('viewChecks.lookInto')}` : edit.name };
    if (!stored) {
        await createHomeCheckLook(check, { definition, metadata, source, machineId: edit.machineId, enabled: true, improve: fixed }, accountLifetime);
        return;
    }
    const { saved, set } = stored;
    if (viewChanged || (!stored.improve && !improve)) {
        await updateWorkflowDefinition({ definitionId: saved.definitionId, expectedRevision: saved.revision, metadata, accountLifetime, definition });
        const rebound = viewChanged && trigger?.kind === 'pluginEvent' && trigger.sourceSelectorId
            ? { triggerId: trigger.id, trigger: homeCheckLookResponseTrigger(check, source, trigger.sourceSelectorId) } : undefined;
        const moved = stored.machineId !== edit.machineId;
        const replaced = improve !== undefined || stored.improve !== undefined;
        if (rebound || moved) {
            await updateWorkflowTrigger({ automationId: set.automationId, ...(rebound ? { triggerId: rebound.triggerId } : {}), expectedRevision: set.revision,
                patch: {
                    ...(rebound ? { trigger: rebound.trigger } : {}),
                    ...(moved || replaced ? { project: fixed?.project ?? { machineId: edit.machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 } } : {}),
                    ...(replaced ? { inputs: fixed?.inputs ?? {} } : {}),
                } },
                { accountLifetime, previousSet: set });
        }
        return;
    }
    const sameRecipe = stored.improve && prepared && sameStrictJsonValue(saved.definition.homeViewCheck, binding)
        && sameStrictJsonValue(saved.definition.roles ?? [], prepared.definition.roles ?? [])
        && sameStrictJsonValue(readSavedExperimentCommandsV1(saved.definition), readSavedExperimentCommandsV1(prepared.definition));
    if (sameRecipe) {
        if (!sameStrictJsonValue(stored.sendTo, edit.sendTo) || !sameStrictJsonValue(stored.homeThreshold, homeThreshold)) {
            await updateWorkflowDefinition({ definitionId: saved.definitionId, expectedRevision: saved.revision, metadata, accountLifetime, definition });
        }
        await updateWorkflowTrigger({ automationId: set.automationId, expectedRevision: set.revision,
            patch: { project: improve?.project, inputs: fixed?.inputs ?? {} } }, { accountLifetime, previousSet: set });
        return;
    }
    // A trigger keeps its Workflow, so another Workflow gets a trigger of its own before the old one goes.
    await createHomeCheckLook(check, { definition, metadata, source, machineId: edit.machineId,
        enabled: set.enabled && trigger?.enabled !== false, improve: fixed }, accountLifetime);
    await removeHomeCheckLook(set, trigger ?? undefined, saved, accountLifetime);
}

/** Capture the saved Workflow before removing its source, so Undo can bind it to the new check. */
export async function prepareHomeCheckLookRemoval(check: HomeCheckIdentity, accountLifetime: ServerAccountScopeLifetime) {
    const sets = await listWorkflowTriggerSets({ homeViewCheckSource: check }, { accountLifetime });
    const set = findHomeCheckLookSet(sets, check);
    if (!set) return undefined;
    const trigger = findHomeCheckLookTrigger(set, check);
    const { definitionId, machineId } = readHomeCheckLookTarget(set);
    if (!trigger || !definitionId || !machineId) {
        throw new WorkflowActionError({ rawCode: 'source_unavailable', message: 'source_unavailable' });
    }
    const { definition, metadata } = await getWorkflowDefinition({ definitionId, accountLifetime });
    const source = definition.homeViewCheck;
    const inputs = set.context?.inputs;
    const checkout = WorkflowProjectTargetV1Schema.safeParse(set.project);
    const improve = definition.starterOrigin === IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN && inputs && checkout.success
        ? { project: checkout.data, inputs } : undefined;
    if (!source) throw new WorkflowActionError({ rawCode: 'source_unavailable', message: 'source_unavailable' });
    return {
        remove: () => removeHomeCheckLook(set, trigger, { definitionId, title: metadata.title }, accountLifetime)
            .catch(error => warnHomeCheckLookKept(definitionId, error, accountLifetime)),
        restore: (restored: HomeCheckIdentity) => createHomeCheckLook(restored, {
            definition: { ...definition, homeViewCheck: bindHomeCheckLook(restored, source) },
            metadata, source, machineId, enabled: set.enabled && trigger.enabled, ...(improve ? { improve: { ...improve, inputs: set.context?.inputs ?? {} } } : {}),
        }, accountLifetime),
    };
}

type HomeCheckLookArming = Pick<HomeCheckLookEdit, 'source' | 'machineId' | 'improve'> & Readonly<{ enabled: boolean }>;

async function createHomeCheckLook(check: HomeCheckIdentity, look: Pick<SavedWorkflow, 'metadata'> & HomeCheckLookArming & Readonly<{ definition: WorkflowDefinitionV1 }>,
    accountLifetime: ServerAccountScopeLifetime): Promise<void> {
    const { definition, metadata } = look;
    const { definitionId } = await createWorkflowDefinition({ accountLifetime, metadata, definition });
    try {
        await addHomeCheckLookTrigger(check, definitionId, look, accountLifetime);
    } catch (error) {
        // Nothing would ever start it. One that can't be taken back stays in the library, where the person can delete it.
        await deleteWorkflowDefinition({ definitionId, confirmed: true, accountLifetime }).catch(() => undefined);
        throw error;
    }
}

function homeCheckLookResponseTrigger(check: HomeCheckIdentity, source: HomeCheckLookEdit['source'], sourceSelectorId: string) {
    return { kind: 'pluginEvent', eventRef: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1,
        sourceSelectorId, sourceContractVersion: 1, observationTransport: { kind: 'checkpointedPull' },
        homeViewCheck: { automationId: check.automationId, triggerId: check.triggerId,
            viewId: source.viewRef.artifactId, viewRevision: source.viewRef.revision.bodyVersion } } as const;
}

async function addHomeCheckLookTrigger(check: HomeCheckIdentity, definitionId: string, look: HomeCheckLookArming,
    accountLifetime: ServerAccountScopeLifetime): Promise<void> {
    const { source, machineId, enabled, improve } = look;
    await addWorkflowTrigger({ workflow: definitionId, project: improve?.project ?? { machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 },
        executionTarget: { kind: 'session' }, inputs: improve?.inputs ?? {},
        trigger: { ...homeCheckLookResponseTrigger(check, source, randomUUID()), enabled } },
    { accountLifetime });
}
