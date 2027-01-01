import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { randomBytes } from 'node:crypto';

import {
    deriveKeptWorkflowObservationKeyV1, sealRestrictedWorkflowRunDeliveryV1, useArmedWorkflowRunClaimV1,
    type ArmedWorkflowRunMaterialV1, type RestrictedWorkflowFirstStart,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import type { BrokerRunCredentialGrantV1 } from '@happier-dev/protocol/broker/brokerMachineCredentialV1';
import type { WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import type { RestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { signMachineInstallationBindingV2 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { MachineInstallationPublicFactsV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import {
    createPrivateProvisionBrokerReceiptSigningInputV1,
    derivePrivateProvisionBrokerIdsV1,
    openPrivateProvisionBrokerArmV1,
    readPrivateProvisionLatestEndV1,
    PrivateProvisionBrokerLifecycleResultV1Schema,
    PrivateProvisionBrokerOperationCompletionAcceptedV1Schema,
    PrivateProvisionBrokerOperationReceiptV1Schema,
    verifyPrivateProvisionBrokerOperationReceiptV1,
    type PrivateProvisionBrokerArmV1,
    type PrivateProvisionBrokerLifecycleRequestV1,
    type PrivateProvisionBrokerLifecycleResultV1,
    type PrivateProvisionBrokerOperationCompletionAcceptedV1,
    type PrivateProvisionBrokerOperationCompletionV1,
    type PrivateProvisionBrokerOperationReceiptV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { AcquireResultV1Schema, MANAGED_NATIVE_NO_MATCH_V1, type AcquireResultV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { resolveMachineRetentionNativeIntentV1, resolveMachineWakeNativeIntentV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { MachineProvisionerDestroyResultV1Schema, MachineProvisionerObservationV1Schema, MachineProvisionerPowerResultV1Schema, MachineProvisionerRenewResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { isJsonObject, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { readServerGuestCliIdentity } from '@/app/runtime/serverRelease';
import type { HomeComputerLaunch } from '@/app/sandboxes/homeComputeProviders';
import { readHomeComputeProviderKeys } from '@/app/sandboxes/homeComputeSettings';
import { createHostedMachineMaterializer, hostedMachineProvisionerTargets, readHostedMachineNetworkPolicy, readHostedMachineProvisionerTargetKey } from '@/app/workers/hostedMachineProvisionerTargets';
import { openManagedMachineProviderEffectHost, runHostedGuestBootstrap, runManagedMachineProviderSandboxProvision } from '@/app/workers/hostedMachineProviderEffectHost';

import type { connectPrivateProvisionBrokerStore, PrivateProvisionOperation } from './privateProvisionBrokerStore';

type PrivateProvisionBrokerStore = Awaited<ReturnType<typeof connectPrivateProvisionBrokerStore>>;

const random = (length: number) => new Uint8Array(randomBytes(length));

/** The entry a computer is at, opened with the Broker's own key for it, whatever the operator's order or its state is now. */
async function openRecordedProvider({ env, provider, launch }: Readonly<{ env: NodeJS.ProcessEnv; provider: string; launch: HomeComputerLaunch }>) {
    const { pluginId, localId } = launch.provider;
    const targetKey = readHostedMachineProvisionerTargetKey(pluginId, localId);
    const keys = readHomeComputeProviderKeys(env);
    if (!targetKey || !Object.hasOwn(keys, provider)) throw new ManagedMachineNativeRefusal('credential_unavailable');
    const target = hostedMachineProvisionerTargets[targetKey];
    const loaded = await target.load();
    return {
        ...readHostedMachineNetworkPolicy(target, loaded.PLUGIN), plugin: loaded.PLUGIN, pluginId, localId,
        bindMaterializer: (context: Parameters<typeof createHostedMachineMaterializer>[3]) => createHostedMachineMaterializer(
            target, loaded, keys[provider]!, context, { resourceId: provider, resourceRevision: 1 },
        ),
    };
}

/** The image holds no Happier, so the computer gets it from its Home. The setup itself travels sealed and is no part of this. */
function describeGuest(arm: PrivateProvisionBrokerArmV1, launch: HomeComputerLaunch) {
    return {
        preset: { v: 1 as const, name: launch.provider.localId, funding: arm.funding, launch: { ...launch, name: launch.provider.localId } },
        guestCli: readServerGuestCliIdentity(),
        async readHomeUrl() {
            const url = resolveDescriptorApplicationOrigin(arm.home, 'remote');
            if (!url) throw new ManagedMachineNativeRefusal('target_unavailable');
            return url;
        },
    };
}

async function signReceipt(
    unsigned: Omit<PrivateProvisionBrokerOperationReceiptV1, 'receiptSignature'>, delegateSigningSeed: Uint8Array,
): Promise<PrivateProvisionBrokerOperationReceiptV1> {
    return PrivateProvisionBrokerOperationReceiptV1Schema.parse({
        ...unsigned,
        receiptSignature: encodeBase64(await signAccountMlDsa65(
            createPrivateProvisionBrokerReceiptSigningInputV1(unsigned), delegateSigningSeed, random,
        ), 'base64url'),
    });
}

/** Sign the installation and seal the first Run using the arm's admitted material and the confirmed guest keys. */
export async function sealPrivateProvisionWorkflowDelivery(input: Readonly<{
    material: ArmedWorkflowRunMaterialV1;
    triggerId: PrivateProvisionBrokerArmV1['triggerId'];
    armingDelegation: RestrictedArmingDelegationV1;
    delegateSigningSeed: Uint8Array;
    accountSigningPublicKey: string;
    installation: MachineInstallationPublicFactsV1;
    runId: string;
    managedId: string;
    scheduled?: boolean;
    signIns?: WorkflowRunSignInsV1['accounts'];
    trigger?: Parameters<typeof useArmedWorkflowRunClaimV1>[0]['trigger'];
    brokerRefresh?: BrokerRunCredentialGrantV1;
}>) {
    const { material, armingDelegation, delegateSigningSeed, accountSigningPublicKey, installation, runId, managedId } = input;
    const { homeId, accountId, automationId, templateVersion, armingGrantId } = armingDelegation;
    const machineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId, managedId, installationId: installation.installationId });
    const scope = {
        homeId, accountId, machineId, ...installation,
        automationId, runId, managedId, templateVersion, armingGrantId, automationRunId: runId,
    };
    const signer = { scope, delegation: armingDelegation, delegateSigningSeed, randomBytes: random };
    const installationBinding = await signMachineInstallationBindingV2(signer);
    if (!installationBinding) return null;
    const definition = material.workflowCopy?.target?.definition ?? material.definition.inlineDefinition;
    let observationReservation: RestrictedWorkflowFirstStart['observationReservation'];
    if (input.scheduled && definition?.observationFingerprint !== undefined) {
        const { triggerId } = input;
        const key = deriveKeptWorkflowObservationKeyV1(material.runKeySeed, { ...material.scope, triggerId });
        try { observationReservation = { triggerId, key: encodeBase64(key) }; }
        finally { key.fill(0); }
    }
    // The computer compares the armed Account state with the Home's before starting.
    const hostedRunDelivery = await useArmedWorkflowRunClaimV1({
        material, runId, accountCurrentness: material.runKeyCensus.ownerAccountCurrentness, trigger: input.trigger, randomBytes: random,
        ...(input.scheduled ? { hostedScheduledReceiverMachineId: machineId } : {}),
        use: claim => sealRestrictedWorkflowRunDeliveryV1({ ...signer, brokerRefresh: input.brokerRefresh, claim: {
            ...claim, stepApprovalAccountMlDsa65Pk: accountSigningPublicKey,
            ...(input.signIns?.length ? { signIns: { defaultsByAgentTargetKey: {}, ...claim.signIns, accounts: input.signIns } } : {}),
            ...(observationReservation ? { observationReservation } : {}),
        } }),
    });
    return hostedRunDelivery ? { installationBinding, hostedRunDelivery } : null;
}

/** What the Broker signs for a computer it made: whose it is, and the sealed start only that computer can open. */
export async function createPrivateProvisionBrokerReceipt(input: Readonly<{
    arm: PrivateProvisionBrokerArmV1;
    operation: Pick<PrivateProvisionOperation, 'scheduledFor' | 'expiresAt'>;
    scheduled?: boolean;
    material: NonNullable<Awaited<ReturnType<typeof openPrivateProvisionBrokerArmV1>>>;
    nativeResult: Extract<AcquireResultV1, { kind: 'bound' }>;
    installation: MachineInstallationPublicFactsV1;
}>): Promise<PrivateProvisionBrokerOperationReceiptV1 | null> {
    const delegateSigningSeed = decodeBase64(input.material.delegateSigningSeed, 'base64url');
    try {
        const { arm, installation, operation: { scheduledFor, expiresAt } } = input;
        const { runId, managedId } = derivePrivateProvisionBrokerIdsV1(arm, scheduledFor);
        const delivery = await sealPrivateProvisionWorkflowDelivery({
            material: input.material.material, triggerId: arm.triggerId, armingDelegation: arm.armingDelegation, delegateSigningSeed,
            accountSigningPublicKey: arm.accountSigningPublicKey, installation, runId, managedId, scheduled: input.scheduled,
        });
        if (!delivery) return null;
        const unsigned = {
            v: 1 as const,
            brokerId: arm.brokerId,
            armId: arm.armId,
            scheduledFor,
            expiresAt,
            nativeResult: input.nativeResult,
            installation,
            ...delivery,
        };
        return await signReceipt(unsigned, delegateSigningSeed);
    } finally {
        delegateSigningSeed.fill(0);
    }
}

/**
 * Makes the computer at the recorded entry and returns a receipt whose
 * native correlation, guest keys, delivery, and finite deadline are all signed
 * by the Account delegate retained inside the broker envelope.
 */
export async function provisionPrivateProvisionBrokerOperation(input: Readonly<{
    arm: PrivateProvisionBrokerArmV1;
    operation: PrivateProvisionOperation;
    scheduled: boolean;
    material: NonNullable<Awaited<ReturnType<typeof openPrivateProvisionBrokerArmV1>>>;
    env: NodeJS.ProcessEnv;
    retainedResult?: AcquireResultV1;
    reportResult(result: AcquireResultV1): Promise<void>;
    signal: AbortSignal;
    fetchProvider: typeof fetch;
}>): Promise<PrivateProvisionBrokerOperationReceiptV1 | null> {
    const { arm, operation: { operationId, scheduledFor, provider, launch, expiresAt } } = input;
    if (Date.now() >= expiresAt) return null;
    let nativeResult = input.retainedResult;
    const provisioned = await runManagedMachineProviderSandboxProvision({
        ...await openRecordedProvider({ env: input.env, provider, launch }),
        choices: launch.choices,
        guest: describeGuest(arm, launch),
        managedId: derivePrivateProvisionBrokerIdsV1(arm, scheduledFor).managedId,
        retention: { kind: 'deadline', at: expiresAt, effect: 'delete' },
        brokerDeadlineAt: expiresAt,
        signal: input.signal,
        fetch: input.fetchProvider,
        requestId: operationId,
        ...(input.retainedResult ? { retainedResult: input.retainedResult } : {}),
        reportResult: async result => {
            await input.reportResult(result);
            nativeResult = result;
        },
    });
    if (!nativeResult || nativeResult.kind !== 'bound'
        || !sameStrictJsonValue(nativeResult.resource.value, provisioned.nativeResource)) {
        return null;
    }
    return await createPrivateProvisionBrokerReceipt({ ...input, nativeResult, installation: provisioned.installation });
}

/** The receipt this Broker signed for the operation, or nothing while its result still is something else. */
async function readReceipt(arm: PrivateProvisionBrokerArmV1, operation: PrivateProvisionOperation) {
    const receipt = PrivateProvisionBrokerOperationReceiptV1Schema.safeParse(operation.result);
    return receipt.success && receipt.data.expiresAt === operation.expiresAt
        && await verifyPrivateProvisionBrokerOperationReceiptV1(receipt.data, { arm, scheduledFor: operation.scheduledFor }) ? receipt.data : null;
}

function receiptResource(receipt: PrivateProvisionBrokerOperationReceiptV1): Record<string, unknown> | null {
    return receipt.nativeResult.kind === 'bound' && isJsonObject(receipt.nativeResult.resource.value)
        ? receipt.nativeResult.resource.value
        : null;
}

function requireUnexpiredReceipt(receipt: PrivateProvisionBrokerOperationReceiptV1): void {
    if (Date.now() >= receipt.expiresAt) throw new Error('Private broker allocation has expired');
}

/** Reopen the retained native provider resource and confirm the same keys before using its executor. */
export async function openPrivateProvisionBoundGuest(
    input: Omit<Parameters<typeof runManagedMachineProviderSandboxProvision>[0], 'retainedResult' | 'reportResult'> & Readonly<{
        retainedResult: Extract<AcquireResultV1, { kind: 'bound' }>;
        installation: MachineInstallationPublicFactsV1;
    }>,
) {
    const { installation, retainedResult, ...request } = input;
    const provisioned = await runManagedMachineProviderSandboxProvision({
        ...request, retainedResult,
        reportResult: async () => { throw new Error('Bound private bootstrap cannot acquire another sandbox'); },
    });
    if (sameStrictJsonValue(provisioned.nativeResource, retainedResult.resource.value)
        && createCanonicalJsonSigningInput(provisioned.installation) === createCanonicalJsonSigningInput(installation)) return provisioned;
    await provisioned.close?.();
    return null;
}

/** Deliver the Home-issued bearer only to the exact receipt-bound guest through the broker's fixed native executor. */
export async function completePrivateProvisionBrokerOperation(input: Readonly<{
    env: NodeJS.ProcessEnv;
    arm: PrivateProvisionBrokerArmV1;
    operation: PrivateProvisionOperation;
    request: PrivateProvisionBrokerOperationCompletionV1;
    signal: AbortSignal;
    fetchProvider: typeof fetch;
}>): Promise<PrivateProvisionBrokerOperationCompletionAcceptedV1 | null> {
    const { arm, operation: { operationId, scheduledFor, provider, launch } } = input;
    const receipt = await readReceipt(arm, input.operation);
    if (receipt?.nativeResult.kind !== 'bound' || Date.now() >= receipt.expiresAt) return null;
    const { runId, managedId } = derivePrivateProvisionBrokerIdsV1(arm, scheduledFor);
    const provisioned = await openPrivateProvisionBoundGuest({
        ...await openRecordedProvider({ env: input.env, provider, launch }),
        choices: launch.choices,
        guest: { ...describeGuest(arm, launch), installed: true },
        managedId,
        retention: { kind: 'deadline', at: receipt.expiresAt, effect: 'delete' },
        signal: input.signal,
        fetch: input.fetchProvider,
        retainedResult: receipt.nativeResult,
        requestId: operationId,
        installation: receipt.installation,
    });
    if (!provisioned) return null;
    await runHostedGuestBootstrap({
        executor: provisioned.nativeExecutor, service: provisioned.service,
        homeTargetInput: { kind: 'descriptor', descriptor: arm.home, authority: 'trusted_enrollment' },
        managedEnrollment: {
            homeId: arm.homeId,
            managedId,
            expectedIntentRevision: input.request.intentRevision,
            requestId: runId,
        },
        registration: {
            kind: 'hosted',
            installationBinding: receipt.installationBinding,
            privateProvisionTrust: { accountMlDsa65Pk: arm.accountSigningPublicKey },
            token: input.request.token,
        },
        assertCurrent: async () => { requireUnexpiredReceipt(receipt); },
        signal: input.signal,
    });
    return PrivateProvisionBrokerOperationCompletionAcceptedV1Schema.parse({ state: 'completed' });
}

/**
 * Lets a running computer exist until the Home's next hold ends, never past the signed longest time. The provider's own
 * delete time moves first, so a signed deadline is never later than it. A repeated request gets the present receipt.
 */
export async function renewPrivateProvisionBrokerOperation(input: Readonly<{
    store: PrivateProvisionBrokerStore;
    env: NodeJS.ProcessEnv;
    operation: PrivateProvisionOperation;
    arm: PrivateProvisionBrokerArmV1;
    delegateSigningSeed: string;
    leaseExpiresAt: number;
    signal: AbortSignal;
    fetchProvider: typeof fetch;
}>): Promise<PrivateProvisionBrokerLifecycleResultV1 | null> {
    const { arm, operation: { operationId, scheduledFor, provider, launch } } = input;
    const receipt = await readReceipt(arm, input.operation);
    const resource = receipt && Date.now() < receipt.expiresAt ? receiptResource(receipt) : null;
    if (!receipt || !resource) return null;
    const present = { state: 'renewed', receipt } as const;
    const deadlineAt = Math.min(input.leaseExpiresAt, readPrivateProvisionLatestEndV1({ arm, scheduledFor }));
    if (deadlineAt <= receipt.expiresAt) return present;
    const { provisioner, invoke } = openManagedMachineProviderEffectHost({
        ...await openRecordedProvider({ env: input.env, provider, launch }), signal: input.signal, fetch: input.fetchProvider });
    const renew = provisioner.actions?.renew;
    if (!renew) return present;
    const result = MachineProvisionerRenewResultV1Schema.parse(await invoke(renew, { resource, deadlineAt }));
    if (result.kind === 'unnecessary') return null;
    const expiresAt = Math.min(deadlineAt, Math.floor(result.nativeExpiry));
    if (expiresAt <= receipt.expiresAt) return present;
    const { receiptSignature: _previous, ...facts } = receipt;
    const delegateSigningSeed = decodeBase64(input.delegateSigningSeed, 'base64url');
    try {
        const renewed = await signReceipt({ ...facts, expiresAt }, delegateSigningSeed);
        if (await input.store.renewReceipt(operationId, receipt, renewed)) return { state: 'renewed', receipt: renewed };
    } finally {
        delegateSigningSeed.fill(0);
    }
    const current = await input.store.readOperation(operationId);
    const durable = current && await readReceipt(arm, current);
    return durable ? { state: 'renewed', receipt: durable } : null;
}

/** Reclaim an admitted native allocation even when guest bootstrap never produced a receipt. */
export async function runPrivateProvisionBrokerLifecycle(input: Readonly<{
    store: PrivateProvisionBrokerStore;
    env: NodeJS.ProcessEnv;
    operation: PrivateProvisionOperation;
    arm: PrivateProvisionBrokerArmV1;
    request: PrivateProvisionBrokerLifecycleRequestV1;
    signal: AbortSignal;
    fetchProvider: typeof fetch;
}>): Promise<PrivateProvisionBrokerLifecycleResultV1 | null> {
    const cleanup = input.request.intent === 'cleanup';
    const { arm, operation: { operationId, scheduledFor, provider, launch } } = input;
    const interim = cleanup ? AcquireResultV1Schema.safeParse(input.operation.result) : null;
    const receipt = cleanup && (interim?.success || input.operation.result == null)
        ? null : await readReceipt(arm, input.operation);
    if (!receipt && (!cleanup || (!interim?.success && input.operation.result != null))) return null;
    const { provisioner, invoke } = openManagedMachineProviderEffectHost({
        ...await openRecordedProvider({ env: input.env, provider, launch }),
        signal: input.signal,
        fetch: input.fetchProvider,
    });
    if (!cleanup && receipt) {
        const stopping = input.request.intent === 'stop';
        const resource = stopping || Date.now() < receipt.expiresAt ? receiptResource(receipt) : null;
        if (!resource) return null;
        const power = provisioner.actions?.power;
        if (!power) return null;
        // A provider that only pauses its computers declares suspend and resume instead of stop and start.
        const supportedIntents = provisioner.retention?.supportedIntents ?? [];
        const stop = resolveMachineRetentionNativeIntentV1('stop', supportedIntents);
        const intent = stopping ? stop : resolveMachineWakeNativeIntentV1(stop === 'suspend' ? 'suspended' : 'stopped', supportedIntents);
        if (!intent) return null;
        const result = MachineProvisionerPowerResultV1Schema.parse(await invoke(power, { resource, intent, ...(stopping ? {} : { deadlineAt: receipt.expiresAt }) }));
        if (result.kind === 'confirmed') {
            return PrivateProvisionBrokerLifecycleResultV1Schema.parse({ state: stopping ? 'stopped' : 'started' });
        }
        // The Home needs the difference: a refusal ends its hold, a missing answer keeps it.
        if (result.kind === 'refused') throw new ManagedMachineNativeRefusal(result.code);
        throw new Error('Private broker wake is not confirmed');
    }
    let native = receipt?.nativeResult ?? interim?.data;
    if (!native || native.kind === 'unknown' || native.kind === 'pending') {
        const reconcile = provisioner.reconciliation?.action;
        if (!reconcile) return null;
        native = AcquireResultV1Schema.parse(await invoke(reconcile, native?.kind === 'pending'
            ? { nativeOperation: native.nativeOperationRef.value }
            : { correlation: { managedId: derivePrivateProvisionBrokerIdsV1(arm, scheduledFor).managedId, requestId: operationId, launch: launch.choices, deadlineAt: input.operation.expiresAt } }));
        if (native.kind === 'bound') await input.store.recordNativeProvisionResult(operationId, provider, native);
    }
    // Nothing is made for this operation after its admitted expiry, so only then does an empty, successful
    // exact lookup close an unbound occurrence.
    if (cleanup && native.kind === 'unknown'
        && native.recovery.reason === MANAGED_NATIVE_NO_MATCH_V1 && Date.now() >= input.operation.expiresAt) {
        return PrivateProvisionBrokerLifecycleResultV1Schema.parse({ state: 'cleaned' });
    }
    if (native.kind !== 'bound' || !isJsonObject(native.resource.value)) throw new Error('Private broker native availability is unknown');
    const resource = native.resource.value;
    const cleaned = { state: 'cleaned', providerResource: resource } as const;
    const inspect = provisioner.actions?.inspect;
    if (!inspect) return null;
    const observation = MachineProvisionerObservationV1Schema.parse(await invoke(inspect, { resource }));
    if (observation.availability === 'absent') return PrivateProvisionBrokerLifecycleResultV1Schema.parse(cleaned);
    if (observation.availability !== 'present') throw new Error('Private broker native availability is unknown');
    // Home asks for cleanup only once it will not use this allocation again
    // (its Run ended, its owner deleted the Machine, or Account erasure).
    const destroy = provisioner.actions?.destroy;
    if (!destroy) return null;
    const result = MachineProvisionerDestroyResultV1Schema.parse(await invoke(destroy, { resource }));
    if (result.kind === 'confirmed') return PrivateProvisionBrokerLifecycleResultV1Schema.parse(cleaned);
    if (result.kind === 'refused') return null;
    throw new Error('Private broker cleanup is not confirmed');
}
