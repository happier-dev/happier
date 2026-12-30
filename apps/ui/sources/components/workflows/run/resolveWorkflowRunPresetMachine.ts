import { bindManagedRunStartV1, type ManagedAcquireRunStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedMachineActionOutputSchemasV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { WorkflowRunStartRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { placeWorkflowPoolRunV1, type WorkflowPoolPlacementV1, type WorkflowProjectTargetV1, type WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { MachinePoolActionError } from '@/sync/api/machines/machinePoolActions';
import { isManagedMachineAsleep, ManagedMachineReadError, readManagedMachineCreation, resumeManagedMachineCreation, runManagedMachineCreation, settleEarlierManagedCreation } from '@/components/settings/machines/managed/managedMachineCreation';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readAppManagedPresetSetupRefusal } from '@/sync/domains/machines/appManagedCreationSetupRefusal';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { createManagedMachineSelectionDraft, managedMachinePresetOrigin, type ManagedMachineAcquisitionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import type { WorkflowComputerRefusalDetails, WorkflowPresetBusyDetails } from '@/components/workflows/presentation/workflowProblemPresentation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { buildWorkflowRunListFilter, listWorkflowRuns } from '@/sync/domains/workflows/workflowRunListActions';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { MachinePoolActionRefusedError, resolveMachinePool } from '@/sync/ops/machinePools';
import { createMachinePresetCollectionClient, readManagedMachinePresetProjectFiles } from '@/sync/ops/machines/machinePresetCollectionClient';
import { t } from '@/text';
import { readManagedLaunchName } from '@/utils/sessions/machineDisplayNames';

type PresetIdentity = Readonly<{ homeId: string; id: string }>;
type RunPreset = Awaited<ReturnType<typeof readRunPreset>>;

/** A computer one start asked for at one place, kept so that its next press goes on with it. */
type WorkflowRunComputer = Pick<ManagedMachineAcquisitionDraft, 'requestId' | 'managedId' | 'operation'>
    & Readonly<{
        /** The Run that computer was asked to start by itself. It counts until its start is refused. */
        run?: ManagedAcquireRunStartV1 }>;
/** By place: a changed place has a computer of its own. The start's owner keeps this until its Run is accepted. */
export type WorkflowRunComputers = Map<string, WorkflowRunComputer>;
export type WorkflowRunComputerRequest = Readonly<{ runId: string; computers: WorkflowRunComputers;
    /** What this press starts. The Home keeps it for a computer it makes, so the Run starts there with this page closed. */
    start: Pick<ManagedAcquireRunStartV1, 'workflowRun' | 'originSessionId'>;
    /** So the start panel can say what happens to the computer this press now waits for. */
    onRequest: (computer: WorkflowRunPendingComputer) => void }>;
/** The request for a computer, and its setup's name when the App makes it itself: then the Run starts from this page only. */
export type WorkflowRunPendingComputer = Readonly<{ requestId: string; keepOpenFor?: string; replacementRunId?: string }>;
/** Where the Run goes. `input` is the start its computer was given: this page sends the same one, so both start one Run. */
export type WorkflowRunComputerPlacement = Readonly<{ project: WorkflowProjectTargetV1; input?: WorkflowRunStartRequestV1; acquiredWorkflowComputer?: true }>;

function refuse(code: string, rawDetails?: unknown, actionFailure?: ActionExecuteFailure): never {
    throw new WorkflowActionError({ message: code, rawCode: code, rawDetails, actionFailure });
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
        presetOrigin: { ...managedMachinePresetOrigin(preset, true), name: preset.name } });
}

/**
 * Recover the admitted computer before reading a mutable Preset. One that is over gives way to a
 * new request, and what is left of it goes first, as for a new Session, so a new try never leaves two.
 */
async function takeUpRunComputer({ key, homeId, run, lifetime }: RunComputerPlace, directRunId?: string): Promise<WorkflowRunComputer & Readonly<{
    admitted?: ManagedMachineReadSnapshotV1; retryInstallation?: true; replacementRunId?: string;
}>> {
    const { scope } = lifetime;
    const requestForRun = (runId: string) => deriveWorkflowReplacementId(['workflow.run.computer', runId, key]);
    // The device draft keeps the Run id. Home can find the computer from the same creation request.
    let known = run.computers.get(key) ?? { requestId: requestForRun(run.runId) };
    let replacementRunId: string | undefined;
    const execute = createFrontDoorActionExecute();
    return await withRunSignal(lifetime, async signal => {
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: scope.serverId, expectedAccountId: scope.accountId, signal };
        for (;;) {
            const earlier = await settleEarlierManagedCreation(execute, { ...known, selection: { homeId } }, context, replacementRunId ?? directRunId);
            if (earlier.kind === 'none') return { ...known, replacementRunId };
            const { managedId } = earlier;
            if (earlier.kind === 'ended' && earlier.workflowRunId !== undefined) {
                // Keep the original request as the replay entry. A lost replacement answer can be
                // recovered from the same chain of ended computers, even when the editor reopens.
                if (replacementRunId === undefined) run.computers.set(key, { ...known, managedId });
                replacementRunId = deriveWorkflowReplacementId(['workflow.run.replaces-computer', earlier.workflowRunId, managedId]);
                known = { requestId: requestForRun(replacementRunId) };
                continue;
            }
            if (earlier.kind === 'continues' && earlier.machine) return { ...known, managedId, admitted: earlier.machine, replacementRunId };
            if (earlier.kind !== 'ended') {
                const admitted = await readManagedMachineCreation(execute, { homeId, managedId }, context);
                if (!admitted?.preset) refuse('managed_not_found');
                if (earlier.kind !== 'leftover') return { ...known, managedId, admitted, replacementRunId,
                    ...(earlier.kind === 'installation' ? { retryInstallation: true as const } : {}) };
                const removed = await resumeManagedMachineCreation({ workflowComputerStart: true, acquisition: { requestId: known.requestId, managedId,
                    selection: { kind: 'preset', homeId, id: admitted.preset.id, revision: admitted.preset.revision } },
                    scope, signal, isCurrent: lifetime.isCurrent, setupRecovery: 'delete', reviewDelete: async () => true,
                    onAcquisitionChange: () => {}, onProgress: () => {}, onApprovalPending: () => refuse('approval_required') });
                if (removed.kind !== 'delete_requested') refuse(removed.kind === 'failed' ? removed.code : 'earlier_creation_not_ended');
            }
            const next = { requestId: deriveWorkflowReplacementId(['workflow.run.computer', known.requestId, managedId]) };
            if (replacementRunId === undefined) run.computers.set(key, next);
            known = next;
        }
    });
}

function sameRunExceptId(left: ManagedAcquireRunStartV1, right: ManagedAcquireRunStartV1): boolean {
    return sameStrictJsonValue(left, { ...right, workflowRun: { ...right.workflowRun, runId: left.workflowRun.runId } });
}

/** This person's computers on the Home, as its list has them now. */
async function listComputers(homeId: string, { scope }: ActiveServerAccountScopeLifetime) {
    const listed = await createFrontDoorActionExecute()('machines.managed.list', { homeId },
        { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId });
    const read = listed.ok ? ManagedMachineActionOutputSchemasV1['machines.managed.list'].safeParse(listed.result) : null;
    return (read?.data?.machines ?? []).map(unwrapManagedMachineReadV1);
}

/** The Preset has no free computer. Says which Run has the one it made, or that this one is still being made for the press before. */
async function refuseFullPreset({ homeId, lifetime }: RunComputerPlace, presetId: string): Promise<never> {
    const { scope } = lifetime;
    const machines = (await listComputers(homeId, lifetime)).filter(machine => machine.preset?.id === presetId && machine.archivedAt === undefined);
    if (machines.some(machine => machine.homeCreation?.pending && !machine.enrolledMachineId)) refuse('computer_still_being_made');
    const busy = (run?: WorkflowPresetBusyDetails['run']): never => refuse('preset_limit_reached', { serverId: scope.serverId, ...(run ? { run } : {}) } satisfies WorkflowPresetBusyDetails);
    for (const { homeCreation, enrolledMachineId } of machines) {
        // It was woken or made for that Run and has yet to start it.
        if (homeCreation?.pending && homeCreation.run) busy({ id: homeCreation.run.runId, title: homeCreation.run.title ?? t('workflows.run.untitled'), exists: false });
        if (!enrolledMachineId) continue;
        // Why this press is refused is already known, so a list that can't be read only leaves the name out.
        const page = await listWorkflowRuns({ filter: buildWorkflowRunListFilter(`machine:${enrolledMachineId}`), limit: 1, accountLifetime: lifetime }).catch(() => null);
        const run = page?.runs[0];
        const metadata = run && page.metadataByRunId[run.id];
        if (run) busy({ id: run.id, title: metadata?.kind === 'available' ? metadata.value.title : t('workflows.run.untitled'), exists: true });
    }
    return busy();
}

/** Asks for the Run's computer, so asking again finds the same one, and waits until it is ready. */
async function makeRunComputer(preset: RunPreset | undefined, pool: Readonly<{ poolId: string; revision: number }> | undefined,
    placement: Pick<WorkflowPoolPlacementV1, 'projectFiles' | 'projectFilesSource'> & Partial<Pick<WorkflowPoolPlacementV1, 'poolId'>> & Partial<Pick<WorkflowTriggerProjectV1, 'directory'>>, computer: Awaited<ReturnType<typeof takeUpRunComputer>>,
    place: RunComputerPlace, directRunId?: string): Promise<WorkflowRunComputerPlacement> {
    const { key, homeId, run, lifetime } = place;
    const { requestId, managedId, operation, retryInstallation, admitted, replacementRunId } = computer;
    const draft = preset ? createRunComputerDraft(preset, pool) : undefined;
    const selection = admitted?.preset ? { kind: 'preset' as const, homeId, id: admitted.preset.id, revision: admitted.preset.revision,
        ...(placement.poolId ? { poolId: placement.poolId } : {}) } : draft?.selection;
    if (!selection || selection.kind !== 'preset') refuse('managed_not_found');
    const { directory, projectFilesSource } = placement;
    const projectFiles = placement.projectFiles ?? (admitted ? readManagedMachinePresetProjectFiles(admitted) : preset?.projectFiles);
    const homeStarts = draft?.presetOrigin?.homeCreates && !draft.presetOrigin.homeFunding
        && preset?.contentEncryptionMode === 'plain' && preset.owner.kind === 'account' && preset.owner.accountId === lifetime.scope.accountId;
    const admittedPersonalHome = admitted && !admitted.controller && admitted.custodianAccountId === lifetime.scope.accountId
        && (admitted.enrollmentAccountId ?? admitted.custodianAccountId) === lifetime.scope.accountId
        && admitted.preset?.contentEncryptionMode === 'plain';
    const useAuthoredDirectory = !homeStarts && !admittedPersonalHome && !computer.run;
    const asked: ManagedAcquireRunStartV1 = { ...run.start,
        ...(replacementRunId ? { workflowRun: { ...run.start.workflowRun, runId: replacementRunId } } : {}),
        ...(useAuthoredDirectory && directory ? { directory } : {}),
        ...(projectFiles ? { projectFiles } : {}), ...(projectFilesSource ? { projectFilesSource } : {}) };
    // The computer may have started the Run of the press before, so asking for the same again joins that one.
    const start = computer.run && sameRunExceptId(computer.run, asked) ? computer.run : asked;
    const handed = homeStarts && !managedId ? start : computer.run;
    const keep = (made: Pick<ManagedMachineAcquisitionDraft, 'requestId' | 'managedId' | 'operation'>) => {
        if (replacementRunId !== undefined) return;
        run.computers.set(key, { requestId: made.requestId, managedId: made.managedId, operation: made.operation,
            ...(handed ? { run: handed } : {}) });
    };
    keep({ requestId, managedId, operation });
    const name = preset?.name ?? readManagedLaunchName(admitted);
    const pending = { requestId, ...(replacementRunId ? { replacementRunId } : {}) };
    run.onRequest({ ...pending, ...(!homeStarts && name ? { keepOpenFor: name } : {}) });
    const made = await withRunSignal(lifetime, async signal => {
        const resume = { workflowComputerStart: true as const, scope: lifetime.scope, signal, isCurrent: lifetime.isCurrent, retryInstallation,
            onAcquisitionChange: keep, onProgress: () => {}, onApprovalPending: () => refuse('approval_required') };
        const acquisition = { requestId, selection, ...(operation ? { operation } : {}) };
        if (managedId) return await resumeManagedMachineCreation({ ...resume, acquisition: { ...acquisition, managedId } });
        if (!draft) refuse('managed_not_found');
        return await runManagedMachineCreation({ ...resume, draft, ...(homeStarts && !pool ? { reuse: true } : {}),
            ...(handed ? { agentStart: handed } : {}), ...(directRunId ? { workflowRunId: directRunId } : {}), acquisition });
    });
    if (made.kind !== 'enrolled') {
        const code = made.kind === 'failed' ? made.code : 'computer_still_being_made';
        if (code === 'preset_limit_reached') await refuseFullPreset(place, selection.id);
        const failure = made.kind === 'failed' ? made : undefined;
        const details: WorkflowComputerRefusalDetails = {
            ...(failure?.startsWithoutAccountKey ? { startsWithoutAccountKey: true } : {}),
            ...(admitted?.enrolledMachineId ? { machine: { serverId: lifetime.scope.serverId, machineId: admitted.enrolledMachineId } } : {}),
        };
        refuse(code, details, failure?.failureCause ? { ok: false, errorCode: code, error: code, failureCause: failure.failureCause } : undefined);
    }
    // The Home kept nothing of the Run, so a computer that is still off is woken from this page.
    if (name && handed && !made.machine.homeCreation && isManagedMachineAsleep(made.machine)) run.onRequest({ ...pending, keepOpenFor: name });
    const admittedStart: ManagedAcquireRunStartV1 = made.machine.workflowRunId === start.workflowRun.runId ? { ...start, ownComputer: true } : start;
    return {
        ...bindManagedRunStartV1(admittedStart, { homeId, managedId: made.machine.id, machineId: made.machine.enrolledMachineId,
            controller: made.machine.controller }),
        acquiredWorkflowComputer: true,
    };
}

/** A pressed Run uses the computer of the selected Preset, keeping its request across retries. */
export async function resolveWorkflowRunPresetMachine(project: WorkflowTriggerProjectV1, run: WorkflowRunComputerRequest,
    lifetime: ActiveServerAccountScopeLifetime): Promise<WorkflowRunComputerPlacement> {
    const placement = project.sessionPlacement;
    const asPlaced = () => project.machineId === undefined ? refuse('target_unavailable') : { project };
    if (placement?.kind !== 'preset' || placement.homeId !== getServerProfileById(lifetime.scope.serverId)?.serverIdentityId) return asPlaced();
    const { homeId } = placement;
    const place = { key: JSON.stringify(['preset', homeId, placement.presetId]), homeId, run, lifetime };
    try {
        const directRunId = run.start.workflowRun.runId;
        const computer = await takeUpRunComputer(place, directRunId);
        const preset = computer.admitted ? undefined : await readRunPreset({ homeId, id: placement.presetId }, lifetime);
        if (preset && !project.machineId) {
            const origin = managedMachinePresetOrigin(preset, true);
            if (!origin.homeCreates && !origin.controller && !origin.controllerPoolId) {
                const refusal = readAppManagedPresetSetupRefusal(preset.setup);
                if (refusal) refuse(refusal.errorCode, undefined, refusal);
            }
        }
        return await makeRunComputer(preset, undefined, { ...placement, directory: project.directory },
            computer, place, computer.replacementRunId ?? directRunId);
    } catch (error) { throw toWorkflowRefusal(error); }
}

/**
 * A Run started by hand on a Machine Pool goes where the Pool says: a computer it has, or a new one from the saved setup
 * it names, which then counts toward that Pool. A start that already asked for a computer goes on with that one, also when
 * it filled the Pool.
 */
export async function resolveWorkflowRunPoolMachine(placement: WorkflowPoolPlacementV1, run: WorkflowRunComputerRequest,
    lifetime: ActiveServerAccountScopeLifetime): Promise<WorkflowRunComputerPlacement> {
    const { scope } = lifetime;
    const { homeId, poolId } = placement;
    if (homeId !== getServerProfileById(scope.serverId)?.serverIdentityId) refuse('target_unavailable');
    const place = { key: JSON.stringify(['pool', homeId, poolId]), homeId, run, lifetime };
    try {
        const computer = await takeUpRunComputer(place);
        if (computer.admitted) return await makeRunComputer(undefined, undefined, placement, computer, place);
        const resolved = await resolveMachinePool(scope.serverId, { poolId, requestKey: computer.requestId, purpose: 'workflow' },
            { expectedAccountId: scope.accountId });
        if (resolved.kind === 'resolved') return { project: placeWorkflowPoolRunV1({ serverId: scope.serverId, machineId: resolved.machineId }, placement) };
        if (resolved.kind === 'unavailable') refuse('target_unavailable', resolved);
        const preset = await readRunPreset({ homeId, id: resolved.preset.id }, lifetime);
        return await makeRunComputer(preset, { poolId, revision: resolved.preset.revision }, placement, computer, place);
    } catch (error) { throw toWorkflowRefusal(error); }
}
