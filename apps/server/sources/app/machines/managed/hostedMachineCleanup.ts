import { randomBytes } from 'node:crypto';
import { executeManagedMachineDeleteIntent } from '@happier-dev/cli-common/machines/managed';
import { hydrateManagedOpaquePresetMachineV1, prepareManagedOpaquePresetReportV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { HOSTED_SANDBOX_DELETE_AFTER_MS, isManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import {
    ManagedMachinePresetStoredContentV1Schema,
    openManagedMachinePresetRecipientProjectionWithDataKeyV1,
    type ManagedMachinePresetContentV1,
    type ManagedMachinePresetStoredContentV1,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { projectManagedOpaquePresetIntentResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_DELETE_ACTION_ID_V1, MANAGED_RETIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { PRIVATE_PROVISION_BROKER_FUNDED_PROVIDER_V1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { projectManagedOpaquePresetObservationV1, SharedSavedSecretRefV1Schema, type AcquireResultV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';

import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { settleErasedHostedSandboxLeasesInTx, settleLoadedHostedSandboxLeaseInTx } from '@/app/sandboxes/sandboxLedger';
import { openHostedProvider, openManagedMachineProviderEffectHost } from '@/app/workers/hostedMachineProviderEffectHost';
import { createHostedMachineMaterializer } from '@/app/workers/hostedMachineProvisionerTargets';
import { decryptBytes, encryptBytes } from '@/modules/encrypt';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { warn } from '@/utils/logging/log';

import { admitManagedControl, reportManagedIntent, submitManagedIntent } from './managedMutations';
import { cancelManagedCreation } from './managedRead';
import { submitPrivateProvisionLifecycle } from './readPrivateProvisionBrokerReceipt';
import { ManagedMachineError, projectManagedMachine, readManagedAdmissionState, readManagedCurrentRequestId, readStoredOpaquePresetLaunch,
    type StoredManagedMachine } from './managedRows';

export type HostedArchiveDeleter = (input: Readonly<{
    homeId: string;
    managedId: string;
    recoveryRef: string;
    signal: AbortSignal;
}>) => Promise<boolean>;

const HOSTED_TEARDOWN_COPY_DATA_KEY_BYTES = 32;

type CleanupIO = Readonly<{
    signal: AbortSignal;
    fetch: typeof fetch;
    deleteHostedArchive?: HostedArchiveDeleter;
    /** Optional delete-only per-copy DEK when not already held server-sealed on `admittedInput`. */
    copyDataKey?: Uint8Array;
    /** In-memory reconciled bound resource for an encrypted `may-exist` row (never persisted in plaintext). */
    reconciledNativeResult?: Extract<AcquireResultV1, { kind: 'bound' }>;
    now?: () => Date;
}>;

type HostedTeardownCopyKeyScope = Pick<StoredManagedMachine, 'homeId' | 'custodianAccountId' | 'id' | 'admittedActionRequestId'>;

function hostedTeardownCopyDataKeyStoragePath(row: HostedTeardownCopyKeyScope): string[] {
    return ['storage', 'managed_machine_hosted_teardown_copy_key',
        row.homeId, row.custodianAccountId, row.id, row.admittedActionRequestId];
}

/** Seals a delete-only per-copy DEK bound to one hosted ManagedMachine row for teardown ONLY. */
export function sealHostedTeardownCopyDataKey(row: HostedTeardownCopyKeyScope, copyDataKey: Uint8Array): string {
    if (!(copyDataKey instanceof Uint8Array) || copyDataKey.length !== HOSTED_TEARDOWN_COPY_DATA_KEY_BYTES) {
        throw new ManagedMachineError('invalid_request');
    }
    const copy = new Uint8Array(copyDataKey);
    try {
        return encodeBase64(encryptBytes(hostedTeardownCopyDataKeyStoragePath(row), copy));
    } finally {
        copy.fill(0);
    }
}

function openHostedTeardownCopyDataKey(row: HostedTeardownCopyKeyScope, sealed: string): Uint8Array | null {
    try {
        const encrypted = new Uint8Array(decodeBase64(sealed));
        const opened = decryptBytes(hostedTeardownCopyDataKeyStoragePath(row), encrypted);
        if (opened.length !== HOSTED_TEARDOWN_COPY_DATA_KEY_BYTES) {
            opened.fill(0);
            warn({ module: 'hosted-machine-cleanup', managedId: row.id }, 'Failed to decrypt hosted teardown copyDataKey');
            return null;
        }
        return opened;
    } catch {
        warn({ module: 'hosted-machine-cleanup', managedId: row.id }, 'Failed to decrypt hosted teardown copyDataKey');
        return null;
    }
}

export type OpenedHostedTeardownSnapshot = Readonly<{
    parsed: ManagedMachinePresetStoredContentV1;
    recipients: ReturnType<typeof readStoredOpaquePresetLaunch>['recipients'];
    opened: ManagedMachinePresetContentV1;
}>;

/**
 * Opens a Home-hosted opaque preset snapshot strictly read-only for teardown/orphan-reconciliation.
 * For encrypted snapshots, uses the delete-only per-copy `copyDataKey` strictly to decrypt and zeros
 * it before returning (never for launch, report rewriting, or retry).
 */
export async function openHostedPresetSnapshotForTeardown(
    row: StoredManagedMachine,
    copyDataKeyOverride?: Uint8Array,
): Promise<OpenedHostedTeardownSnapshot | null> {
    if (readManagedAdmissionState(row.admittedInput).privateProvisionBroker !== undefined) return null;
    const { content, recipients } = readStoredOpaquePresetLaunch(row.launch);
    const parsed = ManagedMachinePresetStoredContentV1Schema.safeParse(content);
    if (!parsed.success) return null;
    if (parsed.data.t === 'plain') {
        return { parsed: parsed.data, recipients, opened: parsed.data.v };
    }
    if (!row.presetId || recipients.length === 0) return null;
    const sealedKey = readManagedAdmissionState(row.admittedInput).hostedTeardownCopyDataKeySealed;
    const copyDataKey = sealedKey !== undefined
        ? openHostedTeardownCopyDataKey(row, sealedKey)
        : copyDataKeyOverride instanceof Uint8Array && copyDataKeyOverride.length === HOSTED_TEARDOWN_COPY_DATA_KEY_BYTES
            ? copyDataKeyOverride.slice()
            : null;
    if (!copyDataKey) return null;
    try {
        const opened = await openManagedMachinePresetRecipientProjectionWithDataKeyV1({
            presetId: row.presetId,
            projection: { content: parsed.data, recipientEnvelope: recipients[0]!.envelope },
            openDataKey: async () => copyDataKey.slice(),
        });
        if (!opened) return null;
        return { parsed: parsed.data, recipients, opened };
    } finally {
        copyDataKey.fill(0);
    }
}

/** Settles any active HostedSandboxLease for a hosted Machine at stop/delete/orphan-reap boundaries. */
export async function settleActiveHostedSandboxLeaseForMachineInTx(
    tx: Tx,
    input: Readonly<{
        managedMachineId: string;
        endedAt: Date;
        activeStatus: 'settled' | 'hibernated';
    }>,
): Promise<void> {
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: input.managedMachineId } });
    if (!lease || (lease.status !== 'reserved' && lease.status !== 'running')) return;
    await settleLoadedHostedSandboxLeaseInTx(tx, lease, {
        fenceToken: lease.fenceToken,
        endedAt: input.endedAt,
        status: lease.status === 'running' ? input.activeStatus : 'failed',
    }, { skipReadback: true });
}

async function destroyPrivateHostedPresetMachine(row: StoredManagedMachine, io: CleanupIO): Promise<boolean> {
    const snapshot = ManagedMachinePresetStoredContentV1Schema.safeParse(readStoredOpaquePresetLaunch(row.launch).content);
    if (!snapshot.success || snapshot.data.t !== 'encrypted') return false;
    const result = await submitPrivateProvisionLifecycle(row, 'cleanup', io.signal);
    if (result.state !== 'cleaned') return false;

    const target = { homeId: row.homeId, managedId: row.id };
    const alreadyDeleting = row.desired === 'delete' && row.desiredWhen === 'now';
    const requestId = alreadyDeleting ? readManagedCurrentRequestId(row) : 'hosted-account-erasure-' + row.id;
    const machine = alreadyDeleting ? projectManagedMachine(row) : (await admitManagedControl({
        actorAccountId: row.custodianAccountId, custodianAccountId: row.custodianAccountId, admittedCreationRecovery: true,
        input: { action: MANAGED_DELETE_ACTION_ID_V1, requestId,
            input: { ...target, intent: 'delete', when: 'now', expectedRevision: row.intentRevision, reviewedDependencies: true } },
    })).machine;
    const correlation = { ...target, requestId, expectedIntentRevision: machine.intentRevision };
    const submitted = await submitManagedIntent(correlation);
    if (submitted.machine.submittedNativeEffect?.intent !== 'delete') return false;
    const reported = await reportManagedIntent({
        ...correlation,
        presetContent: snapshot.data,
        result: { kind: 'confirmed' },
        observation: { availability: 'absent', storage: 'lost', observedAt: (io.now ?? (() => new Date()))().getTime() },
    });
    return reported.machine.allocation === 'confirmed-absent';
}

export async function destroyHostedPresetMachine(row: StoredManagedMachine, io: CleanupIO): Promise<boolean> {
    const target = { homeId: row.homeId, managedId: row.id };
    const endedAt = () => (io.now ?? (() => new Date()))();
    if (row.allocation === 'unsubmitted') {
        const { machine } = await cancelManagedCreation({ actorAccountId: row.custodianAccountId,
            input: { ...target, expectedIntentRevision: row.intentRevision } }, { admittedCreationRecovery: true, onlyIfUnsubmitted: true });
        if (machine.allocation === 'confirmed-absent') {
            await inTx(tx => settleActiveHostedSandboxLeaseForMachineInTx(tx, {
                managedMachineId: row.id, endedAt: endedAt(), activeStatus: 'settled',
            }));
            return true;
        }
        return false;
    }
    const admitted = readManagedAdmissionState(row.admittedInput);
    if (row.archivedAt !== null) return false;
    if (admitted.privateProvisionBroker) return await destroyPrivateHostedPresetMachine(row, io);
    const ref = SharedSavedSecretRefV1Schema.safeParse(row.bootstrapCredentialRef);
    if (!ref.data?.resourceRevision) return false;
    const hostedLifecycle = admitted.hostedLifecycle;
    const nowMs = endedAt().getTime();
    const deleteDeadlineMs = hostedLifecycle?.deleteAt
        ?? (row.desired === 'delete' ? row.createdAt.getTime() + HOSTED_SANDBOX_DELETE_AFTER_MS : null);
    const cleanupTerminalDue = deleteDeadlineMs !== null && nowMs >= deleteDeadlineMs;
    const retireUnreachableCleanup = async (expectedIntentRevision: number): Promise<boolean> => {
        await admitManagedControl({
            actorAccountId: row.custodianAccountId,
            custodianAccountId: row.custodianAccountId,
            admittedCreationRecovery: true,
            input: {
                action: MANAGED_RETIRE_ACTION_ID_V1,
                requestId: 'hosted-cleanup-terminal-' + row.id,
                input: { ...target, expectedIntentRevision, manualResponsibility: true },
            },
        });
        await inTx(tx => settleActiveHostedSandboxLeaseForMachineInTx(tx, {
            managedMachineId: row.id, endedAt: endedAt(), activeStatus: 'settled',
        }));
        return true;
    };

    const snapshot = await openHostedPresetSnapshotForTeardown(row, io.copyDataKey);
    if (!snapshot) {
        if (cleanupTerminalDue && admitted.hostedTeardownCopyDataKeySealed !== undefined) {
            return await retireUnreachableCleanup(row.intentRevision);
        }
        return false;
    }
    const { parsed, recipients } = snapshot;
    const opened = io.reconciledNativeResult && snapshot.opened.launch
        ? {
            ...snapshot.opened,
            launch: { ...snapshot.opened.launch, provider: io.reconciledNativeResult.resource.contributionRef },
            nativeResult: io.reconciledNativeResult,
        }
        : snapshot.opened;
    const launch = opened.launch;
    if (!launch || opened.nativeResult?.kind !== 'bound' || opened.nativeResult.resource.origin !== 'created') return false;

    if (hostedLifecycle?.recoveryRef) {
        if (io.deleteHostedArchive) {
            const snapshotDeleted = await io.deleteHostedArchive({
                homeId: row.homeId,
                managedId: row.id,
                recoveryRef: hostedLifecycle.recoveryRef,
                signal: io.signal,
            });
            if (!snapshotDeleted) return false;
        } else {
            // Never wedge +30d delete, explicit Delete, or Account erasure when no external snapshot deleter is wired.
            warn(
                { module: 'hosted-machine-cleanup', managedId: row.id, recoveryRef: hostedLifecycle.recoveryRef },
                'No archive snapshot deleter configured; proceeding to terminal hosted Machine deletion',
            );
        }
    }

    const alreadyDeleting = row.desired === 'delete' && row.desiredWhen === 'now';
    const cancel = !alreadyDeleting && row.enrolledMachineId === null;
    const requestId = alreadyDeleting || cancel ? readManagedCurrentRequestId(row) : 'hosted-account-erasure-' + row.id;
    const cleanup = alreadyDeleting ? projectManagedMachine(row)
        : cancel ? (await cancelManagedCreation({ actorAccountId: row.custodianAccountId,
            input: { ...target, expectedIntentRevision: row.intentRevision } }, { admittedCreationRecovery: true })).machine
            : (await admitManagedControl({
                actorAccountId: row.custodianAccountId, custodianAccountId: row.custodianAccountId, admittedCreationRecovery: true,
                input: { action: MANAGED_DELETE_ACTION_ID_V1, requestId,
                    input: { ...target, intent: 'delete', when: 'now', expectedRevision: row.intentRevision, reviewedDependencies: true } },
            })).machine;
    if (!isManagedOpaquePresetMachineV1(cleanup) || cleanup.desired !== 'delete') return false;
    const machine = hydrateManagedOpaquePresetMachineV1({
        machine: io.reconciledNativeResult && cleanup.allocation === 'may-exist'
            ? { ...cleanup, allocation: 'bound' }
            : cleanup,
        opened,
    });
    if (!machine || machine.resource?.origin !== 'created') throw new ManagedMachineError('resource_mismatch');
    const correlation = { ...target, requestId, expectedIntentRevision: machine.intentRevision };

    let reported: Awaited<ReturnType<typeof reportManagedIntent>>;
    try {
        const { provider, policy, target: providerTarget, credential, savedSecret } = await openHostedProvider({
            managedId: row.id, requesterAccountId: row.custodianAccountId, requestId: row.admittedActionRequestId,
            pluginId: launch.provider.pluginId, localId: launch.provider.localId, resourceId: ref.data.resourceId,
            resourceRevision: ref.data.resourceRevision, ...(cleanup.creationState === 'canceled' ? { orphanCleanup: true } : {}),
        });
        const native = openManagedMachineProviderEffectHost({ plugin: provider.PLUGIN, pluginId: provider.PLUGIN.manifest.id,
            localId: providerTarget.localId, ...policy, fetch: io.fetch, signal: io.signal,
            bindMaterializer: context => createHostedMachineMaterializer(providerTarget, provider, credential, context, savedSecret),
        });
        const submitted = await submitManagedIntent(correlation);
        if (submitted.machine.submittedNativeEffect?.intent !== 'delete') return false;
        const deletion = await executeManagedMachineDeleteIntent({ machine, io, async invoke(role, value) {
            const action = role === 'destroy' ? native.provisioner.actions?.destroy : native.provisioner.actions?.inspect;
            if (!action) throw new ManagedMachineError('provider_unavailable');
            return StrictJsonValueSchema.parse(await native.invoke(action, value));
        } });
        // For encrypted rows, preserve the existing stored ciphertext unchanged (copyDataKey is strictly read-only).
        const presetContent = parsed.t === 'encrypted'
            ? parsed
            : prepareManagedOpaquePresetReportV1({ machine: cleanup, content: parsed, recipients,
                opened: { ...opened, launch }, accountId: row.custodianAccountId, randomBytes,
                nativeControlResult: { kind: 'delete', result: deletion.result }, observation: deletion.observation })?.content;
        if (!presetContent) throw new ManagedMachineError('resource_mismatch');
        reported = await reportManagedIntent({ ...correlation, presetContent,
            result: projectManagedOpaquePresetIntentResultV1(deletion.result),
            ...(deletion.observation ? { observation: projectManagedOpaquePresetObservationV1(deletion.observation) } : {}),
        });
    } catch (error) {
        if (cleanupTerminalDue) return await retireUnreachableCleanup(cleanup.intentRevision);
        throw error;
    }
    if (reported.machine.allocation === 'confirmed-absent') {
        await inTx(tx => settleActiveHostedSandboxLeaseForMachineInTx(tx, {
            managedMachineId: row.id, endedAt: endedAt(), activeStatus: 'settled',
        }));
        return true;
    }
    if (cleanupTerminalDue) return await retireUnreachableCleanup(cleanup.intentRevision);
    return false;
}

function hostedManagedMachineWhere(accountId: string, homeId?: string) {
    return {
        ...(homeId ? { homeId } : {}),
        custodianAccountId: accountId,
        controllerMachineId: null,
        controllerInstallationId: null,
        presetId: { not: null },
        allocation: { not: 'confirmed-absent' },
        OR: [
            { bootstrapCredentialRef: jsonPathEquals(['kind'], 'shared_resource') },
            { admittedInput: jsonPathEquals(['privateProvisionBroker', 'arm', 'provider'], PRIVATE_PROVISION_BROKER_FUNDED_PROVIDER_V1) },
        ],
    };
}

/** Lists hosted Machines owned by this Home that automatic Account erasure will destroy. */
export async function listHostedManagedMachineIdsForAccountInTx(
    tx: Pick<Tx, 'managedMachine' | 'simpleCache'>,
    accountId: string,
    env: NodeJS.ProcessEnv = process.env,
): Promise<readonly string[]> {
    const homeId = await readCurrentServerIdentityId(env, tx);
    if (!homeId) return [];
    const rows = await tx.managedMachine.findMany({
        where: hostedManagedMachineWhere(accountId, homeId),
        select: { id: true },
    });
    return rows.map(row => row.id);
}

/** The Account erasure coordinator calls this after retiring the Account, while credential custody still exists. */
export async function eraseHostedMachinesForAccount(accountId: string, env: NodeJS.ProcessEnv): Promise<boolean> {
    const account = await db.account.findUnique({ where: { id: accountId }, select: { status: true } });
    if (!account) return true;
    if (account.status !== 'disabled') return false;
    const homeId = await readCurrentServerIdentityId(env);
    if (!homeId) {
        const hostedCount = await db.managedMachine.count({ where: hostedManagedMachineWhere(accountId) });
        if (hostedCount > 0) return false;
        return await inTx(tx => settleErasedHostedSandboxLeasesInTx(tx, accountId, new Date()));
    }
    const rows: StoredManagedMachine[] = await db.managedMachine.findMany({
        where: hostedManagedMachineWhere(accountId, homeId),
    });
    const io = { signal: new AbortController().signal, fetch: globalThis.fetch };
    const destroyOutcomes = await Promise.all(rows.map(async (row) => {
        try {
            return await destroyHostedPresetMachine(row, io);
        } catch {
            warn({ module: 'hosted-machine-cleanup', accountId, managedId: row.id }, 'Hosted Machine erasure is pending');
            return false;
        }
    }));
    const pending = destroyOutcomes.some(destroyed => !destroyed);
    const leasesSettled = await inTx(tx => settleErasedHostedSandboxLeasesInTx(tx, accountId, new Date()));
    return !pending && leasesSettled;
}
