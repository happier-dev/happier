import type { JsonValue, QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { ManagedMachineFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ManagedDeleteTailnetWarningV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { MachineReachabilityObservationV1 } from '@happier-dev/protocol/machines/reachability/machineReachabilityPostureV1';
import { MachineProvisionerDestroyResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { isManagedProviderResourceObservationAuthoritativeV1, ProviderObservationV1Schema, type ProviderObservationV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { isQualifiedConnectedAccountProfileActiveV4 } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import type { ConnectedAccountPurposeTargetSource } from '../../connectedAccounts/purposeInventory.js';
import { reconcileManagedAcquisitionIdentity, settleManagedNativeIntent, type ManagedMachineReconciliation, type ManagedReconciliationReportHome,
    type ManagedNativeInvocation, type ManagedNativeInvocationIO } from './reconcile.js';
import { ManagedMachineControllerError, ManagedMachineNativeEffectGuardRefusal } from './controllerErrors.js';
import { createManagedNativeObservationWait } from './nativeObservationWait.js';

/** Only the exact guest's already opened publication can name a leftover node. */
export function projectManagedDeleteTailnetWarning(daemonState: Readonly<{ reachability?: Pick<MachineReachabilityObservationV1, 'privateNetworks'> }> | null | undefined): ManagedDeleteTailnetWarningV1 | undefined {
    const network = daemonState?.reachability?.privateNetworks.find(candidate =>
        'kind' in candidate.provider && candidate.provider.kind === 'builtin' && candidate.provider.id === 'tailscale');
    if (network?.dnsName && network.state !== 'needsAuth') {
        return { code: 'tailscale_logout_unconfirmed', node: network.dnsName };
    }
}

/** Recover uncertain acquisition identity before claiming Delete; an issued Delete keeps its cleanup custody. */
export async function prepareManagedMachineDeleteIntent(input: Readonly<Pick<ManagedMachineReconciliation, 'requestId' | 'provisioner' | 'signal'> & {
    machine: ManagedMachineFullV1;
    home: ManagedReconciliationReportHome;
    invoke: ManagedNativeInvocation;
}>): Promise<ManagedMachineFullV1> {
    const { machine } = input;
    if (machine.desired !== 'delete' || machine.desiredWhen !== 'now' || machine.allocation !== 'may-exist'
        || machine.resource || machine.submittedNativeEffect?.intent === 'delete') return machine;
    const current = await reconcileManagedAcquisitionIdentity({ ...input, action: 'machines.managed.delete' }, machine, input.invoke);
    // One uncertain look keeps a handle that was good before it; only repeated uncertainty refuses.
    if (!current.resource && current.allocation !== 'confirmed-absent'
        && (machine.recovery && current.recovery || !current.nativeOperationRef)) {
        const nativeCause = current.observation?.nativeCause;
        throw new ManagedMachineControllerError(current.observation?.reason ?? current.recovery?.reason ?? 'native_acquisition_unconfirmed',
            undefined, nativeCause ? { kind: 'managedNative', nativeCause } : undefined);
    }
    return current;
}

/** The connections of the Account that owns the machine. */
export type ManagedControlConnections = Pick<ConnectedAccountPurposeTargetSource, 'listAccounts'> & Readonly<{
    readConfigurationValues?(profile: QualifiedConnectedAccountProfileV4, signal: AbortSignal): Promise<Readonly<Record<string, unknown>> | undefined>;
}>;

/** The calls by which Delete ends a computer and learns that it is gone. */
const DELETE_ROLES: ReadonlySet<string> = new Set(['destroy', 'cleanup', 'inspect', 'reconcile']);

const E2B_PROVISIONER = 'happier.machine.e2b/e2b';
const E2B_ACCOUNT_SERVICE = 'happier.machine.e2b/e2b-account';
const VERCEL_PROVISIONER = 'happier.machine.vercel/vercel';
const VERCEL_ACCOUNT_SERVICE = 'happier.machine.vercel/vercel-account';

function readRetainedDeleteScope(machine: ManagedMachineFullV1) {
    const operation = readJsonObject(machine.nativeOperationRef?.value);
    const resource = readJsonObject(machine.resource?.value ?? operation?.resource);
    const provider = buildQualifiedPluginContributionKey(machine.launch.provider);
    if (provider === E2B_PROVISIONER && machine.resource) {
        return { kind: 'e2b-sandbox' as const, resource: machine.resource.value };
    }
    if (provider === VERCEL_PROVISIONER) {
        const { teamId, projectId } = resource ?? {};
        if (typeof teamId === 'string' && teamId && typeof projectId === 'string' && projectId) {
            return { kind: 'vercel-project' as const, teamId, projectId };
        }
        return;
    }
    const organizationId = resource?.organizationId;
    if (typeof organizationId === 'string' && organizationId) return { kind: 'organization' as const, organizationId };
}

/** Whether the retained resource identifies the provider scope a replacement must prove. */
export function canReconnectManagedDeleteConnection(machine: ManagedMachineFullV1): boolean {
    return readRetainedDeleteScope(machine) !== undefined;
}

function readJsonObject(value: unknown): Readonly<Record<string, unknown>> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : undefined;
}

/**
 * Power and Delete run with the recorded connection. Only when that one is gone or its key is refused does another connection
 * to the same provider account continue; without one, the person learns that the connection is missing.
 */
export function withManagedControlConnections(invoke: ManagedNativeInvocation, readMachine: () => ManagedMachineFullV1,
    connections: ManagedControlConnections | undefined): ManagedNativeInvocation {
    if (!connections) return invoke;
    let selected: ManagedNativeInvocationIO['credentials'];
    return async (role, body, io) => {
        const machine = readMachine();
        const recorded = machine.launch.credentials?.length === 1 ? machine.launch.credentials[0] : undefined;
        const waking = machine.desired === 'start' || machine.desired === 'resume';
        const e2bPower = (waking || machine.desired === 'stop' || machine.desired === 'suspend')
            && buildQualifiedPluginContributionKey(machine.launch.provider) === E2B_PROVISIONER;
        const canReconnect = machine.desired === 'delete' ? DELETE_ROLES.has(role) : e2bPower && (role === 'power' || role === 'inspect');
        if (selected && (canReconnect || e2bPower && waking && (role === 'bootstrap' || role === 'exec'))) {
            return await invoke(role, body, { ...io, credentials: selected });
        }
        if (!canReconnect || !recorded || !('account' in recorded)) return await invoke(role, body, io);
        let guardRefused = false;
        let beforeDestroy = io?.beforeDestroy;
        const guardedIo = io && { ...io,
            ...(io.beforeNativeEffect ? { beforeNativeEffect: async () => {
                try { await io.beforeNativeEffect?.(); } catch (error) { guardRefused = true; throw error; }
            } } : {}),
            ...(io.beforeDestroy ? { beforeDestroy: async (invokeGuestRole: Parameters<NonNullable<ManagedNativeInvocationIO['beforeDestroy']>>[0]) => {
                beforeDestroy = undefined;
                await io.beforeDestroy?.(invokeGuestRole);
            } } : {}) };
        let settle: () => JsonValue | null;
        let keyRefused: boolean;
        let failure: unknown;
        try {
            const result = await invoke(role, body, guardedIo);
            const answer = readJsonObject(result);
            keyRefused = answer?.kind === 'unknown' && answer.code === 'credential_unavailable'
                || answer?.availability === 'unavailable' && answer.reason === 'credential_unavailable';
            if (!keyRefused) return result;
            settle = () => result;
        } catch (error) {
            if (guardRefused || io?.signal?.aborted) throw error;
            keyRefused = error instanceof ManagedMachineControllerError && error.code === 'credential_unavailable';
            failure = error;
            settle = () => { throw error; };
        }
        const signal = io?.signal ?? new AbortController().signal;
        const accounts = await connections.listAccounts(recorded.account.service, signal).catch(() => undefined);
        const active = accounts?.filter(profile => isQualifiedConnectedAccountProfileActiveV4(profile, Date.now()));
        const recordedActive = active?.some(profile => sameQualifiedConnectedAccountRef(profile.ref, recorded.account));
        if (!active || recordedActive && !keyRefused) return settle();
        let providerFailure: ManagedMachineControllerError | undefined;
        const scope = readRetainedDeleteScope(machine);
        if (scope) for (const profile of active) {
            if (sameQualifiedConnectedAccountRef(profile.ref, recorded.account)) continue;
            if (scope.kind === 'organization') {
                if (profile.providerIdentity?.organizationId !== scope.organizationId) continue;
                selected = [{ purpose: recorded.purpose, account: profile.ref }];
            } else if (scope.kind === 'e2b-sandbox') {
                if (buildQualifiedPluginContributionKey(profile.ref.service) !== E2B_ACCOUNT_SERVICE) continue;
                const credentials = [{ purpose: recorded.purpose, account: profile.ref }];
                // The provider checks both the exact sandbox ID and Happier's retained resource identity.
                try {
                    const seen = ProviderObservationV1Schema.parse(await invoke('inspect', { resource: scope.resource }, { credentials, signal }));
                    signal.throwIfAborted();
                    if (seen.availability === 'unavailable' && seen.reason === 'provider_unavailable') {
                        providerFailure ??= new ManagedMachineControllerError(seen.reason, undefined,
                            seen.nativeCause ? { kind: 'managedNative', nativeCause: seen.nativeCause } : undefined);
                    }
                    if (!isManagedProviderResourceObservationAuthoritativeV1(seen, false)) continue;
                    if (role === 'inspect' && sameStrictJsonValue(readJsonObject(body)?.resource, scope.resource)) {
                        selected = credentials;
                        return seen;
                    }
                } catch (error) {
                    signal.throwIfAborted();
                    if (error instanceof ManagedMachineControllerError && error.code === 'provider_unavailable') providerFailure ??= error;
                    continue;
                }
                selected = credentials;
            } else {
                if (!connections.readConfigurationValues || !profile.configurationRevision
                    || buildQualifiedPluginContributionKey(profile.ref.service) !== VERCEL_ACCOUNT_SERVICE
                    || profile.providerIdentity?.organizationId !== scope.teamId) continue;
                const values = await connections.readConfigurationValues(profile, signal).catch(() => undefined);
                signal.throwIfAborted();
                if (values?.teamId !== scope.teamId || values.projectId !== scope.projectId) continue;
                selected = [{ purpose: recorded.purpose, account: profile.ref, configurationRevision: profile.configurationRevision }];
            }
            // An attempt that reached the native role has already signed the guest out.
            return await invoke(role, body, { ...io, beforeDestroy, credentials: selected });
        }
        if (providerFailure) throw providerFailure;
        if (recordedActive) return settle();
        const Failure = failure instanceof ManagedMachineNativeEffectGuardRefusal ? ManagedMachineNativeEffectGuardRefusal : ManagedMachineControllerError;
        throw new Failure(CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired);
    };
}

/** A retained cleanup handle owns the attachment closure after the first destroy. */
export async function executeManagedMachineDeleteIntent(input: Readonly<{
    machine: ManagedMachineFullV1;
    invoke: ManagedNativeInvocation;
    io?: ManagedNativeInvocationIO;
}>): Promise<Readonly<{ result: ReturnType<typeof MachineProvisionerDestroyResultV1Schema.parse>; observation?: ProviderObservationV1 }>> {
    const { machine, invoke, io } = input;
    if (machine.desired !== 'delete' || !machine.resource && !machine.nativeOperationRef) {
        throw new ManagedMachineControllerError('native_resource_unavailable');
    }
    const result = MachineProvisionerDestroyResultV1Schema.parse(await invoke('destroy', machine.nativeOperationRef
        ? { nativeOperation: machine.nativeOperationRef.value } : { resource: machine.resource!.value }, io));
    if (result.kind === 'confirmed') {
        // The leaf confirms the resource and every owned billed attachment.
        return { result, observation: { observedAt: Date.now(), availability: 'absent' } };
    }
    if (result.kind !== 'refused' && !io?.signal?.aborted && machine.resource) {
        try {
            return { result, observation: ProviderObservationV1Schema.parse(await invoke('inspect', { resource: machine.resource.value })) };
        } catch { /* Preserve issued cleanup custody when observation is unavailable. */ }
    }
    return { result };
}

/** Foreground Account hosts settle the same retained native cleanup through Home's row owner. */
export async function settleManagedMachineDeleteIntent(input: Readonly<{
    machine: ManagedMachineFullV1;
    invoke: ManagedNativeInvocation;
    io?: ManagedNativeInvocationIO;
    report(deletion: Awaited<ReturnType<typeof executeManagedMachineDeleteIntent>>): Promise<ManagedMachineFullV1>;
    onNativeFailureReportError(error: unknown): void;
}>): Promise<ManagedMachineFullV1> {
    let machine = input.machine;
    const wait = createManagedNativeObservationWait(input.io?.signal);
    for (;;) {
        input.io?.signal?.throwIfAborted();
        const deletion = await settleManagedNativeIntent({
            invoke: () => executeManagedMachineDeleteIntent({ machine, invoke: input.invoke, io: input.io }),
            report: async outcome => { machine = await input.report(outcome); },
            onReportFailure: input.onNativeFailureReportError,
        });
        if (machine.allocation === 'confirmed-absent' && !machine.submittedNativeEffect) return machine;
        if (deletion.result.kind !== 'accepted' && deletion.result.kind !== 'pending') {
            throw ManagedMachineControllerError.fromUnknownNativeResult(deletion.result)
                ?? new ManagedMachineControllerError(deletion.result.kind === 'confirmed' ? 'native_intent_unconfirmed'
                    : deletion.result.code ?? 'native_intent_unconfirmed');
        }
        await wait();
    }
}
