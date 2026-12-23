import { createHostedChannelsArmingSigningInputV1, type AutomationArmingGrantV1 } from '@happier-dev/protocol/automations/automationApiV3';
import {
    ArmedWorkflowRunMaterialV1Schema,
    prepareAutomationArmingGrantV1,
    readAutomationDeviceArmingKindV1,
    type ArmedWorkflowRunMaterialScopeV1,
    type PrepareAutomationArmingGrantV1Input,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { signInitialAccountMlDsa65Proof, signPinnedInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { sealPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { createBrokerOperationSigningInputV1, DeploymentBrokerEnrollmentPackageV1Schema, PrivateBrokerOperationRequestV1Schema,
    type PrivateBrokerTargetPinV1, type SignedPrivateBrokerOperationV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createBrokerEffectSigningInputV1, PrivateBrokerEffectRequestV1Schema, type PrivateBrokerDeploymentEffectIntentV1,
    type SignedPrivateBrokerEffectV1 } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import { normalizeScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { verifyAccountPqCurrentBinding, type AccountPqCurrentBindingProof } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import {
    AutomationArmingResourceV1Schema,
    RestrictedArmingDelegationScopeV1Schema,
    signRestrictedArmingDelegationV1,
    TEAM_CONTROLLER_ARMING_INSTALLATION_READ_METHOD_V1,
    TEAM_CONTROLLER_ARMING_KEY_METHOD_V1,
    verifyControllerArmingKeyProofV1,
    type RestrictedArmingDelegationScopeV1,
    type RestrictedArmingDelegationV1,
    type TeamControllerArmingInstallationReadRequestV1,
    type TeamControllerArmingKeyProof,
} from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { admitMachineMaintenanceJobV1, type MachineMaintenancePolicyV1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';
import {
    createMachineRepairBrokerCredentialMutationSigningInputV1,
    createMachineRepairBrokerOperationSigningInputV1,
    MachineRepairBrokerCredentialMutationRequestV1Schema,
    MachineRepairBrokerRebootRequestV1Schema,
    type MachineRepairBrokerPublicEnrollmentV1,
    type SignedMachineRepairBrokerCredentialMutationV1,
    type SignedMachineRepairBrokerOperationV1,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';

import { verifyMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { RPC_ERROR_CODES, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { ResourceCurrentAccountRecipientV1Schema } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import type { withAccountInstallationCapability as WithAccountInstallationCapability } from '@/sync/api/machines/managedInstallationTransport';
import type { readAccountResourceSealRecipient } from '@/sync/api/account/readAccountResourceSealRecipient';
import { canArmWorkflowAwayFromOwnComputers } from '@/sync/domains/workflows/awayArmingAvailability';
import { readCredentialAuthorityKind } from '@/auth/context/credentialAuthority';
import { isLegacyAuthCredentials, readAccountE2eeCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';

type AccountCustodyFacts = 'randomBytes' | 'signDelegation' | 'requesterBinding' | 'requesterXWingPublicKey';

type DeviceArm = Extract<PrepareAutomationArmingGrantV1Input, { kind: 'personal-device' | 'team-device' }>;
type DeviceController = Pick<DeviceArm['installation'], 'machineId' | 'installationId'>;
type HostedWorkflowArm = Extract<PrepareAutomationArmingGrantV1Input, { kind: 'hosted-workflow' }>;
type HostedChannelsArm = Extract<PrepareAutomationArmingGrantV1Input, { kind: 'hosted-channels' }>;

export type ScopedAutomationArmingGrantInput =
    | (Omit<DeviceArm, AccountCustodyFacts | 'kind' | 'installation' | 'controllerAccountMlDsa65Pk' | 'requestAttestation'>
        & Readonly<{ kind: 'device'; controller: DeviceController }>)
    | Omit<HostedWorkflowArm, AccountCustodyFacts | 'signBrokerArm' | 'createOperationId' | 'now'>
    | HostedChannelsArm;

type PreparedScopedAutomationArmingGrant = Readonly<{
    kind: DeviceArm['kind'] | 'hosted-workflow' | 'hosted-channels';
    grant: AutomationArmingGrantV1;
}>;

export type InstalledAccountSigningAuthority = Readonly<{
    homeId: string | undefined;
    accountId: string;
    credentials: AuthCredentials;
    isCurrent: () => boolean;
}>;

function readInstalledAccountSigningAuthority(authority: InstalledAccountSigningAuthority) {
    const { credentials, homeId, accountId } = authority;
    if (!homeId || !authority.isCurrent() || readCredentialAuthorityKind(credentials.token) !== 'account'
        || !isLegacyAuthCredentials(credentials) || readAccountE2eeCustody(credentials) !== 'active') return null;
    return { credentials, homeId, accountId };
}

export async function withInstalledAccountRecoverySigningSeed<T>(authority: InstalledAccountSigningAuthority,
    use: (seed: Uint8Array) => Promise<T>): Promise<T | null> {
    const admitted = readInstalledAccountSigningAuthority(authority);
    const recoverySecret = admitted && decodeCanonicalBase64UrlFixedLength(admitted.credentials.secret, 32);
    if (!recoverySecret) return null;
    try {
        const seed = deriveAccountSigningSeedV2(recoverySecret);
        try {
            const result = await use(seed);
            return authority.isCurrent() ? result : null;
        } finally {
            seed.fill(0);
        }
    } finally {
        recoverySecret.fill(0);
    }
}

export async function signInstalledPrivateBrokerProof(authority: InstalledAccountSigningAuthority,
    accountSigningPublicKey: string | null, message: Uint8Array): Promise<string | null> {
    const admitted = readInstalledAccountSigningAuthority(authority);
    if (!admitted) return null;
    const recoverySecret = decodeCanonicalBase64UrlFixedLength(admitted.credentials.secret, 32);
    if (!recoverySecret) return null;
    try {
        // Recovered cancellation has no local enrollment. The Broker checks its independently stored pin.
        const signature = accountSigningPublicKey === null
            ? encodeBase64(await signInitialAccountMlDsa65Proof(message, recoverySecret, getRandomBytes), 'base64url')
            : await signPinnedInitialAccountMlDsa65Proof({ message, recoverySecret, randomBytes: getRandomBytes,
                accountMlDsa65Pk: accountSigningPublicKey });
        return authority.isCurrent() ? signature : null;
    } finally {
        recoverySecret.fill(0);
    }
}

export async function preparePrivateRepairBrokerWithdrawal(authority: InstalledAccountSigningAuthority,
    enrollment: MachineRepairBrokerPublicEnrollmentV1, accountSigningPublicKey: string,
    reviewedMachineId: string): Promise<SignedMachineRepairBrokerCredentialMutationV1 | null> {
    const { brokerId, bindingId, homeId, accountId, machineId, installationId, credentialRevision, proofLifetimeMs } = enrollment;
    if (homeId !== authority.homeId || accountId !== authority.accountId || machineId !== reviewedMachineId) return null;
    const issuedAt = Date.now();
    const request = MachineRepairBrokerCredentialMutationRequestV1Schema.safeParse({
        v: 1, operation: 'machine.repair.withdraw', brokerId, bindingId, homeId, accountId, machineId, installationId,
        credentialRevision, operationId: randomUUID(), issuedAt, expiresAt: issuedAt + proofLifetimeMs,
    });
    if (!request.success) return null;
    const signature = await signInstalledPrivateBrokerProof(authority, accountSigningPublicKey,
        createMachineRepairBrokerCredentialMutationSigningInputV1(request.data));
    return signature && Date.now() < request.data.expiresAt ? { request: request.data, signature } : null;
}

export type ReviewedMachineRepairOccurrence = Readonly<{
    machineId: string;
    installationId: string;
    occurrenceStartDate: string;
    policy: MachineMaintenancePolicyV1;
}>;

export async function preparePrivateRepairBrokerReboot(authority: InstalledAccountSigningAuthority,
    enrollment: MachineRepairBrokerPublicEnrollmentV1, accountSigningPublicKey: string,
    review: ReviewedMachineRepairOccurrence, now: () => number = Date.now): Promise<SignedMachineRepairBrokerOperationV1 | null> {
    const { brokerId, bindingId, homeId, accountId, machineId, installationId, credentialRevision, proofLifetimeMs } = enrollment;
    if (homeId !== authority.homeId || accountId !== authority.accountId
        || machineId !== review.machineId || installationId !== review.installationId) return null;
    const issuedAt = now();
    const admission = admitMachineMaintenanceJobV1({ policy: review.policy, job: 'reboot', atMs: issuedAt });
    if (!admission.admitted || admission.occurrenceStartDate !== review.occurrenceStartDate) return null;
    const request = MachineRepairBrokerRebootRequestV1Schema.safeParse({
        v: 1, operation: 'machine.repair.reboot', brokerId, bindingId, homeId, accountId, machineId, installationId,
        credentialRevision, operationId: randomUUID(), occurrenceStartDate: review.occurrenceStartDate,
        policy: review.policy, issuedAt, expiresAt: issuedAt + proofLifetimeMs,
    });
    if (!request.success) return null;
    const signature = await signInstalledPrivateBrokerProof(authority, accountSigningPublicKey,
        createMachineRepairBrokerOperationSigningInputV1(request.data));
    return signature && now() < request.data.expiresAt ? { request: request.data, signature } : null;
}

export type ReviewedPrivateBrokerSource = Pick<PrivateBrokerTargetPinV1, 'projectSourceId'>
    & Partial<Pick<PrivateBrokerTargetPinV1, 'sourceRevision' | 'repository'>>;
export type PrivateBrokerOperationIntent = Readonly<
    | { operation: 'vercel.inspect' | 'withdraw' }
    | { operation: 'enroll' | 'rotate'; token: string }
>;

function readReviewedBrokerEnrollment(authority: InstalledAccountSigningAuthority, trustedEnrollment: unknown,
    source: ReviewedPrivateBrokerSource, requireCurrentSource: boolean) {
    const admitted = readInstalledAccountSigningAuthority(authority);
    const parsed = DeploymentBrokerEnrollmentPackageV1Schema.safeParse(trustedEnrollment);
    if (!admitted || !parsed.success) return null;
    const { binding, target } = parsed.data;
    if (binding.homeId !== admitted.homeId || binding.accountId !== admitted.accountId
        || target.projectSourceId !== source.projectSourceId) return null;
    if (requireCurrentSource) {
        const repository = normalizeScmHostingRepositoryIdentity(source.repository);
        if (!repository || target.sourceRevision !== source.sourceRevision
            || createCanonicalJsonSigningInput(target.repository) !== createCanonicalJsonSigningInput(repository)) return null;
    }
    return parsed.data;
}

export async function preparePrivateBrokerDeploymentEffect(authority: InstalledAccountSigningAuthority,
    trustedEnrollment: unknown, source: ReviewedPrivateBrokerSource, intent: PrivateBrokerDeploymentEffectIntentV1,
    operationId: string): Promise<SignedPrivateBrokerEffectV1 | null> {
    const enrollment = readReviewedBrokerEnrollment(authority, trustedEnrollment, source, true);
    if (!enrollment) return null;
    const issuedAt = Date.now();
    const expiresAt = issuedAt + enrollment.proofLifetimeMs;
    const parsed = PrivateBrokerEffectRequestV1Schema.safeParse({ ...enrollment.binding, ...enrollment.target, ...intent,
        operationId, issuedAt, expiresAt });
    if (!parsed.success) return null;
    const signature = await signInstalledPrivateBrokerProof(authority, enrollment.accountSigningPublicKey, createBrokerEffectSigningInputV1(parsed.data));
    return signature && Date.now() < expiresAt ? { request: parsed.data, signature } : null;
}

/** Withdrawal signs the existing binding. Other operations also require the currently reviewed Source. */
export async function preparePrivateBrokerOperation(
    authority: InstalledAccountSigningAuthority,
    trustedEnrollment: unknown,
    source: ReviewedPrivateBrokerSource,
    intent: PrivateBrokerOperationIntent,
): Promise<SignedPrivateBrokerOperationV1 | null> {
    const enrollment = readReviewedBrokerEnrollment(authority, trustedEnrollment, source, intent.operation !== 'withdraw');
    if (!enrollment) return null;
    const { binding, target, wrappingKey, proofLifetimeMs, accountSigningPublicKey } = enrollment;

    const { operation } = intent;
    const resourceRevision = operation === 'rotate' || operation === 'withdraw' ? binding.resourceRevision + 1 : binding.resourceRevision;
    const scope = { ...binding, ...target, resourceRevision };
    let envelope;
    if ('token' in intent) {
        const publicKey = decodeCanonicalBase64UrlFixedLength(wrappingKey.publicKey, XWING_DRAFT11_PUBLIC_KEY_BYTES);
        if (!publicKey || !intent.token.trim()) return null;
        envelope = await sealPrivateBrokerCredentialV1({ keyId: wrappingKey.keyId, publicKey }, scope, intent.token.trim(), getRandomBytes);
    }
    const issuedAt = Date.now();
    const expiresAt = issuedAt + proofLifetimeMs;
    const request = PrivateBrokerOperationRequestV1Schema.safeParse({ ...scope, operation, issuedAt, expiresAt,
        ...(envelope ? { envelope } : {}), ...(operation === 'vercel.inspect' ? { operationId: randomUUID() } : {}) });
    if (!request.success) return null;
    const signature = await signInstalledPrivateBrokerProof(authority, accountSigningPublicKey, createBrokerOperationSigningInputV1(request.data));
    return signature && Date.now() < expiresAt ? { request: request.data, signature } : null;
}

type ExpectedArmingScope = Readonly<{
    scope: ArmedWorkflowRunMaterialScopeV1;
    resources: RestrictedArmingDelegationScopeV1['resources'];
    requesterBinding: AccountPqCurrentBindingProof;
    installation?: TeamControllerArmingKeyProof['installation'];
}>;

/** The captured Account client is the sole custodian of the recovery signing key. */
export async function signScopedAutomationArmingDelegation(
    authority: InstalledAccountSigningAuthority,
    expected: ExpectedArmingScope,
    requested: RestrictedArmingDelegationScopeV1,
    proof?: TeamControllerArmingKeyProof,
): Promise<RestrictedArmingDelegationV1 | null> {
    const admitted = readInstalledAccountSigningAuthority(authority);
    if (!admitted) return null;
    const { credentials, homeId, accountId } = admitted;

    const parsed = RestrictedArmingDelegationScopeV1Schema.safeParse(requested);
    if (!parsed.success) return null;
    const { delegate, sealedContentDigest, ...scope } = parsed.data;
    const exactScope = { v: 1, ...expected.scope, resources: expected.resources,
        capability: 'restrictedEnrollmentAndFirstRun' };
    if (scope.homeId !== homeId || scope.accountId !== accountId
        || createCanonicalJsonSigningInput(scope) !== createCanonicalJsonSigningInput(exactScope)) return null;

    if (expected.installation) {
        if (!sealedContentDigest || proof?.installation.installationEd25519Pk !== expected.installation.installationEd25519Pk
            || delegate.kind !== 'teamController' || expected.installation.homeId !== homeId
            || delegate.accountId !== expected.installation.accountId || delegate.machineId !== expected.installation.machineId
            || delegate.installationId !== expected.installation.installationId
            || !verifyControllerArmingKeyProofV1(parsed.data, proof)) return null;
    } else if (proof || sealedContentDigest || delegate.kind !== 'home' || delegate.keyId !== scope.armingGrantId) {
        return null;
    }

    const recoverySecret = decodeCanonicalBase64UrlFixedLength(credentials.secret, 32);
    if (!recoverySecret) return null;
    try {
        let ed25519Pk = credentials.recoveryLocator;
        if (!ed25519Pk) {
            const keys = deriveEd25519KeyPair(recoverySecret);
            try { ed25519Pk = encodeBase64(keys.publicKey, 'base64url'); }
            finally { keys.secretKey.fill(0); }
        }
        const binding = await verifyAccountPqCurrentBinding(expected.requesterBinding, { homeId, accountId, ed25519Pk });
        if (!binding || !authority.isCurrent()) return null;

        const delegation = await signRestrictedArmingDelegationV1({ scope: parsed.data, recoverySecret, randomBytes: getRandomBytes,
            accountMlDsa65Pk: binding.binding.mlDsa65Pk, teamControllerProof: proof });
        return authority.isCurrent() ? delegation : null;
    } finally {
        recoverySecret.fill(0);
    }
}

export async function prepareScopedAutomationArmingGrant(
    authority: InstalledAccountSigningAuthority,
    input: ScopedAutomationArmingGrantInput,
    custody: Readonly<{
        readOwnRecipient: () => ReturnType<typeof readAccountResourceSealRecipient>;
        transport: Omit<Parameters<typeof WithAccountInstallationCapability>[0], 'credentials' | 'homeId' | 'machineId'>;
    }>,
): Promise<PreparedScopedAutomationArmingGrant | null> {
    const admitted = readInstalledAccountSigningAuthority(authority);
    if (!admitted) return null;
    const readOwnRecipient = () => custody.readOwnRecipient().catch(error => {
        if (error instanceof AccountRecipientKeyUnavailableError) return null;
        throw error;
    });
    if (input.kind === 'hosted-channels') {
        if (input.scope.homeId !== admitted.homeId) return null;
        const grant = await prepareAutomationArmingGrantV1(input);
        if (!grant || grant.issuerMode !== 'hosted_escrow' || !grant.hostedDelivery) return null;
        const own = await readOwnRecipient();
        if (!own || !authority.isCurrent()) return null;
        const signature = await signInstalledPrivateBrokerProof(authority, own.signedXWingRecipient.binding.mlDsa65Pk,
            createHostedChannelsArmingSigningInputV1(admitted.accountId, grant));
        return signature ? { kind: input.kind, grant: { ...grant, accountSignature: signature } } : null;
    }
    const material = ArmedWorkflowRunMaterialV1Schema.safeParse(input.material);
    if (!material.success || material.data.scope.homeId !== admitted.homeId
        || material.data.scope.accountId !== admitted.accountId) return null;
    const resources: RestrictedArmingDelegationScopeV1['resources'] = [];
    for (const resource of input.resources) {
        const parsed = AutomationArmingResourceV1Schema.safeParse(resource);
        if (!parsed.success) return null;
        resources.push(parsed.data);
    }
    const own = await readOwnRecipient();
    if (!own || !authority.isCurrent()) return null;

    const requesterBinding = own.signedXWingRecipient;
    const common = { material: material.data, resources, requesterBinding,
        requesterXWingPublicKey: own.recipient.publicKey, randomBytes: getRandomBytes };
    const prepare = async (placement: Pick<DeviceArm, 'kind' | 'installation' | 'controllerAccountMlDsa65Pk' | 'requestAttestation'>
        | Pick<HostedWorkflowArm, 'kind' | 'privateBroker' | 'signBrokerArm' | 'createOperationId' | 'now'>) => {
        const expected = { scope: material.data.scope, resources, requesterBinding,
            installation: placement.kind === 'hosted-workflow' ? undefined : placement.installation };
        const prepared = await prepareAutomationArmingGrantV1({ ...common, ...placement,
            signDelegation: (scope, proof) => signScopedAutomationArmingDelegation(authority, expected, scope, proof) });
        return prepared && authority.isCurrent() ? { kind: placement.kind, grant: prepared } : null;
    };
    if (input.kind === 'hosted-workflow') {
        return await prepare({ kind: input.kind, privateBroker: input.privateBroker, now: Date.now, createOperationId: randomUUID,
            signBrokerArm: (message, accountSigningPublicKey) => signInstalledPrivateBrokerProof(authority, accountSigningPublicKey, message),
        });
    }

    const { controller } = input;
    const { credentials, homeId, accountId } = admitted;
    const { withAccountInstallationCapability } = await import('@/sync/api/machines/managedInstallationTransport');
    return await withAccountInstallationCapability({ ...custody.transport, credentials, homeId, machineId: controller.machineId }, async invoke => {
        const request = { id: 'tool.systemTasks', method: TEAM_CONTROLLER_ARMING_INSTALLATION_READ_METHOD_V1,
            params: { ...controller, homeId, accountId, resources } } satisfies TeamControllerArmingInstallationReadRequestV1;
        const response = await invoke(request);
        const facts = response?.ok ? ResourceCurrentAccountRecipientV1Schema.safeParse(response.result) : null;
        if (!facts?.success || !facts.data.installation) return null;
        const { accountSignature: _signature, ...installation } = facts.data.installation;
        const controllerAccountId = installation.accountId;
        if (installation.homeId !== homeId || installation.machineId !== controller.machineId
            || installation.installationId !== controller.installationId) return null;

        const controllerProof = controllerAccountId === accountId ? requesterBinding
            : await verifyAccountPqCurrentBinding(facts.data.signedXWingRecipient, {
                homeId, accountId: controllerAccountId, ed25519Pk: facts.data.recipientEd25519Pk,
            });
        if (!controllerProof || !authority.isCurrent()) return null;
        const controllerAccountMlDsa65Pk = controllerProof.binding.mlDsa65Pk;
        if (!await verifyMachineInstallationBindingV1({ binding: facts.data.installation,
            expected: installation, accountMlDsa65Pk: controllerAccountMlDsa65Pk })) return null;

        const kind = readAutomationDeviceArmingKindV1(accountId, controllerAccountId);
        if (kind === 'team-device' && !canArmWorkflowAwayFromOwnComputers()) {
            throw Object.assign(new Error('automation_hosted_escrow_not_supported'), { code: 'automation_hosted_escrow_not_supported' });
        }
        return await prepare({ kind, installation, controllerAccountMlDsa65Pk, requestAttestation: async scope => {
            const attestation = await invoke({ id: 'tool.systemTasks', method: TEAM_CONTROLLER_ARMING_KEY_METHOD_V1, params: scope });
            return attestation?.ok ? attestation.result : null;
        } });
    }).catch(error => {
        const code = readRpcErrorCode(error);
        // The Home answers for a controller that is not connected; the person can bring it online and retry.
        if (code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE || code === 'target_unavailable') {
            throw Object.assign(new Error('automation_controller_online_required', { cause: error }),
                { code: 'automation_controller_online_required' });
        }
        if (code === RPC_ERROR_CODES.FORBIDDEN || code === RPC_ERROR_CODES.METHOD_NOT_FOUND) return null;
        throw error;
    });
}
