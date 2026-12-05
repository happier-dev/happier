import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
    MACHINE_PLAIN_DATA_KEY_MARKER,
    decodeBase64,
    encodePlainMachineStoredContent,
    encodeBase64,
    machineStoredContentMatchesAccountMode,
    sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol';
import { packSessionDataKeyBundle, serializeSessionDataKeyValue } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { deriveAccountEncryptionCurrentnessFromRow } from '@/app/encryption/accountContentKeyAdmission';
import { parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import { db } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { admitManagedAcquire } from './managedAcquire';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedMachineError, invalidateManagedMachineInTx, readStoredOpaquePresetLaunch } from './managedRows';
import {
    bindPresetAcquiredMachineToAutomationRunInTx,
    bindPresetAcquiredMachineToWebhookDeliveryInTx,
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

/**
 * Reads queued Home-owned (`controllerMachineId === undefined`) Automation Runs
 * waiting for stateless `runtime_worker` preset acquisition.
 */
export async function readHostedPresetAutomationRunJobsInTx(tx: Tx, input: Readonly<{
    homeId: string;
    limit?: number;
}>): Promise<readonly Readonly<{
    runId: string;
    requesterAccountId: string;
    presetId: string;
    revision: number;
}>[]> {
    if (await readCurrentServerIdentityId(process.env, tx) !== input.homeId) return [];
    const rows = await tx.automationRun.findMany({
        where: {
            state: 'queued',
            claimedByMachineId: null,
            assignments: { none: {} },
            automationId: { not: null },
            automation: { is: { enabled: true, deletedAt: null } },
        },
        select: {
            id: true,
            accountId: true,
            revision: true,
            automation: { select: { templateCiphertext: true } },
        },
        orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
        take: input.limit ?? 32,
    });
    const out: Array<{ runId: string; requesterAccountId: string; presetId: string; revision: number }> = [];
    for (const row of rows) {
        if (!row.automation?.templateCiphertext) continue;
        const parsed = parseAutomationStoredWorkflowDefinitionRecipeV2(row.automation.templateCiphertext);
        if (parsed.kind !== 'available' || !parsed.recipe.presetTarget) continue;
        const { presetTarget } = parsed.recipe;
        if (presetTarget.homeId !== input.homeId || presetTarget.controllerMachineId !== undefined) continue;
        out.push({
            runId: row.id,
            requesterAccountId: row.accountId,
            presetId: presetTarget.presetId,
            revision: row.revision,
        });
    }
    return out;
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
    const presetRow = await db.managedMachinePreset.findFirst({
        where: { id: job.presetId, homeId: job.homeId },
        select: { revision: true, launch: true },
    });
    if (!presetRow) {
        throw new ManagedMachineError('preset_not_found');
    }
    const stored = ManagedMachinePresetStoredContentV1Schema.safeParse(readStoredOpaquePresetLaunch(presetRow.launch).content);
    const hostedProviderSecretRef = stored.success && stored.data.t === 'plain'
        ? stored.data.v.hostedProviderSecretRef : undefined;
    const requestEnvelopeDigest = createHash('sha256')
        .update(`hosted_preset_acquire_v1:${job.homeId}:${job.requesterAccountId}:${job.requestId}:${job.presetId}`)
        .digest('hex');
    return await admitManagedAcquire({
        ...(hostedProviderSecretRef ? { hostedProviderSecretRef } : {}),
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
                    revision: presetRow.revision,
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
    if (row.enrolledMachineId !== null) {
        const existingGuest = await tx.machine.findUnique({
            where: { id: row.enrolledMachineId },
            select: { id: true, accountId: true, installationId: true, revokedAt: true, replacedByMachineId: true },
        });
        if (
            !existingGuest
            || existingGuest.accountId !== job.requesterAccountId
            || classifyMachineAvailabilityState(existingGuest) !== 'available'
            || !existingGuest.installationId
        ) {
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
    const initialMetadata = {
        host: 'hosted-sandbox', platform: 'linux', happyCliVersion: 'hosted',
        homeDir: '/home/sandbox', happyHomeDir: '/home/sandbox/.happier',
        ...(input.metadata ?? {}),
    };
    let metadata: string;
    let dataEncryptionKey: Uint8Array<ArrayBuffer> | null;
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
    } else {
        if (input.dataEncryptionKey != null || !currentness.currentness.contentPublicKey) {
            throw new ManagedMachineError('admission_unavailable');
        }
        const dataKey = randomBytes(32);
        try {
            const nonce = randomBytes(12);
            const cipher = createCipheriv('aes-256-gcm', dataKey, nonce);
            const ciphertext = Buffer.concat([cipher.update(serializeSessionDataKeyValue(initialMetadata), 'utf8'), cipher.final()]);
            metadata = encodeBase64(packSessionDataKeyBundle({ nonce, ciphertext, authTag: cipher.getAuthTag(), version: 0 }));
            dataEncryptionKey = sealEncryptedDataKeyEnvelopeV1({ dataKey, recipientPublicKey: currentness.currentness.contentPublicKey, randomBytes });
        } finally {
            dataKey.fill(0);
        }
    }
    if (!machineStoredContentMatchesAccountMode({ mode, metadata, dataEncryptionKey })) {
        throw new ManagedMachineError('admission_unavailable');
    }
    const machineId = randomUUID();
    const installationId = randomUUID();
    await tx.machine.create({
        data: {
            id: machineId,
            accountId: job.requesterAccountId,
            installationId,
            active: true,
            installationPublicKey: new Uint8Array(input.installationPublicKey),
            metadata,
            dataEncryptionKey,
            contentPublicKeyFingerprint: currentness.currentness.contentPublicKeyFingerprint,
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
            resource: input.nativeResource,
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

/** Binds a Home-enrolled hosted preset sandbox to its waiting durable Webhook Delivery. */
export async function bindHostedPresetSandboxToWebhookDeliveryInTx(tx: Tx, input: Readonly<{
    job: HostedPresetControllerJobCapability;
    managedId: string;
    enrolledMachineId: string;
}>) {
    return await bindPresetAcquiredMachineToWebhookDeliveryInTx(tx, {
        custodianAccountId: input.job.requesterAccountId,
        homeId: input.job.homeId,
        deliveryId: input.job.requestId,
        presetId: input.job.presetId,
        managedId: input.managedId,
        enrolledMachineId: input.enrolledMachineId,
    });
}
