import { type SupportedNativeIntent } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { MachineProvisionerCleanupObservationV1Schema, MachineProvisionerDestroyResultV1Schema, MachineProvisionerRebuildResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import type { ManagedActivityBridgeResultV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import type { ManagedDeleteTailnetWarningV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ManagedMachineFullV1, ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { MANAGED_DELETE_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { ManagedPolicyPurposeV1 } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { resolveMachineRetentionNativeIntentV1, resolveMachineWakeNativeIntentV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { readRpcErrorCode, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { MachineAvailabilityDiagnosticV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { isDeepStrictEqual } from 'node:util';
import { ManagedMachineControllerError, ManagedMachineNativeRefusal, ManagedMachineNativeEffectGuardRefusal, ManagedRetentionWaitSuperseded, isUncertainManagedControllerRequest } from './controllerErrors';
import { createManagedNativeInvocation, reconcileManagedAcquisitionIdentity, reconcileManagedMachine, type ManagedMachineReconciliationInput } from './reconcile';
import { createManagedGuestActivityTransport } from './managedActivityTransport';
import { waitForChangeOrDeadline } from '@/daemon/lifecycle/waitForChangeOrDeadline';
import { canPrepareManagedRetentionPolicy, hasEndedBoundSessionDeletion, hasSubmittedManagedRetentionEffect } from './managedRetentionPolicy';
import { assertManagedDeleteNativeResult, canObserveAcceptedManagedDelete, observeAcceptedManagedDelete } from './deleteObservation';
import { buildSubmittedManagedIntentCorrelation, createManagedNativeObservationWait, executeManagedMachinePowerIntent, executeManagedMachineDeleteIntent, prepareManagedMachineDeleteIntent, withManagedControlConnections, reconcileManagedBoundNativeIntent, settleManagedNativeIntent } from '@happier-dev/cli-common/machines/managed';
import type { MachineProvisionerRenewResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';
import { retireManagedMachineProviderState } from './retireManagedMachineProviderState';
import { logoutManagedDeleteGuest } from './deleteGuestTailnet';
import { resolveManagedControlConnections } from './accountNative';

/** In-process host receipt settlement, never part of the plugin or wire context. */
export type ManagedNativeOperationSettlement = Readonly<{
    managedId: string;
    controller: ManagedMachineFullV1['controller'];
    resource?: ManagedMachineFullV1['resource'];
    requestId: string;
    intentRevision: number;
    intent: Exclude<NonNullable<ManagedMachineFullV1['submittedNativeEffect']>['intent'], 'rebuild'>;
    succeeded: boolean;
}>;
export type ManagedMachineOperationSettlementContext = ActionExecutorContext & Readonly<{
    settleManagedNativeOperation?: (settlement: ManagedNativeOperationSettlement) => void;
}>;

/** The words a person reads on the machine while its native change runs: what happens to it, not the mechanism. */
function describeNativeEffectProgress(desired: SupportedNativeIntent): string {
    switch (desired) {
        case 'start': return 'Starting the machine';
        case 'resume': return 'Resuming the machine';
        case 'stop': return 'Stopping the machine';
        case 'suspend': return 'Suspending the machine';
        case 'delete': return 'Deleting the machine';
        case 'rebuild': return 'Rebuilding the machine';
    }
}

/** Project only custody already settled by Home into the original operation. */
export function publishSettledManagedNativeOperation(context: ManagedMachineOperationSettlementContext | undefined,
    before: ManagedMachineFullV1, after: ManagedMachineFullV1,
    outstanding: NonNullable<ManagedMachineFullV1['submittedNativeEffect']>) {
    if (outstanding.intent === 'rebuild' || after.id !== before.id || after.homeId !== before.homeId
        || after.submittedNativeEffect || !isDeepStrictEqual(after.controller, outstanding.controller)
        || !isDeepStrictEqual(after.resource, before.resource)) return;
    const observation = after.observation;
    const succeeded = outstanding.intent === 'delete'
        ? after.allocation === 'confirmed-absent' && observation?.availability === 'absent'
        : observation?.availability === 'present' && observation.power === (
            outstanding.intent === 'start' || outstanding.intent === 'resume' ? 'running'
                // Stop means parked, also where the provider parks by suspending.
                : outstanding.intent === 'stop' && observation.power !== 'suspended' ? 'stopped' : 'suspended');
    if (outstanding.intent === 'delete' && !succeeded) return;
    context?.settleManagedNativeOperation?.({ managedId: before.id, controller: outstanding.controller,
        ...(before.resource ? { resource: before.resource } : {}),
        requestId: outstanding.requestId, intentRevision: outstanding.intentRevision, intent: outstanding.intent, succeeded });
    return succeeded;
}

/**
 * The provider's own verb for what the Home asks by itself. The Home can't read an encrypted Preset, so it
 * asks for a plain Start or Stop there. A person's own choice is never turned into another one.
 */
function resolvePolicyNativeIntent(machine: ManagedMachineFullV1, supportedIntents: Parameters<typeof resolveMachineWakeNativeIntentV1>[1]) {
    const intent = machine.desired === 'start' || machine.desired === 'resume'
        ? resolveMachineWakeNativeIntentV1(machine.observation?.power, supportedIntents)
        : machine.desired === 'stop' || machine.desired === 'suspend'
            ? resolveMachineRetentionNativeIntentV1('stop', supportedIntents) : machine.desired;
    return intent ?? machine.desired;
}

/** Network observations only; the native intent decision remains in this owner. */
export type ManagedGuestActivityTransport = Readonly<{
    read(machine: ManagedMachineFullV1, signal?: AbortSignal): Promise<ManagedActivityBridgeResultV1>;
    confirmIdle(machine: ManagedMachineFullV1, signal?: AbortSignal): Promise<ManagedActivityBridgeResultV1>;
    reopen(machine: ManagedMachineFullV1): Promise<unknown>;
    waitForChange(signal?: AbortSignal): Promise<'activity' | void>;
    dispose?(): Promise<void>;
}>;

function assertLive(signal?: AbortSignal): void {
    if (signal?.aborted) throw new ManagedMachineControllerError('cancelled');
}

function isUnavailableGuestActivity(error: unknown): boolean {
    const code = readRpcErrorCode(error);
    return code === 'target_unavailable' || code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE
        || code === RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE;
}

/** Offline, or connected before its daemon registered what it answers: just after a start both pass by themselves. */
function isGuestNotReady(error: unknown): boolean {
    const code = readRpcErrorCode(error);
    return code === 'target_unavailable' || code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE || error instanceof Error && 'details' in error
        && MachineAvailabilityDiagnosticV1Schema.safeParse(error.details).data?.requiredFact === 'machine_online';
}

function remainingIdleDuration(activity: Extract<ManagedActivityBridgeResultV1, { kind: 'idle' }>, duration: number): number {
    if (!('evidence' in activity) && duration > 0) throw new ManagedMachineControllerError('admission_unavailable');
    const elapsed = 'evidence' in activity ? activity.evidence.decision.confirmedAt - activity.evidence.decision.since : 0;
    return Math.max(0, duration - elapsed);
}

async function waitForIdle(params: Readonly<{
    machine: ManagedMachineFullV1; bridge: ManagedGuestActivityTransport; duration: number; signal?: AbortSignal;
    isCurrent(): Promise<boolean>;
    onActivity(kind: 'busy' | 'unknown' | 'idle' | 'waiting'): void;
    onWait?: (deadlineAt?: number) => Promise<number | undefined>;
    /** The guest gave no answer. */
    onLostCoverage?: () => Promise<unknown>;
    /** The guest is not ready to answer. True once it is worth asking again; false when its silence is lost coverage. */
    onNotReady?: (error: unknown) => Promise<boolean>;
}>) {
    const assertCurrent = async () => {
        assertLive(params.signal);
        if (!await params.isCurrent()) throw new ManagedMachineControllerError('intent_changed');
    };
    const waitForActivity = async (deadlineAt?: number) => {
        const renewAt = await params.onWait?.(deadlineAt);
        const wakeAt = deadlineAt === undefined ? renewAt : renewAt === undefined ? deadlineAt : Math.min(deadlineAt, renewAt);
        return await waitForChangeOrDeadline({ waitForChange: async signal => {
            try {
                await params.bridge.waitForChange(signal);
            } catch (error) {
                assertLive(signal);
                // Somebody may have put it to sleep, which ends this wait first.
                await assertCurrent();
                await params.onLostCoverage?.();
                throw error;
            }
        }, signal: params.signal, remainingMs: wakeAt === undefined ? undefined : Math.max(0, wakeAt - Date.now()) });
    };
    for (;;) {
        await assertCurrent();
        let activity: ManagedActivityBridgeResultV1;
        try {
            activity = await params.bridge.read(params.machine, params.signal);
        } catch (error) {
            // A power-down reply can precede the scheduler's invalidation.
            // Retired idle work settles through its currentness owner before
            // any guest transport failure is classified for that old intent.
            await assertCurrent();
            if (isGuestNotReady(error) && await params.onNotReady?.(error)) continue;
            // Losing coverage cannot retain an idle-shortened native lifetime,
            // or leave this operation waiting for an optional reconnect wake.
            await params.onLostCoverage?.();
            throw error;
        }
        if (activity.kind === 'refused') {
            await params.onLostCoverage?.();
            throw new ManagedMachineControllerError(activity.code);
        }
        // A question leaves the guest open for new work, so its evidence proves
        // idleness only up to its answer. The confirmation before the effect closes it.
        params.onActivity(activity.kind === 'idle' ? 'waiting' : activity.kind);
        if (activity.kind === 'unknown') {
            // Existing vendor renewals can keep the resource available while
            // coverage is missing. Only a guest change calls for a new probe.
            while (await waitForActivity() === 'deadline') await assertCurrent();
            continue;
        }
        let deadlineAt: number | undefined;
        if (activity.kind === 'idle') {
            const remaining = remainingIdleDuration(activity, params.duration);
            deadlineAt = Date.now() + remaining;
            if (remaining === 0) {
                await params.onWait?.(deadlineAt);
                params.onActivity('idle');
                return activity;
            }
        }
        await waitForActivity(deadlineAt);
    }
}

/** The operation describes the guest decision for this exact retained native resource. */
function publishActivity(options: ManagedMachineReconciliationInput['options'], machine: ManagedMachineFullV1,
    kind: 'busy' | 'unknown' | 'idle' | 'waiting') {
    options.context?.operationOwnerUpdate?.update({ domainRef: { kind: 'managedMachine', id: machine.id,
        controller: machine.controller, ...(machine.resource ? { resource: machine.resource } : {}) },
        progress: { phase: kind === 'idle' ? 'managed.intent.draining' : kind === 'busy' ? 'managed.intent.busy'
            : kind === 'waiting' ? 'managed.intent.waiting-idle' : 'managed.intent.activity-unknown',
            label: kind === 'idle' ? 'Preparing idle machine' : kind === 'busy' ? 'Waiting for guest work'
                : kind === 'waiting' ? 'Waiting for unused machine' : 'Guest activity unavailable' } });
}

/** Its time is over and its provider ends it or has done so, so its guest has nothing to answer. */
class UnusedComputerAsleep extends Error {}

/** Policy preparation shares the same selected timer, actual guest inventory and drain owner. */
export async function prepareManagedRetentionPolicy(params: Readonly<{
    input: ManagedMachineReconciliationInput['input']; options: ManagedMachineReconciliationInput['options'];
    machine: ManagedMachineFullV1; structuralMachine: ManagedMachineV1;
    purpose: Extract<ManagedPolicyPurposeV1, { kind: 'retention' }>;
    renew?: (deadlineAt?: number, allowWake?: false) => Promise<MachineProvisionerRenewResultV1>;
}>): Promise<{ purpose: ManagedPolicyPurposeV1; bridge?: ManagedGuestActivityTransport; nativeExpiry?: number;
    onActivityChange?: () => Promise<boolean> }> {
    const { machine, structuralMachine, input, options, purpose } = params;
    if (machine.retention.kind === 'until-delete' && !params.renew) throw new ManagedMachineControllerError('intent_changed');
    const continuesRetention = hasSubmittedManagedRetentionEffect(machine, options.retentionContinuationRequestId);
    // Somebody started, stopped or deletes it since the scheduler read its row. Their change goes first and is followed by a new look.
    if (!canPrepareManagedRetentionPolicy(machine, options.retentionContinuationRequestId)) throw new ManagedRetentionWaitSuperseded();
    if (purpose.evidence || continuesRetention) return { purpose };
    if (hasEndedBoundSessionDeletion(machine)) return { purpose };
    if (machine.retention.kind === 'unused' && !machine.enrolledMachineId) {
        throw new ManagedMachineControllerError('admission_unavailable');
    }
    let renewal: Readonly<{ deadlineAt?: number; result: MachineProvisionerRenewResultV1 }> | undefined;
    /** Until when the computer is wanted on; without it, for as long as work may go on there. One to be stopped when
     *  unused is wanted on once its guest has said so to this operation: otherwise each new operation could start it. */
    let wantedUntil: number | undefined = machine.retention.kind === 'unused' && machine.retention.effect === 'stop' ? 0 : undefined;
    /** The guest has answered this operation. Before that it may still be starting; afterwards its silence is a failure. */
    let answered = false;
    /** Its time is over and its provider has put it to sleep. */
    let asleep = false;
    const maintainNativeLifetime = async (deadlineAt?: number) => {
        // Past its time nothing here may start it again. Until then a provider's own pause is undone.
        const over = wantedUntil !== undefined && Date.now() >= wantedUntil;
        if (!params.renew || renewal?.result.kind === 'unnecessary' && !asleep) return undefined;
        if (!renewal || asleep || renewal.deadlineAt !== deadlineAt
            || renewal.result.kind === 'renewed' && renewal.result.renewAt !== undefined && Date.now() >= renewal.result.renewAt) {
            renewal = { deadlineAt, result: await params.renew(deadlineAt, over ? false : undefined) };
            asleep = over && renewal.result.kind === 'unnecessary';
        }
        return renewal.result.kind === 'renewed' ? renewal.result.renewAt : undefined;
    };
    const prepared = (nextPurpose: ManagedPolicyPurposeV1) => {
        const nativeExpiry = renewal?.result.kind === 'renewed' ? renewal.result.nativeExpiry : asleep ? wantedUntil : undefined;
        return { purpose: nextPurpose,
            ...(nativeExpiry !== undefined && machine.retention.kind !== 'until-delete' && machine.retention.effect === 'stop'
                ? { nativeExpiry } : {}) };
    };
    const isCurrent = async () => {
        if (!input.readPolicyCurrent) throw new ManagedMachineControllerError('admission_unavailable');
        const current = await input.readPolicyCurrent(machine.id, options.signal);
        // The Home census omits native resource content from sealed preset rows.
        const verified = Boolean(current && current.homeId === structuralMachine.homeId && current.intentRevision === structuralMachine.intentRevision
            && isDeepStrictEqual(current.controller, structuralMachine.controller) && isDeepStrictEqual(current.resource, structuralMachine.resource)
            && isDeepStrictEqual(current.retention, structuralMachine.retention) && current.creationState === 'active');
        if (verified && current) options.context?.operationOwnerUpdate?.update({ domainRef: { kind: 'managedMachine', id: current.id,
            controller: current.controller, ...(machine.resource ? { resource: machine.resource } : {}) } });
        if (!verified) throw new ManagedRetentionWaitSuperseded();
        return verified;
    };
    if (machine.retention.kind === 'until-delete') {
        options.context?.operationOwnerUpdate?.update({ progress: { phase: 'managed.intent.waiting-deadline', label: 'Keeping machine available' } });
        for (;;) {
            assertLive(options.signal);
            await isCurrent();
            const nextRenewAt = await maintainNativeLifetime();
            if (renewal?.result.kind !== 'renewed') return prepared(purpose);
            // Keep forever has no activity dependency; policy changes cancel this owner.
            await waitForChangeOrDeadline({ waitForChange: () => new Promise<void>(() => {}),
                signal: options.signal, remainingMs: nextRenewAt === undefined ? undefined : Math.max(0, nextRenewAt - Date.now()) });
        }
    }
    const bridge = input.managedGuestActivity ?? createManagedGuestActivityTransport(input, options, machine);
    try {
        if (machine.retention.kind === 'deadline') {
            options.context?.operationOwnerUpdate?.update({ progress: { phase: 'managed.intent.waiting-deadline', label: 'Waiting for selected deadline' } });
            for (;;) {
                assertLive(options.signal);
                if (!await isCurrent()) throw new ManagedMachineControllerError('intent_changed');
                const remaining = machine.retention.at - Date.now();
                wantedUntil = machine.retention.at;
                const nextRenewAt = await maintainNativeLifetime(machine.retention.at);
                if (remaining <= 0) return { ...prepared(purpose), bridge };
                await waitForChangeOrDeadline({ waitForChange: async signal => { await bridge.waitForChange(signal); },
                    signal: options.signal, remainingMs: nextRenewAt === undefined ? remaining : Math.min(remaining, Math.max(0, nextRenewAt - Date.now())) });
                assertLive(options.signal);
            }
        }
        options.context?.operationOwnerUpdate?.update({ progress: { phase: 'managed.intent.waiting-idle', label: 'Waiting for unused machine' } });
        const duration = machine.retention.afterMs;
        // Deleting needs the guest's own word that it is idle, so the provider must not put it to sleep first.
        const providerEndsIt = machine.retention.effect === 'stop';
        const maintainUnused = async (deadlineAt?: number) => {
            const renewAt = await maintainNativeLifetime(deadlineAt);
            if (asleep) throw new UnusedComputerAsleep();
            return renewAt;
        };
        const waitUntilUnusedExpiry = async () => {
            try {
                const fresh = await waitForIdle({ machine, bridge, duration, signal: options.signal,
                    isCurrent, onActivity: kind => { answered = true; publishActivity(options, machine, kind); },
                    onNotReady: async error => {
                        if (answered) return false;
                        publishActivity(options, machine, 'unknown');
                        // Its provider gives it one full time to get ready. Asking again gives it no more.
                        if (!renewal) await maintainUnused();
                        const endsAt = renewal?.result.kind === 'renewed' ? renewal.result.nativeExpiry : undefined;
                        if (await waitForChangeOrDeadline({ waitForChange: async signal => { await bridge.waitForChange(signal); },
                            signal: options.signal, remainingMs: endsAt === undefined ? undefined : Math.max(0, endsAt - Date.now()) }) !== 'deadline') return true;
                        // Nothing announces the end of a computer that was never online, so its provider is asked from here on.
                        throw providerEndsIt ? new UnusedComputerAsleep() : error;
                    },
                    ...(params.renew ? {
                        onWait: async (idleUntil?: number) => {
                            wantedUntil = providerEndsIt ? idleUntil : undefined;
                            return await maintainUnused(wantedUntil);
                        },
                        // Without an answer the last one stands: work may go on there, or its time is over already.
                        onLostCoverage: async () => { renewal = undefined; await maintainUnused(); },
                    } : {}) });
                if (!('evidence' in fresh)) throw new ManagedMachineControllerError('admission_unavailable');
                return fresh;
            } catch (error) {
                if (error instanceof UnusedComputerAsleep) return null;
                throw error;
            }
        };
        const fresh = await waitUntilUnusedExpiry();
        // A lost guest channel during delayed native lapse is a coverage change.
        // The same unused owner restores the native TTL before settling its failure.
        const observationBridge: ManagedGuestActivityTransport = params.renew ? {
            read: (machine, signal) => bridge.read(machine, signal),
            confirmIdle: (machine, signal) => bridge.confirmIdle(machine, signal),
            reopen: machine => bridge.reopen(machine),
            dispose: () => bridge.dispose?.() ?? Promise.resolve(),
            waitForChange: async signal => {
                try { return await bridge.waitForChange(signal); }
                catch (error) {
                    assertLive(signal);
                    if (!isUnavailableGuestActivity(error)) throw error;
                    return 'activity';
                }
            },
        } : bridge;
        return { ...prepared(fresh ? { kind: 'retention', evidence: fresh.evidence } : purpose), bridge: observationBridge,
            ...(params.renew ? { onActivityChange: async () => await waitUntilUnusedExpiry() !== null } : {}) };
    } catch (error) {
        await bridge.dispose?.();
        throw error;
    }
}

type ManagedIntentReconciliation = ManagedMachineReconciliationInput & Readonly<{
    nativeExecWake?: true;
    onDeleteWarning?: (warning: ManagedDeleteTailnetWarningV1) => void;
}>;

/** One live admitted Action, one exact retained native resource, no replay queue. */
export async function reconcileManagedIntent(params: ManagedIntentReconciliation): Promise<ManagedMachineFullV1> {
    const machine = await runManagedIntent(params);
    await retireManagedMachineProviderState(machine, {
        credentials: params.input.credentials, serverUrl: params.input.serverUrl,
        context: params.options.context, signal: params.options.signal,
    });
    return machine;
}

async function runManagedIntent(params: ManagedIntentReconciliation): Promise<ManagedMachineFullV1> {
    let machine = params.machine;
    const { client, options } = params;
    let bridge = params.input.managedGuestActivity;
    let draining = false;
    let submitted = false;
    let submitSent = false;
    let releaseDrain = !machine.submittedNativeEffect;
    const admittedMachine = machine;
    let drainMachine = machine;
    const publishSettledNativeOperation = (before: ManagedMachineFullV1, after: ManagedMachineFullV1,
        outstanding: NonNullable<ManagedMachineFullV1['submittedNativeEffect']>) =>
        publishSettledManagedNativeOperation(options.context, before, after, outstanding);
    const reportIntent = async (report: unknown): Promise<ManagedMachineFullV1> => {
        try { return await client.row('report-intent', report, null); }
        catch (error) {
            const outstanding = machine.submittedNativeEffect;
            if (!outstanding || outstanding.intent === 'rebuild'
                || !isUncertainManagedControllerRequest(error)) throw error;
            // A lost reply or another observer can leave this exact intent
            // already settled. Recover Home's fact once, without replaying
            // native IO or the report; current owns exact-request correlation.
            let current: ManagedMachineFullV1;
            try {
                current = await client.row('current', {
                    ...buildSubmittedManagedIntentCorrelation(machine, outstanding), nativeRole: 'inspect',
                }, null);
            } catch { throw error; }
            if (publishSettledManagedNativeOperation(undefined, machine, current, outstanding) !== true) throw error;
            return current;
        }
    };
    /**
     * An immediate Delete ends here and the provider wasn't asked. The Home has to know: otherwise the managing computer
     * would take it up again, after a Stop or for a look that finds nothing. When this computer itself ends, it should.
     */
    const recordDeleteNotAsked = async (code: string): Promise<void> => {
        if (params.action !== MANAGED_DELETE_ACTION_ID_V1 || machine.creationState !== 'active' || machine.desired !== 'delete'
            || machine.desiredWhen !== 'now' || options.signal?.aborted) return;
        // Asking takes a resource or a handle. Without either, one that is submitted was never asked for.
        if (machine.submittedNativeEffect && (machine.resource || machine.nativeOperationRef || machine.submittedNativeEffect.intent !== 'delete')) return;
        try {
            if (!machine.submittedNativeEffect) {
                const submission = await client.submitIntent(machine);
                if (!submission.submitted) return;
                machine = submission.machine;
            }
            if (machine.submittedNativeEffect) await reportIntent({ ...buildSubmittedManagedIntentCorrelation(machine, machine.submittedNativeEffect), result: { kind: 'refused', code } });
        } catch (error) {
            logger.warn('[MANAGED MACHINE] Home did not record that a Delete ended', projectActionFailureCauseV1(error, params.action));
        }
    };
    try {
        client.assertConnection(machine);
        const publishMachine = () => options.context?.operationOwnerUpdate?.update({ domainRef: { kind: 'managedMachine', id: machine.id,
            controller: machine.controller, ...(machine.resource ? { resource: machine.resource } : {}) } });
        publishMachine();
        if (params.action === 'machines.managed.delete' && machine.desired === 'delete'
            && machine.allocation === 'confirmed-absent') return machine;
        let effectContext = options.context;
        // Acquisition recovery and Remove use one native correlation reader.
        let nativeOwner: ReturnType<typeof createManagedNativeInvocation> | undefined;
        const native = () => {
            if (nativeOwner) return nativeOwner;
            const created = createManagedNativeInvocation({ ...params,
                options: { ...options, get context() { return effectContext; } } }, () => machine);
            return nativeOwner = params.action !== MANAGED_DELETE_ACTION_ID_V1 && params.action !== MANAGED_POWER_SET_ACTION_ID_V1 ? created : { ...created,
                invoke: withManagedControlConnections(created.invoke, () => machine, resolveManagedControlConnections(machine,
                    { credentials: params.input.credentials, serverUrl: params.input.serverUrl, context: options.context })) };
        };
        // Home's Delete admission can replace the cleanup diagnostic without releasing native ownership.
        const canceledCleanup = params.action === 'machines.managed.delete'
            && machine.creationState === 'canceled' && machine.desired === 'delete' && machine.desiredWhen === 'now'
            && machine.archivedAt === undefined;
        if (params.action === MANAGED_DELETE_ACTION_ID_V1) {
            machine = await prepareManagedMachineDeleteIntent({ machine, requestId: options.requestId,
                provisioner: native().contribution.definition, home: client, invoke: native().invoke, signal: options.signal });
            if (machine.allocation === 'confirmed-absent') return machine;
            // The look can find the resource; a later inspection settles this operation by it.
            publishMachine();
        }
        const pendingCleanup = machine.allocation === 'may-exist' && !machine.resource && Boolean(machine.nativeOperationRef)
            && (machine.desired === 'delete' || params.action === 'machines.managed.inspect' && machine.submittedNativeEffect?.intent === 'delete');
        if ((params.action !== 'machines.managed.inspect' && machine.creationState !== 'active' && !canceledCleanup)
            || (!pendingCleanup && (machine.allocation !== 'bound' || !machine.resource))) throw new ManagedMachineControllerError('native_resource_unavailable');
        if (pendingCleanup) {
            const retained = machine.nativeOperationRef!;
            if (!native().contribution.definition.reconciliation) throw new ManagedMachineControllerError('provider_unavailable');
            if (retained.contributionRef.pluginId !== machine.launch.provider.pluginId
                || retained.contributionRef.localId !== machine.launch.provider.localId
                || retained.schemaVersion !== machine.launch.schemaVersion) throw new ManagedMachineControllerError('resource_mismatch');
        }
        const reconcileOutstanding = async (outstanding: NonNullable<ManagedMachineFullV1['submittedNativeEffect']>) => {
            const correlation = buildSubmittedManagedIntentCorrelation(machine, outstanding);
            // A bound resource's retained operation is deletion custody. An
            // unbound allocation still carries its acquisition/cleanup identity.
            if (params.action === 'machines.managed.delete' && outstanding.intent === 'delete' && machine.resource && machine.nativeOperationRef) {
                const result = MachineProvisionerDestroyResultV1Schema.parse(await native().invoke('destroy', {
                    nativeOperation: machine.nativeOperationRef.value,
                }));
                const reported = await reportIntent({ ...correlation, result,
                    ...(result.kind === 'confirmed' ? { observation: { observedAt: Date.now(), availability: 'absent' as const } } : {}),
                });
                assertManagedDeleteNativeResult(result);
                return { machine: reported, deleteResult: result };
            }
            if (outstanding.intent === 'delete' && !machine.resource && machine.nativeOperationRef
                && native().contribution.definition.reconciliation?.cleanup) {
                const observed = MachineProvisionerCleanupObservationV1Schema.parse(await native().invoke('cleanup', {
                    nativeOperation: machine.nativeOperationRef.value,
                }));
                let result: ReturnType<typeof MachineProvisionerDestroyResultV1Schema.parse> = observed.kind === 'confirmed'
                    ? { kind: 'confirmed' } : { kind: 'unknown', code: observed.kind === 'unknown' ? observed.code : 'native_cleanup_unconfirmed' };
                const continuesCleanup = observed.kind === 'retryable' && params.action === MANAGED_DELETE_ACTION_ID_V1
                    && machine.desired === 'delete' && (outstanding.intentRevision === machine.intentRevision
                        || (!options.policyPurpose && machine.desiredWhen === 'now'));
                if (continuesCleanup) {
                    // The leaf qualified an exact idempotent continuation from
                    // fresh native facts. Reuse the original current submission;
                    // ordinary inspect and unqualified uncertainty never replay.
                    result = MachineProvisionerDestroyResultV1Schema.parse(await native().invoke('destroy', {
                        nativeOperation: machine.nativeOperationRef.value,
                    }));
                }
                if (observed.kind !== 'unknown') {
                    const reported = await reportIntent({ ...correlation, result,
                        ...(result.kind === 'confirmed' ? { observation: { observedAt: Date.now(), availability: 'absent' } } : {}),
                    });
                    if (continuesCleanup) assertManagedDeleteNativeResult(result);
                    return { machine: reported, deleteResult: continuesCleanup ? result : undefined };
                }
            }
            if (!machine.resource && machine.nativeOperationRef && native().contribution.definition.reconciliation) {
                machine = await reconcileManagedAcquisitionIdentity(params, machine, native());
                if (machine.allocation === 'confirmed-absent' && outstanding.intent === 'delete') {
                    return { machine: await reportIntent({ ...correlation,
                        result: { kind: 'confirmed' }, observation: machine.observation }), deleteResult: undefined };
                }
                if (!machine.resource) return { machine: await reportIntent({ ...correlation,
                    result: { kind: 'unknown', code: 'native_cleanup_unconfirmed' } }), deleteResult: undefined };
                if (params.action === 'machines.managed.inspect') {
                    return { machine: await reportIntent({ ...correlation,
                        result: { kind: 'unknown' }, observation: machine.observation }), deleteResult: undefined };
                }
            }
            return { machine: await reconcileManagedBoundNativeIntent({ machine, resource: machine.resource!, outstanding,
                provisioner: native().contribution.definition, home: {
                    row: async (_path, body) => await reportIntent(body),
                }, invoke: native().invoke }), deleteResult: undefined };
        };
        const observeDelete = () => observeAcceptedManagedDelete(params, machine, async (current, outstanding) => {
            machine = current;
            const observed = (await reconcileOutstanding(outstanding)).machine;
            publishSettledNativeOperation(current, observed, outstanding);
            return observed;
        });
        const settleDeleteObservation = async (result: ReturnType<typeof MachineProvisionerDestroyResultV1Schema.parse>) => {
            if (machine.submittedNativeEffect) assertManagedDeleteNativeResult(result);
            if (canObserveAcceptedManagedDelete(machine, result)) machine = await observeDelete();
        };
        if (params.action === 'machines.managed.inspect') {
            const outstanding = machine.submittedNativeEffect;
            if (!outstanding) return machine;
            const observed = (await reconcileOutstanding(outstanding)).machine;
            publishSettledNativeOperation(machine, observed, outstanding);
            return observed;
        }
        const localEffect = !machine.controller && options.policyPurpose?.kind === 'retention' && machine.desired === 'stop'
            && machine.enrolledMachineId === params.input.controller.machineId
            ? machine.reviewedFacts?.retentionCapabilities.guestLocalStop : undefined;
        const localStop = localEffect ? await params.input.managedGuestLocalStop?.prepare(localEffect, options.signal) : null;
        const nativeIntent = (current: ManagedMachineFullV1) => options.policyPurpose
            ? resolvePolicyNativeIntent(current, native().contribution.definition.retention.supportedIntents) : current.desired;
        if (!localStop && !native().contribution.definition.retention.supportedIntents.includes(nativeIntent(machine))) {
            throw new ManagedMachineControllerError('native_intent_unsupported');
        }
        if (machine.desired === 'rebuild' && (!params.rebuild || params.rebuild.managedMachineId !== machine.id
            || !native().contribution.definition.actions.rebuild)) {
            throw new ManagedMachineControllerError('admission_unavailable');
        }
        const retentionPolicy = options.policyPurpose?.kind === 'retention' || (options.policyPurpose?.kind === 'creation-cleanup'
            && options.retentionContinuationRequestId === options.requestId);
        const unusedPolicy = retentionPolicy && machine.retention.kind === 'unused' ? machine.retention : undefined;
        const needsIdle = machine.desiredWhen === 'after-idle' || (unusedPolicy !== undefined && !hasEndedBoundSessionDeletion(machine));
        const idleDuration = unusedPolicy?.afterMs ?? machine.desiredAfterMs ?? 0;
        for (;;) {
            if (needsIdle && !machine.submittedNativeEffect) {
                if (!machine.enrolledMachineId || !['stop', 'suspend', 'delete'].includes(machine.desired)) {
                    throw new ManagedMachineControllerError('admission_unavailable');
                }
                options.context?.operationOwnerUpdate?.update({ progress: {
                    phase: 'managed.intent.waiting-idle', label: 'Waiting for unused machine',
                } });
                bridge ??= createManagedGuestActivityTransport(params.input, options, machine);
                const idleSignal = options.deleteStop?.waitSignal ?? options.signal;
                await waitForIdle({ machine, bridge, duration: idleDuration, signal: idleSignal,
                    isCurrent: async () => await client.readCurrent(machine, undefined, idleSignal) !== null,
                    onActivity: kind => publishActivity(options, machine, kind) });
            }
            let waitingForGuestWork = false;
            const runApproved = async (context?: ActionExecutorContext): Promise<ManagedMachineFullV1> => {
                if (context) {
                    if (context.operationAcceptance?.operationId !== options.context?.operationAcceptance?.operationId
                        || context.signal !== options.signal || context.operationOwnerUpdate !== options.context?.operationOwnerUpdate) {
                        throw new ManagedMachineControllerError('admission_unavailable');
                    }
                    effectContext = context;
                }
                assertLive(options.signal);
                submitSent = true;
                const submission = await client.submitIntent(machine);
                machine = submission.machine;
                client.assertConnection(machine);
                const outstanding = machine.submittedNativeEffect;
                const correlation = outstanding ? buildSubmittedManagedIntentCorrelation(machine, outstanding)
                    : client.correlation(admittedMachine);
                if (!submission.submitted) {
                    // Home retains settlement on this exact rebuild admission;
                    // retrying it cannot replace the already bound child again.
                    if (!outstanding && params.action === 'machines.managed.rebuild' && machine.desired === 'rebuild'
                        && machine.intentRevision === admittedMachine.intentRevision) return machine;
                    // Recovery observes the same native identity; an unknown delivery
                    // is not permission to issue the power/destroy role again.
                    if (outstanding) {
                        const before = machine;
                        const observed = await reconcileOutstanding(outstanding);
                        machine = observed.machine;
                        publishSettledNativeOperation(before, machine, outstanding);
                        if (admittedMachine.desired === 'delete' && observed.deleteResult) await settleDeleteObservation(observed.deleteResult);
                        if (!machine.submittedNativeEffect && outstanding.intentRevision !== admittedMachine.intentRevision) {
                            if (admittedMachine.desired === 'delete' && machine.allocation === 'confirmed-absent'
                                && machine.observation?.availability === 'absent' && machine.id === admittedMachine.id
                                && machine.homeId === admittedMachine.homeId && machine.intentRevision === admittedMachine.intentRevision
                                && isDeepStrictEqual(machine.controller, admittedMachine.controller)
                                && isDeepStrictEqual(machine.resource, admittedMachine.resource)) return machine;
                            if (!await client.readCurrent(admittedMachine)) throw new ManagedMachineControllerError('intent_changed');
                            // Only the still-live new intent re-enters normal fresh
                            // admission. The old native effect is never resubmitted.
                            const retried = await runManagedIntent({ ...params, machine });
                            // The fresh retry can prove the earlier Delete's
                            // outcome too, but present-state retirement cannot.
                            publishSettledNativeOperation(before, retried, outstanding);
                            return retried;
                        }
                    }
                    if (!outstanding || machine.submittedNativeEffect) throw new ManagedMachineControllerError('native_intent_unconfirmed');
                    return machine;
                }
                submitted = true;
                try {
                    assertLive(options.signal);
                } catch (error) {
                    await reportIntent({ ...correlation, result: { kind: 'refused', code: options.signal?.aborted ? 'cancelled' : 'intent_changed' } });
                    throw error;
                }
                const before = machine;
                let refusalReported = false;
                const outcome = await settleManagedNativeIntent({
                    invoke: async () => {
                        options.context?.operationOwnerUpdate?.update({ progress: {
                            phase: 'managed.intent.native-effect', label: describeNativeEffectProgress(machine.desired),
                        } });
                        // Once native IO may have been issued, reopening guest admission
                        // could let new work race a delayed Stop/Delete. Only definite
                        // refusal releases this cause; observed power is separate truth.
                        releaseDrain = false;
                        const idleBridge = bridge;
                        const invocationOptions = needsIdle && idleBridge ? { beforeNativeEffect: async () => {
                            // The incumbent private custody calls this again at
                            // beforeHandlerInvocation, after its async credentials
                            // and currentness reads. Our passive preparation must
                            // not count itself as colocated guest material.
                            options.context?.operationOwnerUpdate?.update({ progress: {
                                phase: 'managed.intent.waiting-idle', label: 'Waiting for unused machine',
                            } });
                            try {
                                assertLive(options.signal);
                                draining = true;
                                drainMachine = machine;
                                const fresh = await idleBridge.confirmIdle(machine, options.signal);
                                if (fresh.kind === 'refused') throw new ManagedMachineControllerError(fresh.code);
                                publishActivity(options, machine, fresh.kind);
                                if (fresh.kind !== 'idle' || remainingIdleDuration(fresh, idleDuration) > 0) {
                                    throw new ManagedMachineControllerError('activity_changed');
                                }
                                assertLive(options.signal);
                            } catch (error) {
                                throw new ManagedMachineNativeEffectGuardRefusal(options.signal?.aborted ? 'cancelled'
                                    : error instanceof ManagedMachineControllerError ? error.code : 'admission_unavailable');
                            }
                            options.context?.operationOwnerUpdate?.update({ progress: {
                                phase: 'managed.intent.native-effect', label: describeNativeEffectProgress(machine.desired),
                            } });
                        } } : undefined;
                        if (localStop) {
                            await invocationOptions?.beforeNativeEffect();
                            await localStop();
                            // Shutdown leaves the dated observation for the next demanded Inspect.
                            return undefined;
                        }
                        if (machine.desired === 'rebuild') {
                            const result = MachineProvisionerRebuildResultV1Schema.parse(await native().invoke('rebuild', {
                                resource: machine.resource!.value, reviewedEffectDigest: params.rebuild!.reviewedEffectDigest,
                            }));
                            if (result.kind === 'refused') releaseDrain = true;
                            return { result };
                        }
                        const io = { ...invocationOptions, signal: options.signal };
                        const effect = machine.desired === 'delete'
                            ? await executeManagedMachineDeleteIntent({ machine, invoke: native().invoke, io: { ...io, beforeDestroy: async invokeGuestRole => {
                                const warning = await logoutManagedDeleteGuest(machine, native(), invokeGuestRole, {
                                    credentials: params.input.credentials, serverUrl: params.input.serverUrl,
                                    context: effectContext, signal: options.signal,
                                });
                                assertLive(options.signal);
                                if (warning) params.onDeleteWarning?.(warning);
                            } } })
                            : await executeManagedMachinePowerIntent({ machine: { ...machine, desired: nativeIntent(machine) }, invoke: native().invoke, io,
                                guestStartup: params.nativeExecWake ? undefined : { transport: native().contribution.definition.bootstrapTransport },
                                waitForObservation: createManagedNativeObservationWait(options.signal) });
                        if (effect.result.kind === 'refused') releaseDrain = true;
                        return effect;
                    },
                    report: async ({ result, observation }) => {
                        machine = result.kind === 'bound' ? await client.reportIssuedRebuildBound(machine, result)
                            : await reportIntent({ ...correlation, result, ...(observation ? { observation } : {}) });
                        if (result.kind === 'refused') refusalReported = true;
                    },
                    onReportFailure: error => logger.warn('[MANAGED MACHINE] Native outcome report failed',
                        projectActionFailureCauseV1(error, params.action)),
                }).catch(async error => {
                    if (error instanceof ManagedMachineNativeEffectGuardRefusal && refusalReported) {
                        submitted = false;
                        releaseDrain = true;
                        if (error.code === 'activity_changed' && bridge) {
                            await bridge.reopen(drainMachine);
                            draining = false;
                            waitingForGuestWork = true;
                        }
                    }
                    throw error;
                });
                if (!outcome) return machine;
                const { result } = outcome;
                const settled = outstanding ? publishSettledNativeOperation(before, machine, outstanding) : undefined;
                if (before.desired !== 'delete' && before.desired !== 'rebuild' && settled !== undefined) {
                    if (!settled) throw new ManagedMachineNativeRefusal('native_intent_unconfirmed');
                    return machine;
                }
                if (result.kind === 'bound') {
                    // Persist replacement identity before ordinary fresh enrollment.
                    // Cancellation or newer intent can stop bootstrap, not erase it.
                    assertLive(options.signal);
                    if (!await client.readCurrent(machine)) throw new ManagedMachineControllerError('intent_changed');
                    await reconcileManagedMachine({ ...params, machine });
                    return await client.row('current', client.correlation(machine));
                }
                if (before.desired === 'delete') await settleDeleteObservation(result);
                if (result.kind !== 'confirmed' && !(before.desired === 'delete' && machine.allocation === 'confirmed-absent'
                    && machine.observation?.availability === 'absent' && !machine.submittedNativeEffect)) throw new ManagedMachineControllerError('native_intent_unconfirmed', undefined,
                    (result.kind === 'refused' || result.kind === 'unknown') && result.nativeCause
                        ? { kind: 'managedNative', nativeCause: result.nativeCause } : undefined);
                return machine;
            };
            try {
                return await (options.runPolicyAction ? options.runPolicyAction(machine, runApproved) : runApproved());
            } catch (error) {
                if (waitingForGuestWork) continue;
                throw error;
            }
        }
    } catch (error) {
        const stopped = options.deleteStop?.pending() === true;
        // A submit the Home refused is its own answer.
        if (stopped || !submitSent) {
            await recordDeleteNotAsked(stopped ? 'cancelled' : error instanceof ManagedMachineControllerError ? error.code : 'native_intent_unconfirmed');
        }
        throw stopped ? new ManagedMachineControllerError('cancelled') : error;
    } finally {
        // The exact guest bridge releases only unused-stop, never user refusal,
        // handoff or shutdown. A submitted effect also retains its native fact.
        try {
            if (draining && releaseDrain) {
                try { await bridge?.reopen(drainMachine); }
                catch (error) { if (!submitted) throw error; }
            }
        } finally { await bridge?.dispose?.(); }
    }
}
