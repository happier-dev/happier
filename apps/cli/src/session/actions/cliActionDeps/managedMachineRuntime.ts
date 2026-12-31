import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { isManagedMachineStartedOnlyByOwnDevicesV1, resolveManagedMachineRuntimeV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import type { ActionExecutorContext, ActionExecuteResult } from '@happier-dev/protocol/actions/executor/types';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { UpdateContainerSchema, EphemeralUpdateSchema } from '@happier-dev/protocol/updates';
import { isMachineReachableV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { ManagedIntentResultSchema } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { projectExternalActionHandoffAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { executeManagedMachineWakeThenRun, ManagedMachineControllerError, type ManagedMachineRuntimeDemandExecution, type ManagedWakePreparationReads } from '@happier-dev/cli-common/machines/managed';
import { listCurrentAccountMachines } from '@/api/machine/resolveCurrentAccountMachineTarget';
import type { RequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { observeSessionSocketEvents } from '@/session/transport/socket/sessionSocketAgentState';
import { waitForChange } from '@/utils/async/waitForChange';
import type { StoredCredentials } from '@/persistence';

const updateReader = answerReader(UpdateContainerSchema);
const ephemeralReader = answerReader(EphemeralUpdateSchema);

export type CliManagedMachineRuntimeAccount = Readonly<{ token: string; credentials?: StoredCredentials | null; serverUrl: string }>;

/** Exact Home presence is the same fact used by ordinary CLI Machine selection. */
export async function readCliManagedMachineTarget(machineId: string, context: ActionExecutorContext,
    account: CliManagedMachineRuntimeAccount, handoffRequest?: Readonly<{ actionId: string; input: unknown }>,
): Promise<Awaited<ReturnType<ManagedWakePreparationReads['readMachineTarget']>> & Readonly<{ startedOnlyByOwnDevices?: boolean }>> {
    try {
        const unavailable = { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' } as const;
        const authorization = context.externalActionExecutionAuthorization;
        let requester: RequesterAccountActionTransportContext | null = null;
        if (handoffRequest && authorization) {
            const { readOriginalAccountHandoffRoot } = await import('@/session/handoff/cliActionDeps');
            const handoff = readOriginalAccountHandoffRoot(context);
            if (handoff) {
                const requested = projectExternalActionHandoffAdmissionV1({
                    ...handoffRequest, sourceMachineId: handoff.admission.sourceMachineId,
                });
                if (!requested || requested.sessionId !== handoff.admission.sessionId
                    || requested.targetMachineId !== machineId || machineId !== handoff.admission.targetMachineId) return unavailable;
                const { readRequesterAccountActionTransportContext } = await import('@/daemon/sessionEncryption/requesterAccountActionContext');
                requester = readRequesterAccountActionTransportContext(handoff.root);
                const current = await requester?.isCurrent();
                context.signal?.throwIfAborted();
                if (!current) return unavailable;
            }
        }
        // The exact destination fact belongs to the requester Account. The
        // signed Handoff effect still runs under its original authorization.
        const transport = requester
            ? { token: requester.credentials.token, credentials: requester.credentials, serverHttpBaseUrl: requester.serverHttpBaseUrl }
            : { token: account.token, credentials: account.credentials ?? undefined, serverHttpBaseUrl: account.serverUrl, authorization };
        const [machine] = await listCurrentAccountMachines({
            ...transport, projection: 'hostFacts', machineIds: [machineId], signal: context.signal,
        });
        const current = !requester || await requester.isCurrent();
        context.signal?.throwIfAborted();
        if (!machine || !current) return unavailable;
        return { reachable: isMachineReachableV1({ machine }), managedMachineRef: machine.managedMachineRef,
            startedOnlyByOwnDevices: isManagedMachineStartedOnlyByOwnDevicesV1(machine.managedInputRuntime) };
    } catch (error) {
        // Home's typed refusal (for example a signed-purpose refusal) reaches the caller unchanged.
        const failure = context.signal?.aborted ? null : parseActionExecuteFailure(error);
        if (failure) return failure;
        const code = context.signal?.aborted ? 'cancelled' : 'machine_inventory_unavailable';
        return { ok: false, errorCode: code, error: code };
    }
}

/** The admitted original observes its exact allocation or guest through Account invalidations. */
export async function executeCliManagedMachineRuntimeDemand(request: ManagedMachineRuntimeDemandExecution,
    account: CliManagedMachineRuntimeAccount, reads: ManagedWakePreparationReads): Promise<ActionExecuteResult> {
    const placement = request.machineRuntime;
    const daemon = 'native' in placement ? undefined : placement;
    const native = 'native' in placement ? placement.native : undefined;
    const managed = native ?? daemon?.managed;
    const machineId = daemon?.machineId;
    const run = () => request.execute(request.context, daemon
        ? { machineId: daemon.machineId, ...(daemon.serverId ? { serverId: daemon.serverId } : {}) } : undefined);
    if (!managed) return run();
    const signal = request.context.signal;
    let changed = false;
    let failure: unknown;
    const listeners = new Set<() => void>();
    const notify = () => { changed = true; for (const listener of [...listeners]) listener(); };
    const observation = native?.powerInput ? undefined : observeSessionSocketEvents({ token: account.token, serverUrl: account.serverUrl, scope: 'user' }, {
        onConnected: notify,
        onError: error => { failure = error; notify(); },
        onUpdate: raw => {
            const parsed = updateReader.safeParse(raw);
            if (!parsed.success) return;
            const body = parsed.data.body;
            if (body.t === 'update-machine' && body.machineId === machineId
                || body.t === 'account-change' && (!body.entityIds || body.entityIds.includes(managed.managedId)
                    || machineId !== undefined && body.entityIds.includes(machineId))) notify();
        },
        onEphemeral: raw => {
            const parsed = ephemeralReader.safeParse(raw);
            if (parsed.success && parsed.data.type === 'machine-activity' && parsed.data.id === machineId) notify();
        },
    });
    try {
        return await executeManagedMachineWakeThenRun({ powerInput: managed.powerInput, signal, run,
            power: async input => {
                const children = request.context.hostReviewedChild;
                if (!children) throw new ManagedMachineControllerError('managed_power_required');
                const result = await children.invoke({ action: MANAGED_POWER_SET_ACTION_ID_V1, role: 'managed-wake', input });
                if (!result.ok) throw ManagedMachineControllerError.fromActionFailure(result, MANAGED_POWER_SET_ACTION_ID_V1);
                const intent = ManagedIntentResultSchema.parse(result.result);
                if (intent.kind !== 'accepted') throw new ManagedMachineControllerError(intent.kind === 'conflict' ? 'intent_conflict' : intent.code);
            },
            waitUntilReady: async () => {
                // The reviewed power child returns its terminal native settlement.
                if (native?.powerInput) return;
                for (;;) {
                    signal?.throwIfAborted();
                    if (failure !== undefined) throw failure;
                    // Clear before reading so a push during either read remains latched.
                    changed = false;
                    const [machine, target] = await Promise.all([
                        reads.readManagedMachine({ homeId: managed.homeId, managedId: managed.managedId }, request.context,
                            native ? 'native' : undefined),
                        machineId ? reads.readMachineTarget(machineId, request.context) : undefined,
                    ]);
                    if (target && 'ok' in target) throw ManagedMachineControllerError.fromActionFailure(target, request.actionId);
                    if (machine && 'ok' in machine) throw ManagedMachineControllerError.fromActionFailure(machine, request.actionId);
                    if (!machine) throw new ManagedMachineControllerError('managed_not_found');
                    const runtime = resolveManagedMachineRuntimeV1(machine, machineId ?? null, target?.reachable);
                    if (!runtime.available || native && !runtime.ready && runtime.wakeState !== 'starting')
                        throw new ManagedMachineControllerError('native_resource_unavailable');
                    if (runtime.ready) return;
                    await waitForChange({ signal, hasChanged: () => changed || failure !== undefined,
                        subscribe: wake => { listeners.add(wake); return () => { listeners.delete(wake); }; } });
                }
            },
        });
    } catch (error) {
        if (error instanceof ManagedMachineControllerError) return error.toActionFailure(request.actionId);
        throw error;
    } finally {
        await observation?.dispose();
    }
}
