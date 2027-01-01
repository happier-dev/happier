import { prepareManagedMachineSetupApplyInput, readRetainedManagedOpaqueSetupSourcesV1 } from '@happier-dev/cli-common/machines/managed';
import {
    deriveMachineSetupAppChildrenV1, machineSetupSourceApplyOriginKeyV1, MachineSetupPlanResultV1Schema,
    type MachineSetupAppChildV1, type MachineSetupPlanInputV1, type MachineSetupPlanResultV1, type MachineSetupPlanUnavailableTargetV1,
    type MachineSetupSourceApplyV1, type MachineSetupSourceApplyEntryV1,
} from '@happier-dev/protocol/machines/managed/actionsV1';
import { mergeMachineSetupsV1, type MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import { machineSetupSourceOriginKeyV1, type MachineSetupSourceEntryV1, type MachineSetupSourceV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { prepareMachineSetupSourcesApplyInput, type MachineSetupAdmittedApply, type MachineSetupPreparedApply, type MachineSetupReviewTarget } from './machineSetupReview';
import { readMachineSetupSoftwareCurrentPlan } from './machineSetupSoftware';
import { machineSetupPresetApplySource, machineSetupPresetSource, type MachineSetupPresetInput } from './machineSetupPresetChoices';

import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storage';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { createMachinePresetCollectionClient } from '@/sync/ops/machines/machinePresetCollectionClient';

export type { MachineSetupPresetInput } from './machineSetupPresetChoices';

/** Attaching a selected source replaces its own copy, as preset Use does, and retains every other origin. */
function attachMachineSetupSource(sources: MachineSetupSourceApplyV1, proposed: MachineSetupSourceApplyEntryV1): MachineSetupSourceApplyV1 {
    const origin = machineSetupSourceApplyOriginKeyV1(proposed);
    const index = sources.findIndex(source => machineSetupSourceApplyOriginKeyV1(source) === origin);
    if (index >= 0) return sources.map((source, sourceIndex) => sourceIndex === index ? proposed : source);
    const attached = [...sources];
    attached.splice(attached.findIndex(source => source.kind === 'direct'), 0, proposed);
    return attached;
}

function attachOpenedMachineSetupSource(sources: MachineSetupSourceV1, proposed: MachineSetupSourceEntryV1): MachineSetupSourceV1 {
    const origin = machineSetupSourceOriginKeyV1(proposed);
    const index = sources.findIndex(source => machineSetupSourceOriginKeyV1(source) === origin);
    if (index >= 0) return sources.map((source, sourceIndex) => sourceIndex === index ? proposed : source);
    const attached = [...sources];
    attached.splice(attached.findIndex(source => source.kind === 'direct'), 0, proposed);
    return attached;
}

function derivePresetPlanAppChildren(params: Readonly<{
    homeId: string;
    machineId: string;
    plan: MachineSetupPlanResultV1;
    openedPreset: MachineSetupSourceEntryV1;
    context: ActionExecutorContext;
    installationId?: string;
}>): MachineSetupAppChildV1[] | undefined {
    const state = storage.getState();
    const machine = typeof params.context.serverId === 'string'
        ? resolveServerScopedMachine(state, params.context.serverId, params.machineId)
        : state.machines[params.machineId];
    const retained = machine?.metadata?.setup?.sources
        ? readRetainedManagedOpaqueSetupSourcesV1(params.plan.sources, machine.metadata.setup.sources)
        : undefined;
    const openedCurrent: MachineSetupSourceV1 = [];
    for (const source of params.plan.sources) {
        if (source.kind !== 'accountPresetOpaque') {
            openedCurrent.push(source);
            continue;
        }
        const local = retained?.get(machineSetupSourceApplyOriginKeyV1(source));
        if (!local) return undefined;
        openedCurrent.push(local);
    }
    const openedProposed = attachOpenedMachineSetupSource(openedCurrent, params.openedPreset);
    const installationId = params.installationId ?? machine?.installationId ?? undefined;
    const accountId = typeof params.context.expectedAccountId === 'string'
        ? params.context.expectedAccountId : undefined;
    const derived = deriveMachineSetupAppChildrenV1({
        homeId: params.homeId,
        machineId: params.machineId,
        desiredRevision: params.plan.desiredRevision,
        currentSources: openedCurrent,
        sources: openedProposed,
        ...(installationId ? { installationId } : {}),
        ...(accountId ? { accountId } : {}),
    });
    return derived.complete && derived.appChildren.length > 0 ? derived.appChildren : undefined;
}

async function readMachineSetupApplyBaseline(params: Readonly<{
    executeAction: ReturnType<typeof createDefaultActionExecutor>['execute'];
    context: ActionExecutorContext;
    homeId: string;
    machineId: string;
    currentPlan?: MachineSetupPlanResultV1;
}>, current: () => boolean): Promise<MachineSetupPlanResultV1 | ActionExecuteFailure> {
    const fail = (code: string): ActionExecuteFailure => ({ ok: false, errorCode: code, error: code });
    if (!current()) return fail('continuation_retired');
    if (params.currentPlan) return params.currentPlan;
    const response = await params.executeAction('machines.setup.plan', {
        homeId: params.homeId, machineId: params.machineId,
    }, params.context);
    if (!current()) return fail('continuation_retired');
    if (!response.ok) return response;
    const outcome = classifyHomeActionOutcome(response);
    if (outcome.kind !== 'completed') return fail('approval_required');
    const parsed = MachineSetupPlanResultV1Schema.safeParse(outcome.result);
    return parsed.success ? parsed.data : fail('managed_response_invalid');
}

type MachineSetupApplyRequest = Readonly<{
    executeAction: ReturnType<typeof createDefaultActionExecutor>['execute'];
    context: ActionExecutorContext;
    homeId: string;
    machineId: string;
    selectedMachineId?: string;
    isCurrent: () => boolean;
}>;

type MachineSetupPresetTarget = Readonly<{
    machineId: string;
    currentPlan?: MachineSetupPlanResultV1;
    installationId?: string;
    appChildren?: MachineSetupAppChildV1[];
    removeItemKeys?: string[];
}>;

type MachineSetupPresetReviewTarget = Pick<MachineSetupPresetTarget, 'machineId' | 'removeItemKeys'>;
type MachineSetupPresetReviewRequest = MachineSetupApplyRequest & Readonly<{
    preset: MachineSetupPresetInput;
}> & (
    (MachineSetupPresetTarget & { targets?: never }) |
    { targets: readonly MachineSetupPresetReviewTarget[] }
);
type MachineSetupPresetRetryContext = Pick<MachineSetupApplyRequest, 'context' | 'isCurrent'>;
export type MachineSetupAdmittedPresetApply = MachineSetupAdmittedApply & Readonly<{
    requestedTargets?: readonly MachineSetupPresetReviewTarget[];
    retryTarget?: (machineId: string, request: MachineSetupPresetRetryContext, phase: 'beforeApply' | 'afterApply') =>
        Promise<MachineSetupAdmittedPresetApply | ActionExecuteFailure>;
}>;

/** Reviews the retained one-off on the enrolled installation and carries that same continuation into Apply. */
export async function prepareManagedOneOffSetupRetry(params: Readonly<{
    executeAction: ReturnType<typeof createDefaultActionExecutor>['execute'];
    context: ActionExecutorContext;
    machine: Pick<ManagedMachineReadSnapshotV1, 'homeId' | 'id' | 'enrolledMachineId' | 'creationRequestId' | 'intentRevision'>;
    isCurrent(): boolean;
}>) {
    const { machine } = params;
    if (!machine.enrolledMachineId || !machine.creationRequestId) {
        return { ok: false as const, error: 'setup_recovery_unavailable', errorCode: 'setup_recovery_unavailable' };
    }
    const context: ActionExecutorContext = { ...params.context, invocationServices: { ...params.context.invocationServices,
        managedContinuation: { managedId: machine.id, creationRequestId: machine.creationRequestId, expectedIntentRevision: machine.intentRevision },
    } };
    const input = await prepareManagedMachineSetupApplyInput({
        target: { homeId: machine.homeId, machineId: machine.enrolledMachineId }, creation: { oneOff: true },
        readPlan: async plan => {
            const result = await params.executeAction('machines.setup.plan', plan, context);
            if (!params.isCurrent()) return { ok: false, errorCode: 'continuation_retired', error: 'continuation_retired' };
            const outcome = classifyHomeActionOutcome(result);
            if (outcome.kind === 'completed') return { ok: true, result: outcome.result };
            return result.ok ? { ok: false, errorCode: 'approval_required', error: 'approval_required' } : result;
        },
    });
    return 'ok' in input ? input : { ok: true as const, input, context };
}

/** Review the preset once, then replace its source copy in each exact target's plan. */
export async function prepareMachineSetupPresetApplyInput(params: MachineSetupPresetReviewRequest & Readonly<{
    draft?: MachineSetupV1;
    onRecipeInputsReviewed?: (setup: MachineSetupV1) => void;
}>): Promise<MachineSetupAdmittedPresetApply | ActionExecuteFailure | null> {
    const current = () => params.isCurrent() && !params.context.signal?.aborted;
    if (!current()) return { ok: false, errorCode: 'continuation_retired', error: 'continuation_retired' };
    if (!params.preset.setup) return { ok: false, errorCode: 'managed_response_invalid', error: 'managed_response_invalid' };
    const { reviewMachineSetupRecipeInputs } = await import('./MachineSetupRecipeInputs');
    const setup = await reviewMachineSetupRecipeInputs({ setup: params.draft ?? params.preset.setup,
        context: params.context, isCurrent: current });
    if (!setup) return null;
    params.onRecipeInputsReviewed?.(setup);
    return planReviewedMachineSetupPreset(params, setup, params.targets);
}

async function planReviewedMachineSetupPreset(
    params: MachineSetupPresetReviewRequest,
    setup: MachineSetupV1,
    requestedTargets: readonly MachineSetupPresetReviewTarget[] | undefined,
    retry?: NonNullable<Parameters<typeof prepareMachineSetupSourcesApplyInput>[0]['retry']>,
): Promise<MachineSetupAdmittedPresetApply | ActionExecuteFailure> {
    const fail = (code: string): ActionExecuteFailure => ({ ok: false, errorCode: code, error: code });
    const current = () => params.isCurrent() && !params.context.signal?.aborted;
    if (!current()) return fail('continuation_retired');
    const baselines: Array<{ target: MachineSetupPresetTarget; plan: MachineSetupPlanResultV1 }> = [];
    const unavailableTargets: MachineSetupPlanUnavailableTargetV1[] = [];
    if (params.targets) {
        const observed = await readMachineSetupSoftwareCurrentPlan({ ...params,
            targets: params.targets.map(({ machineId }) => ({ homeId: params.homeId, machineId })),
        });
        if (!observed.ok) return observed;
        for (const target of params.targets) {
            const row = observed.plan.targets.find(row => row.homeId === params.homeId && row.machineId === target.machineId);
            if (!row) return fail('managed_response_invalid');
            if ('status' in row) unavailableTargets.push(row);
            else baselines.push({ target, plan: row.plan });
        }
    } else {
        const plan = await readMachineSetupApplyBaseline(params, current);
        if ('errorCode' in plan) return plan;
        baselines.push({ target: params, plan });
    }
    let presetContentOverride;
    if (baselines.length > 0 && !('kind' in params.preset) && !sameStrictJsonValue(params.preset.setup, setup)) {
        const { serverId, expectedAccountId } = params.context;
        if (typeof serverId !== 'string' || typeof expectedAccountId !== 'string' || !params.preset.recipientProjection) return fail('content_unavailable');
        const override = await createMachinePresetCollectionClient({ serverId, accountId: expectedAccountId }, params.homeId)
            .prepareSetupOverride({ ...params.preset, recipientProjection: params.preset.recipientProjection }, setup, params.context.signal);
        if (!current()) return fail('continuation_retired');
        if (override.kind === 'failed') return fail(override.code);
        presetContentOverride = override.kind === 'ready' ? override.override : undefined;
    }
    const proposed = machineSetupPresetApplySource({ ...params.preset, setup }, presetContentOverride);
    const openedPreset = machineSetupPresetSource({ ...params.preset, setup });
    const targets = baselines.map(({ target, plan }): MachineSetupReviewTarget => {
        const appChildren = target.appChildren ?? derivePresetPlanAppChildren({
            homeId: params.homeId, machineId: target.machineId, plan, openedPreset, context: params.context,
            ...(target.installationId === undefined ? {} : { installationId: target.installationId }),
        });
        return { homeId: params.homeId, machineId: target.machineId,
            sources: attachMachineSetupSource(plan.sources, proposed), current: plan, desiredRevision: plan.desiredRevision,
            ...('kind' in params.preset ? {} : { preset: { id: params.preset.id, revision: params.preset.revision,
                ...(params.preset.name ? { name: params.preset.name } : {}) } }),
            ...(target.removeItemKeys === undefined ? {} : { removeItemKeys: target.removeItemKeys }),
            ...(appChildren === undefined ? {} : { appChildren }) };
    });
    const combined = params.targets !== undefined || ('appChildren' in params && params.appChildren !== undefined)
        || params.selectedMachineId !== undefined;
    const prepared = await prepareMachineSetupSourcesApplyInput({ executeAction: params.executeAction, context: params.context,
        homeId: params.homeId, machineId: params.machineId, selectedMachineId: params.selectedMachineId,
        combined, isCurrent: current, targets, unavailableTargets, ...(retry ? { retry } : {}) });
    if (!prepared.ok || !requestedTargets) return prepared;
    const { unavailableTargets: leftOut } = prepared;
    if (!leftOut?.length) return { ...prepared, requestedTargets };
    return { ...prepared, requestedTargets, retryTarget: async (machineId, request, phase) => {
        const target = requestedTargets.find(target => target.machineId === machineId);
        if (!target || !leftOut.some(target => target.machineId === machineId)) return fail('invalid_parameters');
        // Keep the host and exact reviewed inputs. Already submitted operands belong to their accepted operation.
        return planReviewedMachineSetupPreset({
            ...params, ...request, machineId: prepared.input.machineId, selectedMachineId: prepared.input.machineId,
            targets: [target],
        }, setup, requestedTargets, {
            ...(phase === 'beforeApply' ? { retained: prepared } : {}),
            unavailableTargets: leftOut,
            machineId,
            targetOrder: requestedTargets.map(target => target.machineId),
        });
    } };
}

/** Prerequisite recipes join the Machine's existing sources in the same reviewed effects Plan. */
export async function prepareMachineSetupSourcesAdditionApplyInput(params: MachineSetupApplyRequest & MachineSetupPresetTarget & Readonly<{
    sources: MachineSetupSourceApplyV1;
    candidatePreset?: MachineSetupPlanInputV1['candidatePreset'];
}>): Promise<MachineSetupPreparedApply | null> {
    const current = () => params.isCurrent() && !params.context.signal?.aborted;
    const reviewedSources: MachineSetupSourceApplyV1 = [];
    for (const source of params.sources) {
        if (source.kind !== 'direct') {
            reviewedSources.push(source);
            continue;
        }
        const { reviewMachineSetupRecipeInputs } = await import('./MachineSetupRecipeInputs');
        const setup = await reviewMachineSetupRecipeInputs({ setup: source.setup, context: params.context, isCurrent: current });
        if (!setup) return null;
        reviewedSources.push({ ...source, setup });
    }
    const plan = await readMachineSetupApplyBaseline(params, current);
    if ('errorCode' in plan) return plan;
    let sources = plan.sources;
    for (const addition of params.candidatePreset === undefined ? reviewedSources : []) {
        if (addition.kind !== 'direct') {
            sources = attachMachineSetupSource(sources, addition);
            continue;
        }
        const direct = sources.find(source => source.kind === 'direct')!;
        if (sameStrictJsonValue(direct.setup, addition.setup)) continue;
        const merged = mergeMachineSetupsV1([direct.setup, addition.setup]);
        if (!merged.ok) return merged;
        sources = attachMachineSetupSource(sources, { kind: 'direct', setup: merged.setup });
    }
    return prepareMachineSetupSourcesApplyInput({ executeAction: params.executeAction, context: params.context,
        homeId: params.homeId, machineId: params.machineId, selectedMachineId: params.selectedMachineId,
        combined: params.appChildren !== undefined || params.selectedMachineId !== undefined, isCurrent: current,
        targets: [{ homeId: params.homeId, machineId: params.machineId, sources, current: plan, desiredRevision: plan.desiredRevision,
            ...(params.candidatePreset === undefined ? {} : { candidatePreset: params.candidatePreset }),
            ...(params.removeItemKeys === undefined ? {} : { removeItemKeys: params.removeItemKeys }),
            ...(params.appChildren === undefined ? {} : { appChildren: params.appChildren }) }] });
}
