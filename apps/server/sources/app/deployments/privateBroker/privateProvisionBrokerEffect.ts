import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { randomBytes } from 'node:crypto';

import { serializeArmedWorkflowRunMaterialV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { automationRunGrantXWingContextV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { sealMachineSecretGrantBoxV1, signHostedRestrictedRunGrantOriginV2 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { signMachineInstallationBindingV2 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { MachineInstallationPublicFactsV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import {
    createPrivateProvisionBrokerReceiptSigningInputV1,
    openPrivateProvisionBrokerArmV1,
    PrivateProvisionBrokerArmV1Schema,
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
    type PrivateProvisionBrokerOperationRequestV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { AcquireResultV1Schema, MANAGED_NATIVE_NO_MATCH_V1, type AcquireResultV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { resolveMachineRetentionNativeIntentV1, resolveMachineWakeNativeIntentV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { MachineProvisionerDestroyResultV1Schema, MachineProvisionerObservationV1Schema, MachineProvisionerPowerResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { isJsonObject, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { readServerGuestCliIdentity } from '@/app/runtime/serverRelease';
import type { HomeComputerLaunch } from '@/app/sandboxes/homeComputeProviders';
import { readHomeComputeProviderKeys } from '@/app/sandboxes/homeComputeSettings';
import { createHostedMachineMaterializer, hostedMachineProvisionerTargets, readHostedMachineNetworkPolicy, readHostedMachineProvisionerTargetKey } from '@/app/workers/hostedMachineProvisionerTargets';
import { openManagedMachineProviderEffectHost, runHostedGuestBootstrap, runManagedMachineProviderSandboxProvision } from '@/app/workers/hostedMachineProviderEffectHost';

import type { PrivateProvisionFundingGrant, PrivateProvisionHomeConnection, PrivateProvisionPersistedOperation } from './privateProvisionBrokerStore';
import { connectPrivateProvisionBrokerStore } from './privateProvisionBrokerStore';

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
function describeGuest(arm: PrivateProvisionBrokerArmV1, launch: HomeComputerLaunch, home: PrivateProvisionHomeConnection) {
    return {
        preset: { v: 1 as const, name: launch.provider.localId, funding: arm.funding, launch: { ...launch, name: launch.provider.localId } },
        guestCli: readServerGuestCliIdentity(),
        async readHomeUrl() {
            const url = resolveDescriptorApplicationOrigin(home.descriptor, 'remote');
            if (!url) throw new ManagedMachineNativeRefusal('home_not_guest_reachable');
            return url;
        },
    };
}

function allocationCorrelationDigest(input: Readonly<{
    arm: PrivateProvisionBrokerArmV1;
    fundingGrant: PrivateProvisionFundingGrant;
    request: Pick<PrivateProvisionBrokerOperationRequestV1, 'provider'>;
    launch: HomeComputerLaunch;
    expiresAt: number;
    nativeResult: Extract<AcquireResultV1, { kind: 'bound' }>;
}>): string {
    return `sha256:${computeSha256HexDigest(createCanonicalJsonSigningInput({
        armId: input.arm.armId,
        runId: input.arm.runId,
        operationId: input.arm.operationId,
        managedId: input.arm.managedId,
        setupDigest: input.arm.setupDigest,
        provider: input.request.provider,
        launch: input.launch,
        reservation: {
            resourceTier: input.fundingGrant.resourceTier,
            rateMicrosPerHour: input.fundingGrant.rateMicrosPerHour,
            maxLeaseSeconds: input.fundingGrant.maxLeaseSeconds,
            reservedCredits: input.fundingGrant.reservedCredits,
            maxSpendMicros: input.fundingGrant.maxSpendMicros,
        },
        expiresAt: input.expiresAt,
        nativeResource: input.nativeResult.resource.value,
    }))}`;
}

async function createReceipt(input: Readonly<{
    arm: PrivateProvisionBrokerArmV1;
    request: PrivateProvisionBrokerOperationRequestV1;
    fundingGrant: PrivateProvisionFundingGrant;
    launch: HomeComputerLaunch;
    expiresAt: number;
    material: NonNullable<Awaited<ReturnType<typeof openPrivateProvisionBrokerArmV1>>>;
    nativeResult: Extract<AcquireResultV1, { kind: 'bound' }>;
    installation: MachineInstallationPublicFactsV1;
}>): Promise<PrivateProvisionBrokerOperationReceiptV1 | null> {
    const delegateSigningSeed = decodeBase64(input.material.delegateSigningSeed, 'base64url');
    try {
        const { arm, installation } = input;
        const machineId = deriveManagedRestrictedMachineIdV1({
            homeId: arm.homeId,
            accountId: arm.accountId,
            managedId: arm.managedId,
            installationId: installation.installationId,
        });
        const scope = {
            homeId: arm.homeId,
            accountId: arm.accountId,
            machineId,
            ...installation,
            automationId: arm.automationId,
            runId: arm.runId,
            managedId: arm.managedId,
            templateVersion: arm.templateVersion,
            armingGrantId: arm.armId,
            automationRunId: arm.runId,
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
            operationId: arm.operationId,
            armId: arm.armId,
            triggerId: arm.triggerId,
            occurrence: input.request.occurrence,
            runId: arm.runId,
            managedId: arm.managedId,
            expiresAt: input.expiresAt,
            allocationCorrelationDigest: allocationCorrelationDigest(input),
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
        return PrivateProvisionBrokerOperationReceiptV1Schema.parse({
            ...unsigned,
            receiptSignature: encodeBase64(await signAccountMlDsa65(
                createPrivateProvisionBrokerReceiptSigningInputV1(unsigned),
                delegateSigningSeed,
                random,
            ), 'base64url'),
        });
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
    fundingGrant: PrivateProvisionFundingGrant;
    material: NonNullable<Awaited<ReturnType<typeof openPrivateProvisionBrokerArmV1>>>;
    env: NodeJS.ProcessEnv;
    home: PrivateProvisionHomeConnection;
    launch: HomeComputerLaunch;
    expiresAt: number;
    request: PrivateProvisionBrokerOperationRequestV1;
    retainedResult?: AcquireResultV1;
    reportResult(result: AcquireResultV1): Promise<void>;
    signal: AbortSignal;
    fetchProvider: typeof fetch;
}>): Promise<PrivateProvisionBrokerOperationReceiptV1 | null> {
    if (Date.now() >= input.expiresAt) return null;
    let nativeResult = input.retainedResult;
    const provisioned = await runManagedMachineProviderSandboxProvision({
        ...await openRecordedProvider({ env: input.env, provider: input.request.provider, launch: input.launch }),
        choices: input.launch.choices,
        guest: describeGuest(input.arm, input.launch, input.home),
        managedId: input.arm.managedId,
        retention: { kind: 'deadline', at: input.expiresAt, effect: 'delete' },
        signal: input.signal,
        fetch: input.fetchProvider,
        requestId: input.arm.operationId,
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

/** Fail closed when a persisted operation no longer names its exact signed receipt. */
export async function readPrivateProvisionBrokerReceipt(input: Readonly<{
    operation: PrivateProvisionPersistedOperation;
}>): Promise<Readonly<{ arm: PrivateProvisionBrokerArmV1; receipt: PrivateProvisionBrokerOperationReceiptV1 }> | null> {
    try {
        const arm = JSON.parse(input.operation.arm.serializedArm);
        const parsedArm = PrivateProvisionBrokerArmV1Schema.safeParse(arm);
        const parsedReceipt = PrivateProvisionBrokerOperationReceiptV1Schema.safeParse(input.operation.result);
        if (!parsedArm.success || !parsedReceipt.success || parsedArm.data.brokerId !== input.operation.arm.brokerId
            || parsedArm.data.homeId !== input.operation.arm.homeId || parsedArm.data.accountId !== input.operation.arm.accountId
            || parsedArm.data.fundingGrantId !== input.operation.arm.fundingGrantId || parsedArm.data.armId !== input.operation.arm.armId
            || parsedArm.data.automationId !== input.operation.arm.automationId
            || parsedArm.data.templateVersion !== input.operation.arm.templateVersion
            || parsedArm.data.triggerId !== input.operation.arm.triggerId || parsedReceipt.data.expiresAt !== input.operation.expiresAt
            || !await verifyPrivateProvisionBrokerOperationReceiptV1(parsedReceipt.data, parsedArm.data)) return null;
        return { arm: parsedArm.data, receipt: parsedReceipt.data };
    } catch {
        return null;
    }
}

function exactCompletion(arm: PrivateProvisionBrokerArmV1, request: PrivateProvisionBrokerOperationCompletionV1): boolean {
    return request.brokerId === arm.brokerId && request.armId === arm.armId && request.operationId === arm.operationId
        && request.runId === arm.runId && request.managedId === arm.managedId;
}

function exactLifecycle(arm: PrivateProvisionBrokerArmV1, request: PrivateProvisionBrokerLifecycleRequestV1): boolean {
    return request.brokerId === arm.brokerId && request.armId === arm.armId && request.operationId === arm.operationId
        && request.runId === arm.runId && request.managedId === arm.managedId;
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
    store: PrivateProvisionBrokerStore;
    env: NodeJS.ProcessEnv;
    brokerId: string;
    operation: PrivateProvisionPersistedOperation;
    request: PrivateProvisionBrokerOperationCompletionV1;
    signal: AbortSignal;
    fetchProvider: typeof fetch;
}>): Promise<PrivateProvisionBrokerOperationCompletionAcceptedV1 | null> {
    const verified = await readPrivateProvisionBrokerReceipt({ operation: input.operation });
    if (!verified || !exactCompletion(verified.arm, input.request) || verified.receipt.nativeResult.kind !== 'bound') return null;
    const enrollment = await input.store.readEnrollment({ brokerId: input.brokerId, fundingGrantId: verified.arm.fundingGrantId });
    const home = await input.store.readHomeConnectionDescriptor({ brokerId: input.brokerId, fundingGrantId: verified.arm.fundingGrantId });
    if (!enrollment || enrollment.homeId !== verified.arm.homeId || enrollment.accountId !== verified.arm.accountId
        || !home || home.homeId !== verified.arm.homeId) return null;
    if (Date.now() >= verified.receipt.expiresAt) return null;
    const { provider, launch } = input.operation;
    const provisioned = await runManagedMachineProviderSandboxProvision({
        ...await openRecordedProvider({ env: input.env, provider, launch }),
        choices: launch.choices,
        // It answered with its installation key before the receipt was signed.
        guest: { ...describeGuest(verified.arm, launch, home), installed: true },
        managedId: verified.arm.managedId,
        retention: { kind: 'deadline', at: verified.receipt.expiresAt, effect: 'delete' },
        signal: input.signal,
        fetch: input.fetchProvider,
        retainedResult: verified.receipt.nativeResult,
        requestId: verified.arm.operationId,
        reportResult: async () => { throw new Error('Receipt-bound private bootstrap must not acquire a second sandbox'); },
    });
    if (!sameStrictJsonValue(provisioned.nativeResource, verified.receipt.nativeResult.resource.value)
        || createCanonicalJsonSigningInput(provisioned.installation) !== createCanonicalJsonSigningInput(verified.receipt.installation)) {
        return null;
    }
    await runHostedGuestBootstrap({
        executor: provisioned.nativeExecutor, service: provisioned.service,
        homeTargetInput: { kind: 'descriptor', descriptor: home.descriptor, authority: 'trusted_enrollment' },
        managedEnrollment: {
            homeId: verified.arm.homeId,
            managedId: verified.arm.managedId,
            expectedIntentRevision: input.request.intentRevision,
            requestId: verified.arm.runId,
        },
        registration: {
            kind: 'hosted',
            installationBinding: verified.receipt.installationBinding,
            privateProvisionTrust: { accountMlDsa65Pk: enrollment.accountSigningPublicKey },
            token: input.request.token,
        },
        assertCurrent: async () => { requireUnexpiredReceipt(verified.receipt); },
        signal: input.signal,
    });
    return PrivateProvisionBrokerOperationCompletionAcceptedV1Schema.parse({ state: 'completed' });
}

/** Reclaim an admitted native allocation even when guest bootstrap never produced a receipt. */
export async function runPrivateProvisionBrokerLifecycle(input: Readonly<{
    store: PrivateProvisionBrokerStore;
    env: NodeJS.ProcessEnv;
    operation: PrivateProvisionPersistedOperation;
    arm: PrivateProvisionBrokerArmV1;
    request: PrivateProvisionBrokerLifecycleRequestV1;
    signal: AbortSignal;
    fetchProvider: typeof fetch;
}>): Promise<PrivateProvisionBrokerLifecycleResultV1 | null> {
    const cleanup = input.request.intent === 'cleanup';
    if (!exactLifecycle(input.arm, input.request)) return null;
    const interim = cleanup ? AcquireResultV1Schema.safeParse(input.operation.result) : null;
    const verified = cleanup && (interim?.success || input.operation.result == null)
        ? null : await readPrivateProvisionBrokerReceipt({ operation: input.operation });
    if (!verified && (!cleanup || (!interim?.success && input.operation.result != null))) return null;
    const { provider, launch } = input.operation;
    const { provisioner, invoke } = openManagedMachineProviderEffectHost({
        ...await openRecordedProvider({ env: input.env, provider, launch }),
        signal: input.signal,
        fetch: input.fetchProvider,
    });
    if (!cleanup && verified) {
        const stopping = input.request.intent === 'stop';
        const resource = stopping || Date.now() < verified.receipt.expiresAt ? receiptResource(verified.receipt) : null;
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
    let native = verified?.receipt.nativeResult ?? interim?.data;
    if (!native || native.kind === 'unknown' || native.kind === 'pending') {
        const reconcile = provisioner.reconciliation?.action;
        if (!reconcile) return null;
        native = AcquireResultV1Schema.parse(await invoke(reconcile, native?.kind === 'pending'
            ? { nativeOperation: native.nativeOperationRef.value }
            : { correlation: { managedId: input.arm.managedId, requestId: input.arm.operationId, launch: launch.choices } }));
        if (native.kind === 'bound') await input.store.recordNativeProvisionResult(input.arm.operationId, provider, native);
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
