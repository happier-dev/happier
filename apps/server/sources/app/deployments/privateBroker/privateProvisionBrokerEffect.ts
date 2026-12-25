import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { randomBytes } from 'node:crypto';

import { serializeArmedWorkflowRunMaterialV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { automationRunGrantXWingContextV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { sealMachineSecretGrantBoxV1, signHostedRestrictedRunGrantOriginV2 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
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
            if (!url) throw new ManagedMachineNativeRefusal('home_not_guest_reachable');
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

async function createReceipt(input: Readonly<{
    arm: PrivateProvisionBrokerArmV1;
    operation: PrivateProvisionOperation;
    material: NonNullable<Awaited<ReturnType<typeof openPrivateProvisionBrokerArmV1>>>;
    nativeResult: Extract<AcquireResultV1, { kind: 'bound' }>;
    installation: MachineInstallationPublicFactsV1;
}>): Promise<PrivateProvisionBrokerOperationReceiptV1 | null> {
    const delegateSigningSeed = decodeBase64(input.material.delegateSigningSeed, 'base64url');
    try {
        const { arm, installation, operation: { scheduledFor, expiresAt } } = input;
        const { runId, managedId } = derivePrivateProvisionBrokerIdsV1(arm, scheduledFor);
        const machineId = deriveManagedRestrictedMachineIdV1({
            homeId: arm.homeId,
            accountId: arm.accountId,
            managedId,
            installationId: installation.installationId,
        });
        const scope = {
            homeId: arm.homeId,
            accountId: arm.accountId,
            machineId,
            ...installation,
            automationId: arm.automationId,
            runId,
            managedId,
            templateVersion: arm.templateVersion,
            armingGrantId: arm.armId,
            automationRunId: runId,
        };
        const signer = { scope, delegation: arm.armingDelegation, delegateSigningSeed, randomBytes: random };
        const installationBinding = await signMachineInstallationBindingV2(signer);
        if (!installationBinding) return null;
        const { installationId, installationEd25519Pk: _installationEd25519Pk, installationXWingPk: _installationXWingPk, ...runScope } = scope;
        const plaintext = serializeArmedWorkflowRunMaterialV1(input.material.material);
        let sealedContent: string;
        try {
            sealedContent = await sealMachineSecretGrantBoxV1({
                plaintext,
                recipientXWingPublicKey: decodeBase64(installation.installationXWingPk, 'base64url'),
                context: automationRunGrantXWingContextV1({ ...runScope, installationId }),
                randomBytes: random,
            });
        } finally {
            plaintext.fill(0);
        }
        const originProof = await signHostedRestrictedRunGrantOriginV2({ ...signer, sealedContent });
        if (!originProof) return null;
        const unsigned = {
            v: 1 as const,
            brokerId: arm.brokerId,
            armId: arm.armId,
            scheduledFor,
            expiresAt,
            nativeResult: input.nativeResult,
            installation,
            installationBinding,
            hostedRunDelivery: {
                v: 1 as const,
                ...runScope,
                installationId,
                sealedContent,
                originProof,
            },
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
    return await createReceipt({ ...input, nativeResult, installation: provisioned.installation });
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
    const provisioned = await runManagedMachineProviderSandboxProvision({
        ...await openRecordedProvider({ env: input.env, provider, launch }),
        choices: launch.choices,
        // It answered with its installation key before the receipt was signed.
        guest: { ...describeGuest(arm, launch), installed: true },
        managedId,
        retention: { kind: 'deadline', at: receipt.expiresAt, effect: 'delete' },
        signal: input.signal,
        fetch: input.fetchProvider,
        retainedResult: receipt.nativeResult,
        requestId: operationId,
        reportResult: async () => { throw new Error('Receipt-bound private bootstrap must not acquire a second sandbox'); },
    });
    if (!sameStrictJsonValue(provisioned.nativeResource, receipt.nativeResult.resource.value)
        || createCanonicalJsonSigningInput(provisioned.installation) !== createCanonicalJsonSigningInput(receipt.installation)) {
        return null;
    }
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
    material: NonNullable<Awaited<ReturnType<typeof openPrivateProvisionBrokerArmV1>>>;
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
    const { provisioner, invoke } = openManagedMachineProviderEffectHost({
        ...await openRecordedProvider({ env: input.env, provider, launch }), signal: input.signal, fetch: input.fetchProvider });
    const renew = provisioner.actions?.renew;
    if (!renew) return present;
    const result = MachineProvisionerRenewResultV1Schema.parse(await invoke(renew, { resource, deadlineAt }));
    const expiresAt = result.kind === 'renewed' ? Math.min(deadlineAt, Math.floor(result.nativeExpiry)) : deadlineAt;
    if (expiresAt <= receipt.expiresAt) return present;
    const { receiptSignature: _previous, ...facts } = receipt;
    const delegateSigningSeed = decodeBase64(input.material.delegateSigningSeed, 'base64url');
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
        const result = MachineProvisionerPowerResultV1Schema.parse(await invoke(power, { resource, intent }));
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
            : { correlation: { managedId: derivePrivateProvisionBrokerIdsV1(arm, scheduledFor).managedId, requestId: operationId, launch: launch.choices } }));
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
