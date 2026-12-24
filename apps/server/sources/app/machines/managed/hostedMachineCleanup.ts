import { randomBytes, randomUUID } from 'node:crypto';
import { executeManagedMachineDeleteIntent } from '@happier-dev/cli-common/machines/managed';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { hydrateManagedOpaquePresetMachineV1, prepareManagedOpaquePresetReportV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { HOSTED_SANDBOX_DELETE_AFTER_MS, isManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import {
    ManagedMachinePresetStoredContentV1Schema,
    openManagedMachinePresetRecipientProjectionWithDataKeyV1,
    type ManagedMachinePresetContentV1,
    type ManagedMachinePresetStoredContentV1,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { digestManagedControllerPresetContentV1, projectManagedOpaquePresetAcquireResultV1, projectManagedOpaquePresetIntentResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_DELETE_ACTION_ID_V1, MANAGED_RETIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { AccountErasureUnconfirmedMachineV1 } from '@happier-dev/protocol/home/governance';
import { PRIVATE_PROVISION_BROKER_FUNDED_PROVIDER_V1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { projectManagedOpaquePresetObservationV1, ProviderObservationV1Schema, SharedSavedSecretRefV1Schema, AcquireResultV1Schema, type AcquireResultV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { isJsonObject, StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';

import { isHostedWakeKeyUnchangedSinceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { extractHostedSandboxProviderResourceId, recordHostedSandboxResourceInTx, settleLoadedHostedSandboxLeaseInTx } from '@/app/sandboxes/sandboxLedger';
import { openHostedProvider, openManagedMachineProviderEffectHost } from '@/app/workers/hostedMachineProviderEffectHost';
import { createHostedMachineMaterializer, hostedMachineProvisionerTargets, readHostedMachineProvisionerTargetKey } from '@/app/workers/hostedMachineProvisionerTargets';
import { decryptBytes, encryptBytes } from '@/modules/encrypt';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { warn } from '@/utils/logging/log';

import { admitManagedControl, reportManagedAcquire, reportManagedIntent, submitManagedIntent } from './managedMutations';
import { cancelManagedCreation } from './managedRead';
import { readPrivateProvisionLifecycleRequest, submitPrivateProvisionLifecycle } from './readPrivateProvisionBrokerReceipt';
import { invalidateManagedMachineInTx, ManagedMachineError, projectManagedMachine, readManagedAdmissionState, readManagedCurrentRequestId, readStoredOpaquePresetLaunch,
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
    /** Erasure must distinguish native confirmation from ordinary manual retirement. */
    accountErasure?: true;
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
        confirmedProviderResource?: JsonValue;
    }>,
): Promise<void> {
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: input.managedMachineId } });
    if (!lease || (lease.status !== 'reserved' && lease.status !== 'running')) return;
    let providerResourceId = lease.providerResourceId;
    if (lease.status === 'reserved' && providerResourceId === null && isJsonObject(input.confirmedProviderResource)) {
        providerResourceId = extractHostedSandboxProviderResourceId(input.confirmedProviderResource, input.managedMachineId);
        await recordHostedSandboxResourceInTx(tx, {
            leaseId: lease.id, fenceToken: lease.fenceToken, providerResourceId, resource: input.confirmedProviderResource,
        });
    }
    await settleLoadedHostedSandboxLeaseInTx(tx, { ...lease, providerResourceId }, {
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

    const endedAt = (io.now ?? (() => new Date()))();
    await inTx(tx => settleActiveHostedSandboxLeaseForMachineInTx(tx, {
        managedMachineId: row.id, endedAt, activeStatus: 'settled', confirmedProviderResource: result.providerResource,
    }));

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
        observation: { availability: 'absent', storage: 'lost', observedAt: endedAt.getTime() },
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
    const cleanupTerminalDue = !io.accountErasure && deleteDeadlineMs !== null && nowMs >= deleteDeadlineMs;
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
        const { inspect } = native.provisioner.actions;
        // To another team's key every computer is absent, and Delete would say so of one that still runs.
        // After a Delete was sent, absent is its result.
        if (machine.submittedNativeEffect?.intent !== 'delete'
            && !await inReadSnapshot(tx => isHostedWakeKeyUnchangedSinceInTx(tx, { ...savedSecret, since: row.createdAt }))
            && ProviderObservationV1Schema.parse(await native.invoke(inspect, { resource: machine.resource.value })).availability === 'absent') {
            const reason = 'resource_absent_under_current_key';
            const said = row.cleanup as { reason?: unknown } | null;
            if (said?.reason !== reason) await inTx(async tx => {
                const { count } = await tx.managedMachine.updateMany({ where: { id: row.id, archivedAt: null, intentRevision: machine.intentRevision },
                    data: { cleanup: { disposition: 'unavailable', reason } } });
                if (count) await invalidateManagedMachineInTx(tx, row);
            });
            throw new ManagedMachineNativeRefusal(reason);
        }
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

/** The provider itself said that this computer no longer exists. No answer, a refused key or a provider error is never this. */
export class HostedMachineGoneError extends ManagedMachineNativeRefusal {
    constructor(readonly managedId: string, cause?: unknown) { super('resource_absent', undefined, undefined, undefined, cause); }
}

/**
 * Records a computer its provider no longer has the way a confirmed Delete does, so nothing asks for it again.
 * A Run that still waited for it is let go first, to get another computer.
 */
export async function settleGoneHostedMachine(managedId: string, io: CleanupIO & Readonly<{
    destroyHostedMachine?: (row: StoredManagedMachine, io: CleanupIO) => Promise<boolean>;
}>): Promise<Readonly<{ settled: boolean; waitingRunId?: string }>> {
    const released = await inTx(async tx => {
        const row = await tx.managedMachine.findUnique({ where: { id: managedId } });
        if (!row || row.archivedAt !== null) return null;
        const waiting = await tx.automationRun.count({ where: { id: row.admittedActionRequestId, state: 'queued',
            claimedByMachineId: null, assignments: { none: {} } } }) === 1;
        return waiting ? { waitingRunId: row.admittedActionRequestId, row: await tx.managedMachine.update({ where: { id: managedId }, data: {
            admittedActionRequestId: randomUUID(),
            ...(row.desired === 'delete' ? {} : { desired: 'stop', desiredWhen: 'now', intentRevision: { increment: 1 } }),
        } }) } : { row };
    });
    if (!released) return { settled: false };
    const { row, waitingRunId } = released;
    const run = waitingRunId === undefined ? {} : { waitingRunId };
    if (row.allocation === 'confirmed-absent') return { settled: true, ...run };
    try {
        return { settled: await (io.destroyHostedMachine ?? destroyHostedPresetMachine)(row, io), ...run };
    } catch (error) {
        // Another Run took it in between: that one finds it gone as well and settles it.
        const current = await db.managedMachine.findUnique({ where: { id: managedId }, select: { admittedActionRequestId: true } });
        if (current?.admittedActionRequestId !== row.admittedActionRequestId) return { settled: true, ...run };
        throw error;
    }
}

/** Reconcile an unresolved acquisition after its Run ends without acquiring again. */
export async function reconcileMayExistHostedPresetOrphan(
    row: StoredManagedMachine,
    io: CleanupIO,
): Promise<boolean> {
    const ref = SharedSavedSecretRefV1Schema.safeParse(row.bootstrapCredentialRef);
    const machine = projectManagedMachine(row);
    if (!ref.success || ref.data.resourceRevision === undefined || !isManagedOpaquePresetMachineV1(machine)) return false;
    const snapshot = await openHostedPresetSnapshotForTeardown(row);
    if (!snapshot) return false;
    const { parsed, recipients, opened } = snapshot;
    const launch = opened.launch;
    if (!launch || !isJsonObject(launch.choices)) return false;
    const openedProvider = await openHostedProvider({
        managedId: row.id, requesterAccountId: row.custodianAccountId, requestId: row.admittedActionRequestId,
        pluginId: launch.provider.pluginId, localId: launch.provider.localId,
        resourceId: ref.data.resourceId, resourceRevision: ref.data.resourceRevision,
        ...(row.creationState === 'canceled' ? { orphanCleanup: true } : {}),
        ifSupported: provisioner => provisioner.reconciliation?.action,
    });
    if (!openedProvider) return false;
    const { target, provider, policy, credential, savedSecret } = openedProvider;
    const { provisioner, invoke } = openManagedMachineProviderEffectHost({
        plugin: provider.PLUGIN, pluginId: provider.PLUGIN.manifest.id, localId: target.localId,
        signal: io.signal, fetch: io.fetch, ...policy,
        bindMaterializer: context => createHostedMachineMaterializer(target, provider, credential, context, savedSecret),
    });
    if (!provisioner.reconciliation?.action) return false;
    const lookup = opened.nativeResult?.kind === 'pending'
        ? { nativeOperation: opened.nativeResult.nativeOperationRef.value }
        : { correlation: { managedId: row.id, requestId: row.admittedActionRequestId, launch: launch.choices } };
    const result = AcquireResultV1Schema.parse(await invoke(provisioner.reconciliation.action, lookup));
    if (result.kind === 'unknown') return false;
    // Another team's key doesn't find what an unanswered creation left behind.
    if (result.kind === 'rejected' && !await inReadSnapshot(tx => isHostedWakeKeyUnchangedSinceInTx(tx, { ...savedSecret, since: row.createdAt }))) return false;
    // For encrypted `may-exist` orphans, keep `allocation: 'may-exist'` until destroy is terminal so
    // a transient destroy failure can re-reconcile from `launch.choices` without rewriting ciphertext.
    if (parsed.t === 'encrypted' && result.kind === 'bound') {
        return await destroyHostedPresetMachine(row, { ...io, reconciledNativeResult: result });
    }
    // For encrypted rows, preserve the existing stored ciphertext unchanged (copyDataKey is strictly read-only).
    const presetContent = parsed.t === 'encrypted'
        ? parsed
        : (() => {
            const normalizedOpened = { ...opened, launch: { ...launch, provider: {
                pluginId: provider.PLUGIN.manifest.id, localId: target.localId,
            } } };
            const reportContent = ManagedMachinePresetStoredContentV1Schema.parse({ t: 'plain', v: normalizedOpened });
            return prepareManagedOpaquePresetReportV1({
                machine, content: reportContent, recipients, opened: normalizedOpened,
                accountId: row.custodianAccountId, randomBytes, nativeResult: result,
            })?.content;
        })();
    if (!presetContent) throw new ManagedMachineError('invalid_request');
    const reported = await reportManagedAcquire({
        homeId: row.homeId, requestId: row.admittedActionRequestId, managedId: row.id,
        expectedIntentRevision: row.intentRevision, presetContent,
        result: projectManagedOpaquePresetAcquireResultV1(result),
    }, { expectedPresetContentDigest: digestManagedControllerPresetContentV1(parsed) });
    if (result.kind === 'pending') return false;
    if (result.kind === 'rejected') {
        await cancelManagedCreation({
            actorAccountId: row.custodianAccountId,
            input: { homeId: row.homeId, managedId: row.id, expectedIntentRevision: reported.machine.intentRevision },
        }, { admittedCreationRecovery: true });
        await inTx(tx => settleActiveHostedSandboxLeaseForMachineInTx(tx, {
            managedMachineId: row.id, endedAt: (io.now ?? (() => new Date()))(), activeStatus: 'settled',
        }));
        return true;
    }
    const bound = await db.managedMachine.findUnique({ where: { id: row.id } });
    if (!bound || bound.archivedAt !== null) return !io.accountErasure;
    if (bound.enrolledMachineId !== null && !io.accountErasure) return true;
    return await destroyHostedPresetMachine(bound, io);
}

function hostedManagedMachineWhere(accountId: string, homeId: string) {
    return {
        homeId,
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

/** Project the existing Broker cleanup request before the Account cascade removes its admitted occurrence. */
export async function readAccountErasureBrokerOperationsInTx(tx: Tx, accountId: string) {
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    if (!homeId) return [];
    const rows = await tx.managedMachine.findMany({
        where: {
            ...hostedManagedMachineWhere(accountId, homeId),
            allocation: { in: ['may-exist', 'bound'] },
            admittedInput: jsonPathEquals(['privateProvisionBroker', 'arm', 'provider'], PRIVATE_PROVISION_BROKER_FUNDED_PROVIDER_V1),
        },
        select: { id: true, homeId: true, custodianAccountId: true, admittedActionRequestId: true, admittedInput: true },
    });
    return rows.map(row => readPrivateProvisionLifecycleRequest(row, 'cleanup'));
}

/** Only the Account's own sign-in can be consumed before its final purge. */
export async function attemptOrdinaryHostedMachineErasure(accountId: string, attempt: boolean) {
    const homeId = await readCurrentServerIdentityId(process.env);
    if (!homeId) return [];
    const rows: StoredManagedMachine[] = await db.managedMachine.findMany({
        where: hostedManagedMachineWhere(accountId, homeId),
    });
    const ordinary = rows.filter(row => !readManagedAdmissionState(row.admittedInput).privateProvisionBroker).map(row => ({
        row, ref: SharedSavedSecretRefV1Schema.safeParse(row.bootstrapCredentialRef).data,
    }));
    const resourceIds = [...new Set(ordinary.flatMap(({ ref }) => ref ? [ref.resourceId] : []))];
    const owned = new Set<string>();
    for (const chunk of portableQueryChunks({ values: resourceIds, bindingsPerValue: 1 })) {
        const resources = await db.savedSecretResource.findMany({
            where: { id: { in: [...chunk] }, ownerAccountId: accountId },
            select: { id: true },
        });
        for (const { id } of resources) owned.add(id);
    }
    const io = { signal: new AbortController().signal, fetch: globalThis.fetch, accountErasure: true } as const;
    const unconfirmed = await Promise.all(ordinary.map(async ({ row, ref }) => {
        const ownSignIn = ref !== undefined && owned.has(ref.resourceId);
        if (attempt && (ownSignIn || row.allocation === 'unsubmitted')) {
            try {
                const cleaned = row.allocation === 'may-exist'
                    ? await reconcileMayExistHostedPresetOrphan(row, io)
                    : await destroyHostedPresetMachine(row, io);
                if (cleaned) return null;
            } catch {
                warn({ module: 'hosted-machine-cleanup', managedId: row.id }, 'Hosted Machine deletion is unconfirmed');
            }
        }
        const machine: AccountErasureUnconfirmedMachineV1 = { managedId: row.id };
        try {
            const launch = (await openHostedPresetSnapshotForTeardown(row))?.opened.launch;
            if (launch) {
                machine.name = launch.name;
                machine.provider = launch.provider;
                const targetKey = readHostedMachineProvisionerTargetKey(launch.provider.pluginId, launch.provider.localId);
                if (targetKey !== null) {
                    const { PLUGIN } = await hostedMachineProvisionerTargets[targetKey]!.load();
                    if ('displayName' in PLUGIN.manifest) {
                        const displayName = resolvePluginLocalizedStringV2Text(PLUGIN.manifest.displayName);
                        if (displayName) machine.providerName = displayName;
                    }
                }
            }
        } catch {
            // An unreadable launch or unavailable catalog leaves the facts already read usable.
        }
        return { machine, ownSignIn };
    }));
    return unconfirmed.flatMap(item => item ? [item] : []);
}
