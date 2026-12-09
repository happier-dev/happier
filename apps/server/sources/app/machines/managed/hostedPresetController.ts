import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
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
import { acquireAccountSessionOwnerMetadataFenceInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { MachineInstallationPublicFactsV1Schema, verifyMachineInstallationBindingV1, type MachineInstallationBindingV1, type MachineInstallationPublicFactsV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { Tx } from '@/storage/inTx';
import { admitManagedAcquire } from './managedAcquire';
import { ManagedMachineError, invalidateManagedMachineInTx, readManagedOpaquePresetContent, sameManagedInput } from './managedRows';
import {
    bindPresetAcquiredMachineToAutomationRunInTx,
} from './managedWake';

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

/**
 * Admits (or idempotently replays by `(homeId, admittedActionRequestId)`) a
 * Home-owned preset sandbox allocation through the canonical `admitManagedAcquire`
 * owner without a persistent user daemon controller.
 */
export async function admitHostedPresetSandbox(input: Readonly<{
    job: HostedPresetControllerJobCapability;
}>) {
    const { job } = input;
    const requestEnvelopeDigest = createHash('sha256')
        .update(`hosted_preset_acquire_v1:${job.homeId}:${job.requesterAccountId}:${job.requestId}:${job.presetId}`)
        .digest('hex');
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
        const binding = await verifyMachineInstallationBindingV1({ binding: restricted.binding, expected, accountMlDsa65Pk });
        if (!binding) throw new ManagedMachineError('admission_unavailable');
        verifiedRestricted = { expected, binding, accountMlDsa65Pk };
    }

    if (row.enrolledMachineId !== null) {
        const existingGuest = await tx.machine.findUnique({
            where: { id: row.enrolledMachineId },
            select: { id: true, accountId: true, accessClass: true, installationId: true, installationPublicKey: true,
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
            || !existingGuest.installationXWingPublicKey || !existingGuest.installationDataEncryptionKey
            || Buffer.from(existingGuest.installationXWingPublicKey).toString('base64url') !== verifiedRestricted.expected.installationXWingPk
            || !await verifyMachineInstallationBindingV1({ ...verifiedRestricted, binding: existingGuest.installationBinding }))) {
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
    await tx.machine.create({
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
    });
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
