import { signCliMachineInstallationMessage } from '@/api/encryption/native25519';
import { createManagedPolicyCensusProofV1 } from '@happier-dev/protocol/machines/managed/managedPolicySignature';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';

import axios from '@/api/client/credentialAxios';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { Machine } from '@/api/types';
import { isManagedOpaquePresetMachineV1, type ManagedControllerV1, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { doesManagingComputerFinishDeleteV1, isManagedMachineDeleteUnstartedV1, resolveManagedMachinePendingPowerIntentV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import type { ManagedPresetAcquisitionWakeV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { ManagedErrorV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachineControllerError } from '@/machines/managed/controllerErrors';
import { canPrepareManagedRetentionPolicy, hasEndedBoundSessionDeletion, hasSubmittedManagedRetentionEffect,
    MANAGED_MACHINE_POLICY_RETENTION_SATISFIED_ABORT } from '@/machines/managed/managedRetentionPolicy';
import { readRunningManagedDelete } from '@/machines/managed/runningDeletes';
import { logger } from '@/ui/logger';
import type { createDaemonManagedMachineActionAdapter } from './managedMachineActionAdapter';
import {
  isManagedCreationCleanupV1,
  ManagedPolicyCensusInputV1Schema,
  ManagedPolicyCensusOutputV1Schema,
  ManagedPresetRunBindInputV1Schema,
  ManagedPresetRunBindOutputV1Schema,
  MANAGED_PENDING_ACQUISITIONS_HEADER_V1,
  type ManagedPendingAcquisitionWakeV1,
  type ManagedPolicyPurposeV1,
  type ManagedTargetRequesterV1,
} from '@happier-dev/protocol/machines/managed/managedPolicyV1';

const managedPolicyCensusAnswer = answerReader(ManagedPolicyCensusOutputV1Schema);

export type ManagedMachinePolicyCensus = ReturnType<typeof ManagedPolicyCensusOutputV1Schema.parse>;

type PolicySchedulingFacts = Pick<ManagedMachineV1,
    'controller' | 'resource' | 'nativeOperationRef' | 'enrolledMachineId' | 'retention' | 'wakeOnAcceptedMessage'> & Readonly<{
    purpose: ManagedPolicyPurposeV1['kind'];
    origin?: Extract<ManagedPolicyPurposeV1, { kind: 'accepted-input-start' }>['target']['origin'];
}>;

export async function readManagedMachinePolicyCensus(input: Readonly<{
    homeId: string; controller: ManagedControllerV1; custodianAccountId: string;
    privateKey: string | Uint8Array; token: string; serverUrl: string; signal?: AbortSignal;
    managedId?: string; managedIds?: readonly string[]; nativeCredentialManagedId?: string; target?: ManagedTargetRequesterV1;
}>): Promise<ManagedMachinePolicyCensus> {
    input.signal?.throwIfAborted();
    const managedId = input.nativeCredentialManagedId ?? input.managedId;
    const body = ManagedPolicyCensusInputV1Schema.parse({ homeId: input.homeId, controller: input.controller,
        proof: createManagedPolicyCensusProofV1(input, signCliMachineInstallationMessage),
        ...(managedId ? { managedId } : {}),
        ...(input.managedIds ? { managedIds: input.managedIds } : {}),
        ...(input.target ? { target: input.target } : {}),
        ...(input.nativeCredentialManagedId ? { includeNativeCredentialBindings: true } : {}) });
    const response = await axios.post<unknown>(`${input.serverUrl}/v1/machines/managed/controller/policies`, body,
        { headers: { Authorization: `Bearer ${input.token}`, 'Content-Type': 'application/json',
            ...(!body.target && !body.includeNativeCredentialBindings ? { [MANAGED_PENDING_ACQUISITIONS_HEADER_V1]: '1' } : {}) },
            validateStatus: () => true, ...(input.signal ? { signal: input.signal } : {}) });
    input.signal?.throwIfAborted();
    if (response.status < 200 || response.status >= 300) {
        const refusal = ManagedErrorV1Schema.safeParse(response.data);
        throw new ManagedMachineControllerError(refusal.success ? refusal.data.code : 'admission_unavailable', response.status);
    }
    const census = managedPolicyCensusAnswer.parse(response.data);
    const matchesController = (controller: ManagedControllerV1 | undefined) => !controller
        || isDeepStrictEqual(controller, body.controller);
    const isWakeOffer = (machine: ManagedMachineV1) => !body.target && !body.includeNativeCredentialBindings
        && census.targets.some(target => target.origin.kind === 'session-input' && target.managedId === machine.id
            && target.expectedIntentRevision === machine.intentRevision && target.enrolledMachineId === machine.enrolledMachineId
            && isDeepStrictEqual(target.controller, machine.controller));
    const pending = census.pendingAcquisitions ?? [];
    const selected = body.managedIds ? new Set(body.managedIds) : body.managedId ? new Set([body.managedId]) : undefined;
    if ([...census.machines, ...census.targets, ...(census.presetAcquisitions ?? []), ...pending].some(item => item.homeId !== body.homeId)
        || pending.some(item => body.target || body.includeNativeCredentialBindings || !matchesController(item.controller)
            || (selected && !selected.has(item.managedId)))
        || census.machines.some(machine => !matchesController(machine.controller) && !isWakeOffer(machine))
        || census.targets.some(target => !matchesController(target.controller)
            && !census.machines.some(machine => machine.id === target.managedId && isWakeOffer(machine)
                && target.origin.kind === 'session-input' && target.expectedIntentRevision === machine.intentRevision
                && isDeepStrictEqual(target.controller, machine.controller)))
        || census.presetAcquisitions?.some(item => !matchesController(item.controller))) {
        throw new ManagedMachineControllerError('controller_unavailable');
    }
    return census;
}

export async function bindPresetAcquiredMachine(input: Readonly<{
    homeId: string;
    controller: ManagedControllerV1;
    custodianAccountId: string;
    privateKey: string | Uint8Array;
    token: string;
    serverUrl: string;
    runId: string;
    managedId: string;
    enrolledMachineId: string;
    signal?: AbortSignal;
}>): Promise<ReturnType<typeof ManagedPresetRunBindOutputV1Schema.parse>> {
    input.signal?.throwIfAborted();
    const body = ManagedPresetRunBindInputV1Schema.parse({
        homeId: input.homeId,
        controller: input.controller,
        proof: createManagedPolicyCensusProofV1(input, signCliMachineInstallationMessage),
        managedId: input.managedId,
        enrolledMachineId: input.enrolledMachineId,
        runId: input.runId,
    });
    const response = await axios.post<unknown>(`${input.serverUrl}/v1/machines/managed/controller/bind-preset-run`, body, {
        headers: { Authorization: `Bearer ${input.token}`, 'Content-Type': 'application/json' },
        validateStatus: () => true,
        ...(input.signal ? { signal: input.signal } : {}),
    });
    input.signal?.throwIfAborted();
    if (response.status < 200 || response.status >= 300) {
        const refusal = ManagedErrorV1Schema.safeParse(response.data);
        throw new ManagedMachineControllerError(refusal.success ? refusal.data.code : 'admission_unavailable', response.status);
    }
    return ManagedPresetRunBindOutputV1Schema.parse(response.data);
}

/** Scheduling only: the existing native driver owns policy admission, approval and selected waits. */
export function createDaemonManagedMachinePolicyRuntime(params: Readonly<{
    apiMachine?: Pick<ApiMachineClient, 'onUpdate' | 'onConnectionStateChange' | 'onManagedMachinePolicyInvalidated'>;
    executorMachineId?: string;
    /** Local controller prerequisites only; census and native admission still decide authority. */
    isAvailable?: () => boolean;
    /** The incumbent authenticated Machine reader opens published registration readiness. */
    loadMachine?: (machineId: string, signal: AbortSignal) => Promise<Machine | null>;
    readCensus(signal: AbortSignal, managedIds?: readonly string[]): Promise<ManagedMachinePolicyCensus>;
    executePolicy: ReturnType<typeof createDaemonManagedMachineActionAdapter>['executePolicy'];
    reconcileObservation?: ReturnType<typeof createDaemonManagedMachineActionAdapter>['reconcileObservation'];
    reconcileNativeCredentials?: (machine: ManagedMachineV1, signal: AbortSignal) => Promise<void>;
    supportsNativeLifetimeRenewal?: (machine: ManagedMachineV1, signal: AbortSignal) => Promise<boolean>;
    /** Acquires and binds a preset sandbox for admitted work. */
    acquirePresetForRun?: (wake: ManagedPresetAcquisitionWakeV1, signal: AbortSignal) => Promise<void>;
    acquirePendingCreation?: (wake: ManagedPendingAcquisitionWakeV1, signal: AbortSignal) => Promise<void>;
    onSettled?: () => void;
    onUnavailable?: (error: unknown) => void;
}>) {
    const lifetime = new AbortController();
    // These are actual outstanding driver lifetimes, not a copied activity or intent store.
    const active = new Map<string, { signature: PolicySchedulingFacts; cancel: AbortController; task: Promise<void>;
        retentionRequestId?: string }>();
    const activeAcquisitions = new Map<string, { wake?: ManagedPendingAcquisitionWakeV1; cancel: AbortController; task: Promise<void> }>();
    let stopped = false;
    let changed = false;
    let currentnessRequested = false;
    let observationRefreshRequested = true;
    let nativeInvalidations: Set<string> | null = new Set();
    let schedulingInvalidations: Set<string> | null = new Set();
    // Enrollment is unique. Keep both directions so guest changes select the
    // owning row and missing/replaced rows withdraw the old guest mapping.
    const managedIdByEnrolledMachineId = new Map<string, string>();
    const enrollments = new Map<string, string>();
    let pump: Promise<void> | null = null;
    const abortPolicy = (managedId: string, cancel: AbortController, reasonCode:
        'retention_satisfied' | 'policy_replaced' | 'policy_target_missing' | 'controller_unavailable'
        | 'policy_runtime_stopped', reason?: unknown) => {
        if (cancel.signal.aborted) return;
        try { logger.warnLocalFile('[managed-policy.abort]', { managedId, reasonCode }); } catch { /* Diagnostic only. */ }
        cancel.abort(reasonCode === 'retention_satisfied' ? MANAGED_MACHINE_POLICY_RETENTION_SATISFIED_ABORT : reason);
    };
    const reconcile = async (census: ManagedMachinePolicyCensus, schedulingIds: ReadonlySet<string> | null,
        nativeManagedIds: ReadonlySet<string> | null, managedIds: ReadonlySet<string> | null, refreshObservations: boolean) => {
        const retentionContinuations = new Map(census.retentionContinuations?.map(item => [item.managedId, item.requestId]));
        const firstWakeTargets = new Map<string, ManagedMachinePolicyCensus['targets'][number]>();
        for (const target of census.targets) {
            const { managedId } = target;
            const incumbent = active.get(managedId);
            // The census can reorder waiters while the same Ask is open.
            if (!firstWakeTargets.has(managedId) || incumbent && !incumbent.cancel.signal.aborted
                && isDeepStrictEqual(incumbent.signature.origin, target.origin)) {
                firstWakeTargets.set(managedId, target);
            }
        }
        if (managedIds === null) {
            managedIdByEnrolledMachineId.clear();
            enrollments.clear();
        } else for (const id of managedIds) {
            const enrolledId = enrollments.get(id);
            if (enrolledId && managedIdByEnrolledMachineId.get(enrolledId) === id) managedIdByEnrolledMachineId.delete(enrolledId);
            enrollments.delete(id);
        }
        const isForeign = (machine: ManagedMachineV1) => params.executorMachineId !== undefined
            && !!machine.controller && machine.controller.machineId !== params.executorMachineId;
        for (const machine of census.machines) if (machine.enrolledMachineId && !isForeign(machine)) {
            enrollments.set(machine.id, machine.enrolledMachineId);
            managedIdByEnrolledMachineId.set(machine.enrolledMachineId, machine.id);
        }
        const current = new Set<string>();
        async function reconcileRow(machine: ManagedMachineV1) {
            const foreign = isForeign(machine);
            const prior = active.get(machine.id);
            if (!foreign && prior?.signature.purpose === 'accepted-input-start' && !prior.cancel.signal.aborted
                && params.executorMachineId !== undefined && machine.controller?.machineId === params.executorMachineId
                && prior.signature.controller && prior.signature.controller.machineId !== params.executorMachineId
                && machine.enrolledMachineId === prior.signature.enrolledMachineId && !machine.archivedAt
                && isDeepStrictEqual(machine.resource, prior.signature.resource)) {
                // Publication of this driver's claim can beat the admission response.
                current.add(machine.id);
                return;
            }
            if (foreign && !firstWakeTargets.has(machine.id)) return;
            const continuationRequestId = retentionContinuations.get(machine.id);
            // An admitted retention driver keeps its own Delete while it is here.
            // After a restart, the managing computer resumes the same request as cleanup.
            const unstartedDelete = doesManagingComputerFinishDeleteV1(machine) && isManagedMachineDeleteUnstartedV1(machine)
                && (continuationRequestId === undefined || active.get(machine.id)?.retentionRequestId !== continuationRequestId);
            const canceledCleanup = isManagedCreationCleanupV1(machine) || unstartedDelete
                // Started here, it stays this driver's until it has ended.
                || machine.creationState === 'active' && machine.desired === 'delete'
                    && active.get(machine.id)?.signature.purpose === 'creation-cleanup';
            const opaque = isManagedOpaquePresetMachineV1(machine);
            const bound = machine.allocation === 'bound' && (opaque || machine.resource !== undefined);
            if (machine.archivedAt !== undefined || !(bound || canceledCleanup
                && (opaque || machine.allocation === 'may-exist' && machine.nativeOperationRef))) return;
            if (machine.creationState !== 'active' && !canceledCleanup) return;
            let renewalEligible: boolean | undefined;
            // A controller may have missed host/native power changes while down.
            // Inspect once at this connection boundary, never on our own report push.
            if (!foreign && refreshObservations && machine.controller && machine.creationState === 'active' && bound
                && params.reconcileObservation) {
                try {
                    machine = await params.reconcileObservation(machine, lifetime.signal, eligible => { renewalEligible = eligible; });
                } catch (error) {
                    lifetime.signal.throwIfAborted();
                    params.onUnavailable?.(error);
                }
                lifetime.signal.throwIfAborted();
            }
            const scheduleNew = schedulingIds === null || schedulingIds.has(machine.id);
            if (!foreign && scheduleNew && machine.creationState === 'active' && bound
                && (nativeManagedIds === null || nativeManagedIds.has(machine.id))) {
                try {
                    await params.reconcileNativeCredentials?.(machine, lifetime.signal);
                } catch (error) {
                    lifetime.signal.throwIfAborted();
                    params.onUnavailable?.(error);
                }
            }
            const target = !canceledCleanup && machine.wakeOnAcceptedMessage
                ? firstWakeTargets.get(machine.id) : undefined;
            let purpose: ManagedPolicyPurposeV1 | null;
            try {
                purpose = canceledCleanup ? { kind: 'creation-cleanup' } : target
                    ? { kind: 'accepted-input-start', target }
                    : machine.retention.kind !== 'until-delete' || (renewalEligible ?? await params.supportsNativeLifetimeRenewal?.(machine, lifetime.signal))
                        ? { kind: 'retention' } : null;
            } catch (error) {
                lifetime.signal.throwIfAborted();
                // This census still has the row. A failed lookup leaves its incumbent in place.
                current.add(machine.id);
                params.onUnavailable?.(error);
                return;
            }
            if (!purpose) return;
            const localGuestPolicy = !machine.controller && machine.enrolledMachineId === params.executorMachineId;
            // Account daemons may observe a resource for accepted input. Its
            // unassigned retention still belongs to the enrolled guest.
            if (purpose.kind === 'retention' && !machine.controller && !localGuestPolicy) return;
            current.add(machine.id);
            // Intent revisions created by this same driver do not cancel its
            // native completion. A replaced native resource or enrollment does
            // retire its held lifetime. Exact row currentness stays in the driver.
            const signature: PolicySchedulingFacts = { controller: machine.controller, resource: machine.resource,
                // A bound resource's Delete handle is progress owned by this
                // driver. Only an unbound allocation uses it as native identity.
                nativeOperationRef: machine.resource ? undefined : machine.nativeOperationRef,
                enrolledMachineId: machine.enrolledMachineId, retention: machine.retention,
                wakeOnAcceptedMessage: machine.wakeOnAcceptedMessage, purpose: purpose.kind,
                ...(purpose.kind === 'accepted-input-start' ? { origin: purpose.target.origin } : {}) };
            const runningDelete = unstartedDelete ? readRunningManagedDelete(machine.homeId, machine.id) : undefined;
            if (runningDelete) {
                // Usually their own request is still at it. Look again when it has ended.
                if (prior && prior.signature.purpose !== 'creation-cleanup') abortPolicy(machine.id, prior.cancel, 'policy_replaced');
                void runningDelete.then(() => notifyChanged({ managedIds: [machine.id] }));
                return;
            }
            const canPrepareRetention = canPrepareManagedRetentionPolicy(machine, continuationRequestId);
            // Home publishes an admitted retention Delete before native submission.
            // Preserve that request's incumbent while a replacement still withdraws it.
            const continuesIncumbentRetention = continuationRequestId !== undefined
                && prior?.retentionRequestId === continuationRequestId;
            if (purpose.kind === 'retention' && !machine.submittedNativeEffect && !canPrepareRetention && !continuesIncumbentRetention) {
                if (prior) abortPolicy(machine.id, prior.cancel, 'policy_replaced');
                return;
            }
            // Native Stop, or Suspend where that is how the provider parks, satisfies a Stop policy until compute runs again.
            // Manual retirement above retains its cancellation outcome even
            // when the same census already observes that manual power-down.
            if (purpose.kind === 'retention' && machine.retention.kind !== 'until-delete'
                && machine.retention.effect === 'stop' && !machine.submittedNativeEffect
                && machine.observation?.availability === 'present' && (machine.observation.power === 'stopped' || machine.observation.power === 'suspended')) {
                if (prior) abortPolicy(machine.id, prior.cancel, 'retention_satisfied');
                return;
            }
            // Observed satisfaction and manual retirement precede reuse of an
            // outstanding driver lifetime with unchanged scheduling inputs.
            if (prior && isDeepStrictEqual(prior.signature, signature) && !prior.cancel.signal.aborted) return;
            const pendingPower = resolveManagedMachinePendingPowerIntentV1(machine);
            const finishesPowerOff = purpose.kind === 'accepted-input-start' && prior?.signature.purpose === 'retention'
                && (pendingPower === 'stop' || pendingPower === 'suspend');
            // A wake follows the power-off it was sent during. Cancelling that
            // driver would leave its native outcome unobserved and the wake unconfirmed.
            if (prior && !finishesPowerOff) abortPolicy(machine.id, prior.cancel, 'policy_replaced');
            // Controller publications only recheck an incumbent's currentness.
            // They cannot admit new work, including after that work has failed.
            if (!scheduleNew) return;
            const continuesRetention = hasSubmittedManagedRetentionEffect(machine, continuationRequestId);
            // Manual Stop/Suspend/Delete owns its entire intent, including the
            // admission-to-submission gap. Incumbent native completion stays
            // above; only Home-admitted retention custody may resume below.
            if (purpose.kind === 'retention' && !canPrepareRetention) return;
            // Ordinary unused retention needs positive guest evidence. An ended bound Session
            // authorizes Delete through Home, and a submitted policy effect already owns its continuation.
            if (purpose.kind === 'retention' && machine.retention.kind === 'unused' && !continuesRetention
                && !hasEndedBoundSessionDeletion(machine)) {
                if (!machine.enrolledMachineId) return;
                // A requester guest has no custodian-readable private Machine
                // state. Its exact registered RPC supplies readiness/activity;
                // registration and activity changes wake the existing row feed.
                if (!localGuestPolicy && (!machine.enrollmentAccountId || machine.enrollmentAccountId === machine.custodianAccountId)) {
                    let guest: Machine | null | undefined;
                    try {
                        guest = await params.loadMachine?.(machine.enrolledMachineId, lifetime.signal);
                    } catch (error) {
                        lifetime.signal.throwIfAborted();
                        params.onUnavailable?.(error);
                        return;
                    }
                    lifetime.signal.throwIfAborted();
                    // ApiMachine publishes running only after core RPC registration.
                    // Presence alone (or retained running state while offline) is insufficient.
                    if (!guest || guest.id !== machine.enrolledMachineId || guest.active !== true
                        || guest.revokedAt != null || guest.replacedByMachineId
                        || guest.daemonState?.status !== 'running') return;
                }
            }
            const cancel = new AbortController();
            const onStop = () => abortPolicy(machine.id, cancel, 'policy_runtime_stopped', lifetime.signal.reason);
            lifetime.signal.addEventListener('abort', onStop, { once: true });
            if (lifetime.signal.aborted) onStop();
            const retentionRequestId = purpose.kind === 'retention' ? randomUUID() : undefined;
            const entry = { signature, cancel, task: Promise.resolve(),
                ...(retentionRequestId ? { retentionRequestId } : {}) };
            entry.task = (async () => {
                try {
                    await prior?.task;
                    cancel.signal.throwIfAborted();
                    await params.executePolicy({ machine, purpose, signal: cancel.signal,
                        ...(retentionRequestId ? { retentionRequestId } : {}),
                        ...(continuationRequestId ? { retentionContinuationRequestId: continuationRequestId } : {}) });
                } catch (error) {
                    if (!cancel.signal.aborted) params.onUnavailable?.(error);
                } finally {
                    lifetime.signal.removeEventListener('abort', onStop);
                    if (active.get(machine.id) === entry) active.delete(machine.id);
                    params.onSettled?.();
                }
            })();
            active.set(machine.id, entry);
        }
        // Rows can dispatch independently. Join even failed reconciliations before
        // the pump applies another census or withdraws any missing policies.
        const results = await Promise.allSettled(census.machines.map(reconcileRow));
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
        for (const id of managedIds ?? active.keys()) {
            const entry = active.get(id);
            if (entry && !current.has(id)) abortPolicy(id, entry.cancel, 'policy_target_missing');
        }
        const currentAcquisitions = new Set<string>();
        const recordAcquisition = (key: string, run: (signal: AbortSignal) => Promise<void>, wake?: ManagedPendingAcquisitionWakeV1) => {
            currentAcquisitions.add(key);
            if (activeAcquisitions.has(key) || (wake && schedulingIds !== null && !schedulingIds.has(wake.managedId))) return;
            const cancel = new AbortController();
            const onStop = () => cancel.abort(lifetime.signal.reason);
            lifetime.signal.addEventListener('abort', onStop, { once: true });
            if (lifetime.signal.aborted) onStop();
            const entry = { wake, cancel, task: Promise.resolve() };
            activeAcquisitions.set(key, entry);
            entry.task = (async () => {
                try {
                    cancel.signal.throwIfAborted();
                    await run(cancel.signal);
                } catch (error) {
                    if (!cancel.signal.aborted) params.onUnavailable?.(error);
                } finally {
                    lifetime.signal.removeEventListener('abort', onStop);
                    if (activeAcquisitions.get(key) === entry) activeAcquisitions.delete(key);
                    params.onSettled?.();
                }
            })();
        };
        const { acquirePresetForRun, acquirePendingCreation } = params;
        if (acquirePresetForRun) {
            for (const wake of census.presetAcquisitions ?? []) {
                recordAcquisition(`run:${wake.runId}`, signal => acquirePresetForRun(wake, signal));
            }
        }
        if (acquirePendingCreation) {
            for (const wake of census.pendingAcquisitions ?? []) {
                recordAcquisition(`creation:${wake.managedId}`, signal => acquirePendingCreation(wake, signal), wake);
            }
        }
        // Registration removes the pending wake while the same incumbent still reports its final observation.
        for (const machine of census.machines) {
            const key = `creation:${machine.id}`;
            const wake = activeAcquisitions.get(key)?.wake;
            if (wake && machine.enrolledMachineId && machine.creationState === 'active' && machine.desired === 'start'
                && !machine.archivedAt && machine.intentRevision === wake.expectedIntentRevision
                && isDeepStrictEqual(machine.controller, wake.controller)) currentAcquisitions.add(key);
        }
        for (const [key, entry] of activeAcquisitions) {
            if ((managedIds === null || (entry.wake && managedIds.has(entry.wake.managedId)))
                && !currentAcquisitions.has(key) && !entry.cancel.signal.aborted) {
                entry.cancel.abort();
            }
        }
    };
    const runPump = (): Promise<void> => {
        if (pump) return pump;
        pump = (async () => {
            while (changed && !stopped) {
                changed = false;
                const schedulingIds = schedulingInvalidations;
                schedulingInvalidations = new Set();
                // Coalesced publications can recheck more incumbents without
                // widening which rows the scheduling notification can admit.
                const managedIds = currentnessRequested && schedulingIds !== null
                    ? new Set([...schedulingIds, ...active.keys(), ...[...activeAcquisitions.values()].flatMap(entry => entry.wake ? [entry.wake.managedId] : [])]) : schedulingIds;
                currentnessRequested = false;
                const refreshObservations = observationRefreshRequested;
                observationRefreshRequested = false;
                const nativeManagedIds = nativeInvalidations;
                nativeInvalidations = new Set();
                try {
                    if (params.isAvailable?.() === false) {
                        for (const [id, entry] of active) abortPolicy(id, entry.cancel, 'controller_unavailable');
                        for (const entry of activeAcquisitions.values()) {
                            if (!entry.cancel.signal.aborted) entry.cancel.abort();
                        }
                        continue;
                    }
                    if (managedIds?.size === 0) continue;
                    const census = await params.readCensus(lifetime.signal, managedIds ? [...managedIds] : undefined);
                    lifetime.signal.throwIfAborted();
                    await reconcile(census, schedulingIds, nativeManagedIds, managedIds, refreshObservations);
                } catch (error) {
                    // A failed read does not withdraw an admitted origin.
                    // Keep its held Ask/native owner; a successful census or
                    // runtime stop retires it, and effect admission stays fresh.
                    if (!stopped) params.onUnavailable?.(error);
                }
            }
        })().finally(() => { pump = null; if (changed && !stopped) runPump(); });
        return pump;
    };
    const notifyChanged = ({ recheckIncumbents = false, managedIds, nativeManagedIds = managedIds }: Readonly<{
        recheckIncumbents?: boolean;
        managedIds?: readonly string[];
        nativeManagedIds?: readonly string[];
    }> = {}) => {
        if (stopped || (managedIds?.length === 0 && (!recheckIncumbents || (active.size === 0 && activeAcquisitions.size === 0)))) return;
        changed = true;
        currentnessRequested ||= recheckIncumbents;
        if (observationRefreshRequested || !managedIds) schedulingInvalidations = null;
        else for (const id of managedIds) schedulingInvalidations?.add(id);
        if (!nativeManagedIds) nativeInvalidations = null;
        else for (const id of nativeManagedIds) nativeInvalidations?.add(id);
        return runPump();
    };
    const readEnrolledManagedIds = (machineIds: readonly string[]) =>
        machineIds.flatMap(machineId => {
            const managedId = managedIdByEnrolledMachineId.get(machineId);
            return managedId ? [managedId] : [];
        });
    const subscriptions: Array<() => void> = [];
    if (params.apiMachine) {
        subscriptions.push(params.apiMachine.onManagedMachinePolicyInvalidated(change => {
            if (!change) notifyChanged();
            else if (change.kind === 'currentness') notifyChanged({ managedIds: [], recheckIncumbents: true });
            else {
                const nativeManagedIds = change.kind === 'managed' ? change.managedIds : [];
                notifyChanged({ managedIds: [...nativeManagedIds, ...readEnrolledManagedIds(change.machineIds ?? [])],
                    nativeManagedIds, recheckIncumbents: change.currentness });
            }
        }));
        subscriptions.push(params.apiMachine.onUpdate((update, managedWakeId) => {
            const body = update.body;
            if (body.t === 'update-machine') {
                notifyChanged({ managedIds: readEnrolledManagedIds([body.machineId]), nativeManagedIds: [] });
            } else if ((body.t === 'pending-changed' || body.t === 'automation-run-updated') && (managedWakeId || active.size > 0)) {
                const nativeManagedIds = managedWakeId ? [managedWakeId] : [];
                const managedIds = [...nativeManagedIds];
                // A retargeted or withdrawn origin can also retire a different held target.
                for (const [id, { signature: { origin } }] of active) {
                    if (body.t === 'pending-changed'
                        ? origin?.kind === 'session-input' && origin.session.sessionId === (body.sessionId ?? body.sid)
                        : (origin?.kind === 'workflow-assignment' && origin.runId === body.runId)
                            || (origin?.kind === 'reply-handoff' && origin.runId === body.runId)
                            || (origin?.kind === 'context-delivery' && origin.delivery.runId === body.runId)) managedIds.push(id);
                }
                notifyChanged({ managedIds, nativeManagedIds });
            }
        }));
        subscriptions.push(params.apiMachine.onConnectionStateChange(state => {
            if (state.phase === 'online') {
                observationRefreshRequested = true;
                notifyChanged();
            }
        }));
    }
    return {
        notifyChanged(currentnessOnly = false, managedIds?: readonly string[]) {
            return notifyChanged(currentnessOnly ? { managedIds: [], recheckIncumbents: true } : { managedIds });
        },
        async stop() {
            stopped = true;
            for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
            lifetime.abort();
            await pump;
            await Promise.all([
                ...[...active.values()].map(entry => entry.task),
                ...[...activeAcquisitions.values()].map(entry => entry.task),
            ]);
        },
    };
}
