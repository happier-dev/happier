import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { getActivePrismaRuntime } from '@/storage/prisma';
import {
    MACHINE_PLAIN_DATA_KEY_MARKER,
    decodeBase64,
    encodePlainMachineStoredContent,
    encodeBase64,
    machineStoredContentMatchesAccountMode,
} from '@happier-dev/protocol';
import { packSessionDataKeyBundle, serializeSessionDataKeyValue } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { deriveAccountEncryptionCurrentnessFromRow, readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { canWriteClassicalRecipientEnvelopeSetInTx, readAccountSealRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { accountSealRecipientFingerprint, sealDataKeyForAccountRecipient } from '@/app/encryption/sealToAccountRecipient';
import { isLegacyEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { readAutomationRunPresetPlacement } from '@/app/automations/automationRunPresetPlacement';
import { isTerminalAutomationRunState } from '@/app/automations/automationTypes';
import { acquireAccountSessionOwnerMetadataFenceInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { MachineInstallationPublicFactsV1Schema, type MachineInstallationBindingV1, type MachineInstallationPublicFactsV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { isMachineReachableV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { verifyRestrictedMachineProof } from '@/app/machines/installationProof';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import { serializeMachinePresence } from '@/app/machines/machineSerialization';
import {
    assertMachineInstallationSignInBoundInTx,
    bindMachineRegistrationCredentialInTx,
    requireCurrentMachineInstallationSignInInTx,
} from '@/app/machines/machineMutations';
import { ManagedMachinePresetStoredContentV1Schema, type ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { acceptHostedTermsOptInInTx } from '@/app/legal/termsAcceptance';
import { readAccountPlanLapseStateInTx } from '@/app/plans/accountPlanEntitlement';
import { assertHostedPoolFundingAdmitted, SandboxCreditError, type SandboxCredentialSource } from '@/app/sandboxes/sandboxLedger';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { Tx } from '@/storage/inTx';
import { admitManagedAcquire } from './managedAcquire';
import { resolveMachinePresetForAcquireInTx } from './machinePresetService';
import {
    ManagedMachineError,
    invalidateManagedMachineInTx,
    projectManagedAcquisitionComputeInput,
    readManagedAdmissionState,
    readManagedOpaquePresetContent,
    sameManagedInput,
} from './managedRows';
import {
    bindPresetAcquiredMachineToAutomationRunInTx,
} from './managedWake';

export type HostedReadyPlacementModeV1 = 'hosted_offline' | 'trusted_handover';

export const HostedReadyPlacementV1Schema = z.strictObject({
    homeId: z.string().min(1),
    accountId: z.string().min(1),
    managedId: z.string().min(1),
    machineId: z.string().min(1),
    installationId: z.string().min(1),
    automationId: z.string().min(1),
    runId: z.string().min(1),
    automationRunId: z.string().min(1),
    templateVersion: z.number().int().nonnegative().optional(),
    placementMode: z.enum(['hosted_offline', 'trusted_handover']),
});

/**
 * Ready placement emitted ONLY after shared enrollment and first ready
 * observation of the credential-bound installation, carrying the frozen
 * `automationId` and `templateVersion` captured at Run admission (`33b4bf85c1f`).
 */
export type HostedReadyPlacementV1 = Readonly<z.infer<typeof HostedReadyPlacementV1Schema>>;

/**
 * Home-authenticated placement pin exposed for trusted pre-ready re-seal edges
 * (`RESTRICTED-E-1208`) so the trusted daemon can verify the pinned native
 * resource and exact frozen arming revision before re-sealing grant material.
 */
export type HostedPlacementPinV1 = Readonly<{
    homeId: string;
    accountId: string;
    managedId: string;
    presetId: string;
    nativeResource: unknown;
    automationId: string;
    runId: string;
    automationRunId: string;
    templateVersion?: number;
}>;

/**
 * Job-scoped Home-owned capability for Lane 6's stateless `runtime_worker`.
 * Strictly scoped to one `(homeId, requesterAccountId, requestId, presetId)` job;
 * never a persistent fake user `Machine` row and never mintable from external HTTP input.
 */
export type HostedPresetControllerJobCapability = Readonly<{
    kind: 'hosted_runtime_controller_job';
    homeId: string;
    requesterAccountId: string;
    requestId: string;
    presetId: string;
}>;

export async function issueHostedPresetControllerJobCapabilityInTx(tx: Tx, input: Readonly<{
    homeId: string;
    requesterAccountId: string;
    requestId: string;
    presetId: string;
}>): Promise<HostedPresetControllerJobCapability> {
    if (await readCurrentServerIdentityId(process.env, tx) !== input.homeId) {
        throw new ManagedMachineError('admission_unavailable');
    }
    const account = await tx.account.findUnique({
        where: { id: input.requesterAccountId },
        select: { id: true, status: true },
    });
    if (!account || account.status !== 'active') {
        throw new ManagedMachineError('permission_denied');
    }
    return Object.freeze({
        kind: 'hosted_runtime_controller_job',
        homeId: input.homeId,
        requesterAccountId: input.requesterAccountId,
        requestId: input.requestId,
        presetId: input.presetId,
    });
}

const hostedPresetPageSize = 32;
type HostedPresetPageCursor = Readonly<{ dueAt: Date; id: string }>;

export async function readHostedPresetAutomationRunJobsInTx(tx: Tx, input: Readonly<{
    homeId: string;
    legacy: boolean;
    after?: HostedPresetPageCursor;
}>) {
    const after = input.after;
    const rows = await tx.automationRun.findMany({
        where: {
            state: 'queued',
            claimedByMachineId: null,
            assignments: { none: {} },
            automationId: { not: null },
            automation: { is: { enabled: true, deletedAt: null } },
            ...(input.legacy
                ? { admittedPresetPlacement: { equals: getActivePrismaRuntime().DbNull } }
                : { AND: [
                    { admittedPresetPlacement: jsonPathEquals(['kind'], 'hosted') },
                    { admittedPresetPlacement: jsonPathEquals(['homeId'], input.homeId) },
                ] }),
            ...(after ? { OR: [
                { dueAt: { gt: after.dueAt } },
                { dueAt: after.dueAt, id: { gt: after.id } },
            ] } : {}),
        },
        select: {
            id: true,
            automationId: true,
            accountId: true,
            dueAt: true,
            revision: true,
            admittedPresetPlacement: true,
            automation: input.legacy ? { select: { templateCiphertext: true } } : false,
        },
        orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
        take: hostedPresetPageSize,
    });
    const jobs = rows.flatMap(row => {
        const placement = readAutomationRunPresetPlacement(row);
        if (row.automationId === null || !placement || placement.homeId !== input.homeId
            || placement.controllerMachineId !== undefined) return [];
        return [{
            runId: row.id,
            automationId: row.automationId,
            templateVersion: placement.templateVersion,
            requesterAccountId: row.accountId,
            presetId: placement.presetId,
            revision: row.revision,
        }];
    });
    const last = rows.length === hostedPresetPageSize ? rows.at(-1) : undefined;
    return { jobs, next: last && { dueAt: last.dueAt, id: last.id } };
}

function computeHostedPresetAcquireRequestEnvelopeDigest(input: Readonly<{
    homeId: string;
    requesterAccountId: string;
    requestId: string;
    presetId: string;
}>): string {
    return createHash('sha256')
        .update(`hosted_preset_acquire_v1:${input.homeId}:${input.requesterAccountId}:${input.requestId}:${input.presetId}`)
        .digest('hex');
}

/**
 * Admits (or idempotently replays by `(homeId, admittedActionRequestId)`) a
 * Home-owned preset sandbox allocation through the canonical `admitManagedAcquire`
 * owner without a persistent user daemon controller.
 */
export async function admitHostedPresetSandbox(input: Readonly<{
    job: HostedPresetControllerJobCapability;
}>) {
    const { job } = input;
    const requestEnvelopeDigest = computeHostedPresetAcquireRequestEnvelopeDigest(job);
    return await admitManagedAcquire({
        hostedPreset: true,
        custodianAccountId: job.requesterAccountId,
        requesterAccountId: job.requesterAccountId,
        requestEnvelopeDigest,
        input: {
            requestId: job.requestId,
            requestEnvelopeDigest,
            continuationPresent: false,
            input: {
                selection: {
                    kind: 'preset',
                    homeId: job.homeId,
                    id: job.presetId,
                },
            },
        },
    });
}

/**
 * Enrolls a newly provisioned sandbox Machine directly under Home's job-scoped
 * controller capability (idempotent on replay) and binds `ManagedMachine` to
 * the enrolled installation without creating a fake persistent controller Machine.
 */
export async function enrollHostedPresetSandboxInTx(tx: Tx, input: Readonly<{
    job: HostedPresetControllerJobCapability;
    managedId: string;
    nativeResource: Prisma.InputJsonValue;
    installationPublicKey: Uint8Array;
    metadata?: Readonly<Record<string, unknown>>;
    encryptedMetadata?: string;
    dataEncryptionKey?: Uint8Array | null;
    /** The native bootstrap's pinned installation and the trusted Account holder's response. */
    restrictedInstallation?: Readonly<{
        machineId: string;
        installation: MachineInstallationPublicFactsV1;
        binding: MachineInstallationBindingV1;
        /**
         * Current Account sign-in bound into the Restricted Machine row (`e32ce4b1e17` convergence).
         * SECURITY: Only a caller that has verified possession of this sign-in (or the daemon's
         * own authenticated registration path) may supply `signIn`.
         */
        signIn?: Readonly<{
            signInId: string;
            tokenEpoch: number;
        }>;
    }>;
}>): Promise<Readonly<{
    managedId: string;
    enrolledMachineId: string;
    installationId: string;
    alreadyEnrolled?: boolean;
}>> {
    const { job } = input;
    if (await readCurrentServerIdentityId(process.env, tx) !== job.homeId) {
        throw new ManagedMachineError('admission_unavailable');
    }
    const row = await tx.managedMachine.findUnique({ where: { id: input.managedId } });
    if (
        !row
        || row.homeId !== job.homeId
        || row.custodianAccountId !== job.requesterAccountId
        || row.controllerMachineId !== null
        || row.controllerInstallationId !== null
        || row.admittedActionRequestId !== job.requestId
        || row.presetId !== job.presetId
        || row.creationState !== 'active'
        || row.archivedAt !== null
    ) {
        throw new ManagedMachineError('admission_unavailable');
    }
    const retained = ManagedMachinePresetStoredContentV1Schema.safeParse(readManagedOpaquePresetContent(row).content);
    const nativeResult = retained.data?.t === 'plain' ? retained.data.v.nativeResult : undefined;
    const resource = nativeResult?.kind === 'bound' ? nativeResult.resource : undefined;
    const restricted = input.restrictedInstallation;
    if ((restricted && !resource) || (resource && !sameManagedInput(resource.value, input.nativeResource))) {
        throw new ManagedMachineError('resource_mismatch');
    }

    let verifiedRestricted: Readonly<{
        expected: Omit<MachineInstallationBindingV1, 'accountSignature'>;
        binding: MachineInstallationBindingV1;
        accountMlDsa65Pk: string;
    }> | undefined;
    if (restricted) {
        const installation = MachineInstallationPublicFactsV1Schema.safeParse(restricted.installation);
        if (!pqcWriterActivationEnabled || input.encryptedMetadata !== undefined || input.dataEncryptionKey != null
            || !installation.success
            || Buffer.from(input.installationPublicKey).toString('base64url') !== installation.data.installationEd25519Pk) {
            throw new ManagedMachineError('admission_unavailable');
        }
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, job.requesterAccountId, 'content');
        const account = await readCurrentAccountPqBindingInTx(tx, job.requesterAccountId);
        if (!account) throw new ManagedMachineError('admission_unavailable');
        const expected = { v: 1 as const, homeId: job.homeId, accountId: job.requesterAccountId,
            machineId: restricted.machineId, ...installation.data };
        const accountMlDsa65Pk = account.binding.mlDsa65Pk;
        const binding = await verifyRestrictedMachineProof({ binding: restricted.binding, expected, accountMlDsa65Pk });
        if (!binding) throw new ManagedMachineError('admission_unavailable');
        if (restricted.signIn) {
            await requireCurrentMachineInstallationSignInInTx(tx, job.requesterAccountId, {
                tokenEpoch: restricted.signIn.tokenEpoch,
                currentSignInId: restricted.signIn.signInId,
                signInId: restricted.signIn.signInId,
            });
        }
        verifiedRestricted = { expected, binding, accountMlDsa65Pk };
    }

    if (row.enrolledMachineId !== null) {
        const existingGuest = await tx.machine.findUnique({
            where: { id: row.enrolledMachineId },
            select: { id: true, accountId: true, accessClass: true, signInId: true, installationId: true, installationPublicKey: true,
                installationXWingPublicKey: true, installationBinding: true, installationDataEncryptionKey: true,
                revokedAt: true, replacedByMachineId: true },
        });
        if (
            !existingGuest
            || existingGuest.accountId !== job.requesterAccountId
            || classifyMachineAvailabilityState(existingGuest) !== 'available'
            || !existingGuest.installationId
            || (existingGuest.accessClass === 'restricted') !== Boolean(verifiedRestricted)
            || (pqcWriterActivationEnabled && (!existingGuest.installationPublicKey
                || !Buffer.from(existingGuest.installationPublicKey).equals(input.installationPublicKey)))
        ) {
            throw new ManagedMachineError('enrollment_retired');
        }
        if (verifiedRestricted && (existingGuest.id !== verifiedRestricted.expected.machineId
            || existingGuest.installationId !== verifiedRestricted.expected.installationId
            || (restricted?.signIn && existingGuest.signInId !== restricted.signIn.signInId)
            || !existingGuest.installationXWingPublicKey || !existingGuest.installationDataEncryptionKey
            || Buffer.from(existingGuest.installationXWingPublicKey).toString('base64url') !== verifiedRestricted.expected.installationXWingPk
            || !await verifyRestrictedMachineProof({ ...verifiedRestricted, binding: existingGuest.installationBinding }))) {
            throw new ManagedMachineError('enrollment_retired');
        }
        return {
            managedId: row.id,
            enrolledMachineId: existingGuest.id,
            installationId: existingGuest.installationId,
            alreadyEnrolled: true,
        };
    }

    const account = await tx.account.findUnique({
        where: { id: job.requesterAccountId },
        select: { publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true },
    });
    const currentness = account ? deriveAccountEncryptionCurrentnessFromRow(account) : null;
    if (currentness?.status !== 'ready') throw new ManagedMachineError('admission_unavailable');
    const mode = currentness.currentness.encryptionMode;
    if (verifiedRestricted && mode !== 'e2ee') throw new ManagedMachineError('admission_unavailable');
    const initialMetadata = {
        host: 'hosted-sandbox', platform: 'linux', happyCliVersion: 'hosted',
        homeDir: '/home/sandbox', happyHomeDir: '/home/sandbox/.happier',
        ...(input.metadata ?? {}),
    };
    let metadata: string;
    let dataEncryptionKey: Uint8Array<ArrayBuffer> | null;
    let installationDataEncryptionKey: Uint8Array<ArrayBuffer> | null = null;
    let contentPublicKeyFingerprint = currentness.currentness.contentPublicKeyFingerprint;
    if (mode === 'plain') {
        if (input.encryptedMetadata !== undefined || (input.dataEncryptionKey != null
            && !machineStoredContentMatchesAccountMode({ mode: 'plain', metadata: encodePlainMachineStoredContent(initialMetadata), dataEncryptionKey: input.dataEncryptionKey }))) {
            throw new ManagedMachineError('admission_unavailable');
        }
        metadata = encodePlainMachineStoredContent(initialMetadata);
        dataEncryptionKey = new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'));
    } else if (input.encryptedMetadata !== undefined) {
        metadata = input.encryptedMetadata;
        dataEncryptionKey = input.dataEncryptionKey == null ? null : new Uint8Array(input.dataEncryptionKey);
        // A supplied LEGACY wrap targets the classical key, which a rotation retires.
        if (dataEncryptionKey && isLegacyEncryptedDataKeyEnvelopeV1(dataEncryptionKey)
            && !await canWriteClassicalRecipientEnvelopeSetInTx(tx, [job.requesterAccountId])) {
            throw new ManagedMachineError('admission_unavailable');
        }
    } else {
        const recipient = await readAccountSealRecipientInTx(tx, job.requesterAccountId);
        if (input.dataEncryptionKey != null || (recipient.kind !== 'legacy' && recipient.kind !== 'other')
            || (verifiedRestricted && recipient.kind !== 'other')) {
            throw new ManagedMachineError('admission_unavailable');
        }
        const dataKey = randomBytes(32);
        try {
            const nonce = randomBytes(12);
            const cipher = createCipheriv('aes-256-gcm', dataKey, nonce);
            const ciphertext = Buffer.concat([cipher.update(serializeSessionDataKeyValue(initialMetadata), 'utf8'), cipher.final()]);
            metadata = encodeBase64(packSessionDataKeyBundle({ nonce, ciphertext, authTag: cipher.getAuthTag(), version: 0 }));
            dataEncryptionKey = await sealDataKeyForAccountRecipient({ recipient, purpose: 'machine', dataKey });
            if (verifiedRestricted) {
                installationDataEncryptionKey = await sealMachineInstallationDataKeyEnvelopeV1({
                    ...verifiedRestricted, dataKey, scope: { purpose: 'machine' }, randomBytes,
                });
                if (!installationDataEncryptionKey) throw new ManagedMachineError('admission_unavailable');
            }
            contentPublicKeyFingerprint = accountSealRecipientFingerprint(recipient);
        } finally {
            dataKey.fill(0);
        }
    }
    if (!machineStoredContentMatchesAccountMode({ mode, metadata, dataEncryptionKey })) {
        throw new ManagedMachineError('admission_unavailable');
    }
    const machineId = verifiedRestricted?.binding.machineId ?? randomUUID();
    const installationId = verifiedRestricted?.binding.installationId ?? randomUUID();
    const createdMachine = await tx.machine.create({
        data: {
            id: machineId,
            accountId: job.requesterAccountId,
            installationId,
            active: false,
            installationPublicKey: new Uint8Array(input.installationPublicKey),
            ...(verifiedRestricted ? {
                accessClass: 'restricted' as const,
                installationBinding: verifiedRestricted.binding,
                installationXWingPublicKey: new Uint8Array(decodeBase64(verifiedRestricted.binding.installationXWingPk, 'base64url')),
                installationDataEncryptionKey,
            } : {}),
            metadata,
            dataEncryptionKey,
            contentPublicKeyFingerprint,
        },
        select: {
            id: true,
            accountId: true,
            kind: true,
            signInId: true,
            deploymentAppDeploymentId: true,
            replacedByMachineId: true,
            installationId: true,
            installationPublicKey: true,
        },
    });
    if (restricted?.signIn) {
        const credential = {
            tokenEpoch: restricted.signIn.tokenEpoch,
            currentSignInId: restricted.signIn.signInId,
            signInId: restricted.signIn.signInId,
        };
        await bindMachineRegistrationCredentialInTx(tx, createdMachine, credential);
        await assertMachineInstallationSignInBoundInTx(tx, createdMachine.id, restricted.signIn.signInId);
    }
    const updated = await tx.managedMachine.updateMany({
        where: {
            id: row.id,
            enrolledMachineId: null,
            creationState: 'active',
            archivedAt: null,
            intentRevision: row.intentRevision,
        },
        data: {
            enrolledMachineId: machineId,
            allocation: 'bound',
            ...(resource === undefined ? { resource: input.nativeResource } : {}),
            intentRevision: { increment: 1 },
        },
    });
    if (updated.count !== 1) {
        throw new ManagedMachineError('intent_changed');
    }
    const refreshed = await tx.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
    await invalidateManagedMachineInTx(tx, refreshed);
    return {
        managedId: row.id,
        enrolledMachineId: machineId,
        installationId,
    };
}

/** Verifies the admitted hosted Run is still queued and unbound before enrolling a new sandbox. */
export async function assertHostedPresetRunStillQueuedInTx(tx: Tx, input: Readonly<{
    homeId: string;
    runId: string;
    requesterAccountId: string;
    presetId: string;
}>): Promise<void> {
    const run = await tx.automationRun.findUnique({
        where: { id: input.runId },
        select: {
            id: true,
            accountId: true,
            state: true,
            claimedByMachineId: true,
            admittedPresetPlacement: true,
            assignments: { select: { machineId: true }, take: 1 },
            automation: { select: { templateCiphertext: true } },
        },
    });
    const placement = run && readAutomationRunPresetPlacement(run);
    if (
        !run
        || run.accountId !== input.requesterAccountId
        || run.state !== 'queued'
        || run.claimedByMachineId !== null
        || run.assignments.length > 0
        || !placement
        || placement.homeId !== input.homeId
        || placement.presetId !== input.presetId
        || placement.controllerMachineId !== undefined
    ) {
        throw new ManagedMachineError('admission_unavailable');
    }
}

/**
 * Reads the Home-authenticated placement pin for a hosted preset allocation
 * (`RESTRICTED-E-1208`), preserving the frozen `automationId` and `templateVersion`
 * captured at Run admission (`33b4bf85c1f`). Never reads the live Automation revision.
 */
export async function readHostedPresetPlacementPinInTx(tx: Tx, input: Readonly<{
    homeId: string;
    managedId: string;
    runId: string;
}>): Promise<HostedPlacementPinV1 | null> {
    if (await readCurrentServerIdentityId(process.env, tx) !== input.homeId) return null;
    const [managed, run] = await Promise.all([
        tx.managedMachine.findUnique({ where: { id: input.managedId } }),
        tx.automationRun.findUnique({
            where: { id: input.runId },
            select: {
                id: true,
                accountId: true,
                automationId: true,
                state: true,
                claimedByMachineId: true,
                admittedPresetPlacement: true,
                automation: { select: { templateCiphertext: true } },
            },
        }),
    ]);
    const placement = run && readAutomationRunPresetPlacement(run);
    if (
        !managed
        || !run
        || !placement
        || run.automationId === null
        || managed.homeId !== input.homeId
        || managed.controllerMachineId !== null
        || managed.controllerInstallationId !== null
        || managed.custodianAccountId !== run.accountId
        || managed.admittedActionRequestId !== run.id
        || managed.presetId !== placement.presetId
        || managed.creationState !== 'active'
        || managed.archivedAt !== null
        || managed.allocation !== 'bound'
        || placement.homeId !== input.homeId
        || placement.controllerMachineId !== undefined
    ) {
        return null;
    }
    const retained = ManagedMachinePresetStoredContentV1Schema.safeParse(readManagedOpaquePresetContent(managed).content);
    const nativeResource = retained.data?.t === 'plain' && retained.data.v.nativeResult?.kind === 'bound'
        ? retained.data.v.nativeResult.resource.value
        : managed.resource;
    if (nativeResource == null) return null;
    return Object.freeze({
        homeId: managed.homeId,
        accountId: run.accountId,
        managedId: managed.id,
        presetId: placement.presetId,
        nativeResource,
        automationId: run.automationId,
        runId: run.id,
        automationRunId: run.id,
        ...(placement.templateVersion === undefined ? {} : { templateVersion: placement.templateVersion }),
    });
}

/**
 * Resolves `HostedReadyPlacementV1` ONLY after shared enrollment AND first ready
 * observation of the credential-bound installation (`Machine.active === true`,
 * reachable, available, matching `installationId`, and bound `signInId` for
 * `restricted` rows). Treats inactive or pre-enrollment rows as incomplete.
 */
export async function readHostedPresetReadyPlacementInTx(tx: Tx, input: Readonly<{
    homeId: string;
    managedId: string;
    runId: string;
    placementMode?: HostedReadyPlacementModeV1;
}>): Promise<HostedReadyPlacementV1 | null> {
    if (await readCurrentServerIdentityId(process.env, tx) !== input.homeId) return null;
    const managed = await tx.managedMachine.findUnique({
        where: { id: input.managedId },
        select: {
            id: true,
            homeId: true,
            custodianAccountId: true,
            controllerMachineId: true,
            controllerInstallationId: true,
            admittedActionRequestId: true,
            presetId: true,
            creationState: true,
            archivedAt: true,
            allocation: true,
            desired: true,
            enrolledMachineId: true,
            enrolledMachine: {
                select: {
                    id: true,
                    accountId: true,
                    installationId: true,
                    accessClass: true,
                    signInId: true,
                    installationBinding: true,
                    active: true,
                    lastActiveAt: true,
                    revokedAt: true,
                    replacedByMachineId: true,
                },
            },
        },
    });
    if (
        !managed
        || managed.homeId !== input.homeId
        || managed.controllerMachineId !== null
        || managed.controllerInstallationId !== null
        || managed.admittedActionRequestId !== input.runId
        || managed.creationState !== 'active'
        || managed.archivedAt !== null
        || managed.allocation !== 'bound'
        || managed.desired !== 'start'
        || !managed.enrolledMachineId
        || !managed.enrolledMachine
    ) {
        return null;
    }
    const guest = managed.enrolledMachine;
    if (
        guest.accountId !== managed.custodianAccountId
        || classifyMachineAvailabilityState(guest) !== 'available'
        || !guest.installationId
        || !isMachineReachableV1({ machine: serializeMachinePresence(guest) })
    ) {
        return null;
    }
    // Restricted Machines must carry their bound sign-in and verified binding
    // (`e32ce4b1e17` convergence) before emitting ready placement.
    if (guest.accessClass === 'restricted' && (!guest.signInId || !guest.installationBinding)) {
        return null;
    }
    const run = await tx.automationRun.findUnique({
        where: { id: input.runId },
        select: {
            id: true,
            accountId: true,
            automationId: true,
            state: true,
            claimedByMachineId: true,
            admittedPresetPlacement: true,
            assignments: { select: { machineId: true }, take: 1 },
            automation: { select: { templateCiphertext: true } },
        },
    });
    const placement = run && readAutomationRunPresetPlacement(run);
    if (
        !run
        || !placement
        || run.automationId === null
        || run.accountId !== managed.custodianAccountId
        || run.state !== 'queued'
        || run.claimedByMachineId !== null
        || run.assignments.length > 0
        || placement.homeId !== input.homeId
        || placement.presetId !== managed.presetId
        || placement.controllerMachineId !== undefined
    ) {
        return null;
    }
    return Object.freeze(HostedReadyPlacementV1Schema.parse({
        homeId: managed.homeId,
        accountId: run.accountId,
        managedId: managed.id,
        machineId: guest.id,
        installationId: guest.installationId,
        automationId: run.automationId,
        runId: run.id,
        automationRunId: run.id,
        ...(placement.templateVersion === undefined ? {} : { templateVersion: placement.templateVersion }),
        placementMode: input.placementMode ?? 'hosted_offline',
    }));
}

export type HostedReusableMachineCandidate = Readonly<{
    managedId: string;
    enrolledMachineId: string;
    installationId: string;
    fundingSource: SandboxCredentialSource;
    funding?: ManagedMachinePresetContentV1['funding'];
    launch?: ManagedMachinePresetContentV1['launch'];
    lifecycleState: 'stopped' | 'archived';
    recoveryRef?: string;
}>;

/**
 * Pure read lookup for a stopped or archived hosted `ManagedMachine` eligible
 * for reuse on the same `(homeId, requesterAccountId, presetId)` and current
 * preset revision. For `happierCredits` presets, enforces active non-lapsed
 * entitlement before returning a candidate for billed lease re-wake.
 */
export async function findReusableHostedPresetMachineCandidateInTx(tx: Tx, input: Readonly<{
    homeId: string;
    requesterAccountId: string;
    presetId: string;
    runId: string;
    now?: Date;
}>): Promise<HostedReusableMachineCandidate | null> {
    if (await readCurrentServerIdentityId(process.env, tx) !== input.homeId) return null;
    const existingForRun = await tx.managedMachine.findUnique({
        where: { homeId_admittedActionRequestId: { homeId: input.homeId, admittedActionRequestId: input.runId } },
        select: { id: true },
    });
    if (existingForRun) return null;
    const selected = await resolveMachinePresetForAcquireInTx(tx, {
        accountId: input.requesterAccountId,
        homeId: input.homeId,
        id: input.presetId,
        checkCapacity: false,
        hosted: true,
    });
    if (selected.kind !== 'ready' || selected.preset.controller !== undefined || selected.custodianAccountId !== input.requesterAccountId) {
        return null;
    }
    const hostedContent = selected.presetContent.content.t === 'plain'
        ? ManagedMachinePresetStoredContentV1Schema.parse(selected.presetContent.content) : undefined;
    const hostedPresetFacts = hostedContent?.t === 'plain' ? hostedContent.v : undefined;
    const fundingSource = assertHostedPoolFundingAdmitted(hostedPresetFacts?.funding, process.env);
    if (fundingSource === 'happier_compute_pool') {
        const lapse = await readAccountPlanLapseStateInTx(tx, input.requesterAccountId, process.env, input.now ?? new Date());
        if (lapse.lapsed) throw new SandboxCreditError('plan_lapsed');
    }
    const account = await tx.account.findUnique({ where: { id: input.requesterAccountId }, select: { status: true } });
    if (account?.status !== 'active') throw new ManagedMachineError('permission_denied');

    const presetRevision = selected.preset.revision;
    const presetConfigurationRevision = selected.preset.configurationRevision ?? 0;
    const candidates = await tx.managedMachine.findMany({
        where: {
            homeId: input.homeId,
            custodianAccountId: input.requesterAccountId,
            presetId: input.presetId,
            presetRevision,
            presetConfigurationRevision,
            controllerMachineId: null,
            controllerInstallationId: null,
            creationState: 'active',
            archivedAt: null,
            allocation: 'bound',
            desired: 'stop',
            enrolledMachineId: { not: null },
            enrolledMachine: {
                is: {
                    accountId: input.requesterAccountId,
                    revokedAt: null,
                    replacedByMachineId: null,
                    installationId: { not: null },
                },
            },
        },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        select: {
            id: true,
            admittedActionRequestId: true,
            admittedInput: true,
            enrolledMachineId: true,
            enrolledMachine: { select: { installationId: true } },
        },
    });
    if (candidates.length === 0) return null;
    const runStateById = new Map<string, string>();
    for (const ids of portableQueryChunks({
        values: candidates.map(candidate => candidate.admittedActionRequestId),
        bindingsPerValue: 1,
        fixedBindings: 4,
    })) {
        const previousRuns = await tx.automationRun.findMany({
            where: { id: { in: [...ids] } },
            select: { id: true, state: true },
        });
        for (const run of previousRuns) runStateById.set(run.id, run.state);
    }
    for (const candidate of candidates) {
        if (!candidate.enrolledMachineId || !candidate.enrolledMachine?.installationId) continue;
        const previousState = runStateById.get(candidate.admittedActionRequestId);
        if (previousState !== undefined && !isTerminalAutomationRunState(previousState)) continue;
        const hostedLifecycle = readManagedAdmissionState(candidate.admittedInput).hostedLifecycle;
        return {
            managedId: candidate.id,
            enrolledMachineId: candidate.enrolledMachineId,
            installationId: candidate.enrolledMachine.installationId,
            fundingSource,
            ...(hostedPresetFacts?.funding ? { funding: hostedPresetFacts.funding } : {}),
            ...(hostedPresetFacts?.launch ? { launch: hostedPresetFacts.launch } : {}),
            lifecycleState: hostedLifecycle?.state === 'archived' ? 'archived' : 'stopped',
            ...(hostedLifecycle?.recoveryRef ? { recoveryRef: hostedLifecycle.recoveryRef } : {}),
        };
    }
    return null;
}

/**
 * Atomically claims an existing stopped or archived hosted `ManagedMachine`
 * for a new queued Automation Run on the same `(homeId, requesterAccountId, presetId)`
 * and current preset revision, reusing the enrolled sandbox without provisioning
 * a second machine. Funded `happierCredits` sandboxes require a verified reserved
 * billed lease (`fundedLease`) and active non-lapsed entitlement (never unbilled).
 */
export async function findAndClaimStoppedHostedPresetMachineInTx(tx: Tx, input: Readonly<{
    homeId: string;
    requesterAccountId: string;
    presetId: string;
    runId: string;
    managedId?: string;
    fundedLease?: Readonly<{ leaseId: string; fenceToken: string }>;
    now?: Date;
}>): Promise<Readonly<{
    managedId: string;
    enrolledMachineId: string;
    installationId: string;
}> | null> {
    if (await readCurrentServerIdentityId(process.env, tx) !== input.homeId) return null;
    const existingForRun = await tx.managedMachine.findUnique({
        where: { homeId_admittedActionRequestId: { homeId: input.homeId, admittedActionRequestId: input.runId } },
        select: { id: true },
    });
    if (existingForRun) return null;
    const selected = await resolveMachinePresetForAcquireInTx(tx, {
        accountId: input.requesterAccountId,
        homeId: input.homeId,
        id: input.presetId,
        checkCapacity: false,
        hosted: true,
    });
    if (selected.kind !== 'ready' || selected.preset.controller !== undefined || selected.custodianAccountId !== input.requesterAccountId) {
        return null;
    }
    const hostedContent = selected.presetContent.content.t === 'plain'
        ? ManagedMachinePresetStoredContentV1Schema.parse(selected.presetContent.content) : undefined;
    const hostedPresetFacts = hostedContent?.t === 'plain' ? hostedContent.v : undefined;
    const fundingSource = assertHostedPoolFundingAdmitted(hostedPresetFacts?.funding, process.env);
    if (fundingSource === 'happier_compute_pool') {
        // Pool-billed sandboxes MUST carry a verified reserved billed lease; never reuse unbilled.
        if (!input.fundedLease) return null;
        const lapse = await readAccountPlanLapseStateInTx(tx, input.requesterAccountId, process.env, input.now ?? new Date());
        if (lapse.lapsed) throw new SandboxCreditError('plan_lapsed');
    }
    const account = await tx.account.findUnique({ where: { id: input.requesterAccountId }, select: { status: true } });
    if (account?.status !== 'active') throw new ManagedMachineError('permission_denied');
    await acceptHostedTermsOptInInTx(tx, { accountId: input.requesterAccountId, context: 'cloud_machine', env: process.env });

    const presetRevision = selected.preset.revision;
    const presetConfigurationRevision = selected.preset.configurationRevision ?? 0;
    const candidates = await tx.managedMachine.findMany({
        where: {
            ...(input.managedId ? { id: input.managedId } : {}),
            homeId: input.homeId,
            custodianAccountId: input.requesterAccountId,
            presetId: input.presetId,
            presetRevision,
            presetConfigurationRevision,
            controllerMachineId: null,
            controllerInstallationId: null,
            creationState: 'active',
            archivedAt: null,
            allocation: 'bound',
            desired: 'stop',
            enrolledMachineId: { not: null },
            enrolledMachine: {
                is: {
                    accountId: input.requesterAccountId,
                    revokedAt: null,
                    replacedByMachineId: null,
                    installationId: { not: null },
                },
            },
        },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        select: {
            id: true,
            admittedActionRequestId: true,
            admittedInput: true,
            intentRevision: true,
            enrolledMachineId: true,
            enrolledMachine: { select: { installationId: true } },
        },
    });
    if (candidates.length === 0) return null;
    const runStateById = new Map<string, string>();
    for (const ids of portableQueryChunks({
        values: candidates.map(candidate => candidate.admittedActionRequestId),
        bindingsPerValue: 1,
        fixedBindings: 4,
    })) {
        const previousRuns = await tx.automationRun.findMany({
            where: { id: { in: [...ids] } },
            select: { id: true, state: true },
        });
        for (const run of previousRuns) runStateById.set(run.id, run.state);
    }
    const requestEnvelopeDigest = computeHostedPresetAcquireRequestEnvelopeDigest({
        homeId: input.homeId,
        requesterAccountId: input.requesterAccountId,
        requestId: input.runId,
        presetId: input.presetId,
    });
    const computeInput = projectManagedAcquisitionComputeInput({
        selection: {
            kind: 'preset',
            homeId: input.homeId,
            id: input.presetId,
            revision: presetRevision,
        },
    });
    for (const candidate of candidates) {
        if (!candidate.enrolledMachineId || !candidate.enrolledMachine?.installationId) continue;
        const previousState = runStateById.get(candidate.admittedActionRequestId);
        if (previousState !== undefined && !isTerminalAutomationRunState(previousState)) continue;
        if (fundingSource === 'happier_compute_pool') {
            const lease = await tx.hostedSandboxLease.findUnique({
                where: { id: input.fundedLease!.leaseId },
                select: { managedMachineId: true, accountId: true, status: true, fenceToken: true },
            });
            if (
                !lease
                || lease.managedMachineId !== candidate.id
                || lease.accountId !== input.requesterAccountId
                || lease.status !== 'reserved'
                || lease.fenceToken !== input.fundedLease!.fenceToken
            ) {
                continue;
            }
        }
        const {
            currentAdmission: _clearedAdmission,
            submittedEffect: _clearedEffect,
            hostedLifecycle: _clearedLifecycle,
            ...retainedAdmitted
        } = readManagedAdmissionState(candidate.admittedInput);
        const nextAdmittedInput = {
            ...retainedAdmitted,
            computeInput,
            continuation: null,
            enrollmentAccountId: input.requesterAccountId,
            requestEnvelopeDigest,
            ...(fundingSource === 'happier_compute_pool'
                ? { hostedLifecycle: { state: 'running' as const, archiveAt: null, deleteAt: null } }
                : {}),
        };
        const claimed = await tx.managedMachine.updateMany({
            where: {
                id: candidate.id,
                desired: 'stop',
                creationState: 'active',
                archivedAt: null,
                allocation: 'bound',
                intentRevision: candidate.intentRevision,
            },
            data: {
                desired: 'start',
                desiredWhen: 'now',
                admittedActionRequestId: input.runId,
                admittedInput: nextAdmittedInput,
                intentRevision: { increment: 1 },
            },
        });
        if (claimed.count !== 1) continue;
        const refreshed = await tx.managedMachine.findUniqueOrThrow({ where: { id: candidate.id } });
        await invalidateManagedMachineInTx(tx, refreshed);
        return {
            managedId: candidate.id,
            enrolledMachineId: candidate.enrolledMachineId,
            installationId: candidate.enrolledMachine.installationId,
        };
    }
    return null;
}

/** Binds a Home-enrolled hosted preset sandbox to its waiting Automation Run. */
export async function bindHostedPresetSandboxToAutomationRunInTx(tx: Tx, input: Readonly<{
    job: HostedPresetControllerJobCapability;
    managedId: string;
    enrolledMachineId: string;
}>) {
    return await bindPresetAcquiredMachineToAutomationRunInTx(tx, {
        custodianAccountId: input.job.requesterAccountId,
        homeId: input.job.homeId,
        runId: input.job.requestId,
        managedId: input.managedId,
        enrolledMachineId: input.enrolledMachineId,
    });
}
