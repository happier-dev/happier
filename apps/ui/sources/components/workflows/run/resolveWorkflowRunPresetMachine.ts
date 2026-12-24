import { deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, type WorkflowPoolPlacementV1, type WorkflowProjectTargetV1, type WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { randomUUID } from '@/platform/randomUUID';
import { MachinePoolActionError } from '@/sync/api/machines/machinePoolActions';
import { ManagedMachineReadError, readManagedMachineCreation, runManagedMachineCreation, settleEarlierManagedCreation } from '@/components/settings/machines/managed/managedMachineCreation';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { createManagedMachineSelectionDraft, managedMachinePresetOrigin, type ManagedMachineAcquisitionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { MachinePoolActionRefusedError, resolveMachinePool } from '@/sync/ops/machinePools';
import { createMachinePresetCollectionClient } from '@/sync/ops/machines/machinePresetCollectionClient';

type PresetIdentity = Readonly<{ homeId: string; id: string }>;
type RunPreset = Awaited<ReturnType<typeof readRunPreset>>;

/** A computer one start asked for at one place, kept so that its next press goes on with it. */
type WorkflowRunComputer = Pick<ManagedMachineAcquisitionDraft, 'requestId' | 'managedId' | 'operation'>
    & Readonly<{ preset?: Readonly<{ id: string; revision: number }> }>;
/** By place: a changed place has a computer of its own. The start's owner keeps this until its Run is accepted. */
export type WorkflowRunComputers = Map<string, WorkflowRunComputer>;
export type WorkflowRunComputerRequest = Readonly<{ runId: string; computers: WorkflowRunComputers;
    /** The request this press now waits for, so the start panel can say what happens to that computer. */
    onRequest: (requestId: string) => void }>;

function refuse(code: string, rawDetails?: unknown): never {
    throw new WorkflowActionError({ message: code, rawCode: code, rawDetails });
}

async function withRunSignal<T>(lifetime: ActiveServerAccountScopeLifetime, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const retired = new AbortController();
    const retirement = lifetime.onRetire(() => retired.abort());
    try { return await work(retired.signal); }
    finally { retirement.dispose(); }
}

async function readRunPreset({ homeId, id }: PresetIdentity, { scope }: ActiveServerAccountScopeLifetime) {
    const read = await createMachinePresetCollectionClient(scope, homeId).read('machines.presets.get', { homeId, id });
    if (read.kind !== 'succeeded') refuse(read.kind === 'failed' ? read.code : 'approval_required');
    if (read.value.kind !== 'found') refuse(read.value.code);
    return read.value.preset;
}

/** The files a placement brings, on the exact computer the Run got. */
function onRunComputer(machineId: string, { projectFiles, projectFilesSource }: Pick<WorkflowPoolPlacementV1, 'projectFiles' | 'projectFilesSource'>,
    { scope }: ActiveServerAccountScopeLifetime): WorkflowProjectTargetV1 {
    return { machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1,
        ...(projectFiles ? { sessionPlacement: { kind: 'machine', target: { serverId: scope.serverId, machineId }, projectFiles,
            ...(projectFilesSource ? { projectFilesSource } : {}) } } : {}) };
}

/** A placement owner's refusal under its own code. */
function toWorkflowRefusal(error: unknown): unknown {
    if (error instanceof WorkflowActionError) return error;
    if (error instanceof ManagedMachineReadError) return new WorkflowActionError({ message: error.code, rawCode: error.code, actionFailure: error.failure });
    const code = error instanceof MachinePoolActionRefusedError ? error.errorCode
        : error instanceof MachinePoolActionError ? error.detail?.code
            : error instanceof Error && 'code' in error && error.code === 'earlier_creation_not_ended' ? error.code : undefined;
    return code ? new WorkflowActionError({ message: code, rawCode: code }) : error;
}

type RunComputerPlace = Readonly<{ key: string; homeId: string; run: WorkflowRunComputerRequest; lifetime: ActiveServerAccountScopeLifetime }>;

function createRunComputerDraft(preset: RunPreset, pool?: Readonly<{ poolId: string; revision: number }>) {
    return createManagedMachineSelectionDraft({ deferredAuthorPreset: true,
        selection: { kind: 'preset', homeId: preset.homeId, id: preset.id, revision: pool?.revision ?? preset.revision, ...(pool ? { poolId: pool.poolId } : {}) },
        presetContentOverride: { content: preset.recipientProjection.content },
        presetOrigin: { ...managedMachinePresetOrigin(preset), name: preset.name } });
}

/**
 * The computer this start already asked for at this place, or the request for its first one. One that is over gives way to a
 * new request, and what is left of it goes first, as for a new Session, so a new try never leaves two.
 */
async function takeUpRunComputer({ key, homeId, run, lifetime }: RunComputerPlace): Promise<WorkflowRunComputer & Readonly<{ retryInstallation?: true }>> {
    const { scope } = lifetime;
    // Without that memory (a reopened App) only a Run that keeps its id, as a plan review does, asks for the same computer.
    const known = run.computers.get(key) ?? { requestId: deriveWorkflowReplacementId(['workflow.run.computer', run.runId, key]) };
    const execute = createFrontDoorActionExecute();
    return await withRunSignal(lifetime, async signal => {
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: scope.serverId, expectedAccountId: scope.accountId, signal };
        const earlier = await settleEarlierManagedCreation(execute, { ...known, selection: { homeId } }, context);
        if (earlier.kind === 'none') return known;
        const { managedId } = earlier;
        if (earlier.kind !== 'ended') {
            const preset = known.preset ?? (await readManagedMachineCreation(execute, { homeId, managedId }, context))?.preset;
            if (!preset) refuse('managed_not_found');
            if (earlier.kind !== 'leftover') return { ...known, managedId, preset: { id: preset.id, revision: preset.revision },
                ...(earlier.kind === 'installation' ? { retryInstallation: true as const } : {}) };
            const draft = createRunComputerDraft(await readRunPreset({ homeId, id: preset.id }, lifetime));
            const removed = await runManagedMachineCreation({ draft, acquisition: { requestId: known.requestId, managedId, selection: draft.selection },
                scope, signal, isCurrent: lifetime.isCurrent, setupRecovery: 'delete', reviewDelete: async () => true,
                onAcquisitionChange: () => {}, onProgress: () => {}, onApprovalPending: () => refuse('approval_required') });
            if (removed.kind !== 'delete_requested') refuse(removed.kind === 'failed' ? removed.code : 'earlier_creation_not_ended');
        }
        const next = { requestId: randomUUID() };
        run.computers.set(key, next);
        return next;
    });
}

/** Asks for the Run's computer, so asking again finds the same one, and waits until it is ready. */
async function makeRunComputer(preset: RunPreset, pool: Readonly<{ poolId: string; revision: number }> | undefined,
    placement: Pick<WorkflowPoolPlacementV1, 'projectFiles' | 'projectFilesSource'>, computer: Awaited<ReturnType<typeof takeUpRunComputer>>,
    { key, run, lifetime }: RunComputerPlace): Promise<WorkflowProjectTargetV1> {
    const draft = createRunComputerDraft(preset, pool);
    const { requestId, managedId, operation, retryInstallation } = computer;
    const keep = (made: Pick<ManagedMachineAcquisitionDraft, 'managedId' | 'operation'>) => run.computers.set(key,
        { requestId, managedId: made.managedId, operation: made.operation, preset: { id: preset.id, revision: draft.selection.revision } });
    keep({ managedId, operation });
    run.onRequest(requestId);
    const made = await withRunSignal(lifetime, async signal => await runManagedMachineCreation({ draft, ...(pool ? {} : { reuse: true }),
        scope: lifetime.scope, signal, isCurrent: lifetime.isCurrent, retryInstallation,
        acquisition: { requestId, selection: draft.selection, ...(managedId ? { managedId } : {}), ...(operation ? { operation } : {}) },
        onAcquisitionChange: keep, onProgress: () => {}, onApprovalPending: () => refuse('approval_required') }));
    if (made.kind !== 'enrolled') refuse(made.kind === 'failed' ? made.code : 'computer_still_being_made');
    return onRunComputer(made.machine.enrolledMachineId, placement, lifetime);
}

/**
 * A Run started by hand on a Preset the Home creates from goes to a computer the Home gives it, like a scheduled one: the
 * Preset's own free computer, or a new one. Asking again for the same start finds the same computer. A Preset with a
 * controller keeps its placement: that computer takes the Run and makes the cloud computer itself, so without one there
 * is nowhere to start.
 */
export async function resolveWorkflowRunPresetMachine(project: WorkflowTriggerProjectV1, run: WorkflowRunComputerRequest,
    lifetime: ActiveServerAccountScopeLifetime): Promise<WorkflowProjectTargetV1> {
    const placement = project.sessionPlacement;
    const asPlaced = () => project.machineId === undefined ? refuse('target_unavailable') : project;
    if (placement?.kind !== 'preset' || placement.homeId !== getServerProfileById(lifetime.scope.serverId)?.serverIdentityId) return asPlaced();
    const { homeId } = placement;
    const preset = await readRunPreset({ homeId, id: placement.presetId }, lifetime);
    if (!managedMachinePresetOrigin(preset).homeCreates) return asPlaced();
    // A changed setup makes another computer than the one asked for before.
    const place = { key: JSON.stringify(['preset', homeId, preset.id, preset.revision]), homeId, run, lifetime };
    try {
        return await makeRunComputer(preset, undefined, { ...placement, projectFiles: placement.projectFiles ?? preset.projectFiles },
            await takeUpRunComputer(place), place);
    } catch (error) { throw toWorkflowRefusal(error); }
}

/**
 * A Run started by hand on a Machine Pool goes where the Pool says: a computer it has, or a new one from the saved setup
 * it names, which then counts toward that Pool. A start that already asked for a computer goes on with that one, also when
 * it filled the Pool.
 */
export async function resolveWorkflowRunPoolMachine(placement: WorkflowPoolPlacementV1, run: WorkflowRunComputerRequest,
    lifetime: ActiveServerAccountScopeLifetime): Promise<WorkflowProjectTargetV1> {
    const { scope } = lifetime;
    const { homeId, poolId } = placement;
    if (homeId !== getServerProfileById(scope.serverId)?.serverIdentityId) refuse('target_unavailable');
    const place = { key: JSON.stringify(['pool', homeId, poolId]), homeId, run, lifetime };
    try {
        const computer = await takeUpRunComputer(place);
        let start = computer.managedId ? computer.preset : undefined;
        if (!start) {
            const resolved = await resolveMachinePool(scope.serverId, { poolId, requestKey: computer.requestId, purpose: 'session' },
                { expectedAccountId: scope.accountId });
            if (resolved.kind === 'resolved') return onRunComputer(resolved.machineId, placement, lifetime);
            if (resolved.kind === 'unavailable') refuse('target_unavailable', resolved);
            start = resolved.preset;
        }
        const preset = await readRunPreset({ homeId, id: start.id }, lifetime);
        return await makeRunComputer(preset, { poolId, revision: start.revision }, placement, computer, place);
    } catch (error) { throw toWorkflowRefusal(error); }
}
