import { randomBytes, randomUUID } from 'node:crypto';
import type { HostedSandboxLease } from '@prisma/client';
import { buildSubmittedManagedIntentCorrelation, executeManagedMachineDeleteIntent } from '@happier-dev/cli-common/machines/managed';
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
import { projectManagedOpaquePresetObservationV1, ProviderObservationV1Schema, AcquireResultV1Schema, type AcquireResultV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { isJsonObject, StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';

import { publishHomeGovernanceChangedInTx } from '@/app/home/governance/governanceChanges';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from '@/app/teams/memberships/effectiveMembership';
import { teamOwnsComputeProviderInTx } from '@/app/sandboxes/homeComputeProviderStorage';
import { extractHostedSandboxProviderResourceId, recordHostedSandboxResourceInTx, settleLoadedHostedSandboxLeaseInTx } from '@/app/sandboxes/sandboxLedger';
import { readHomeComputerLeaseLaunch, readHomeComputerLeaseTargetInTx } from '@/app/sandboxes/homeComputeProviders';
import { openHostedProvider, openManagedMachineProviderEffectHost } from '@/app/workers/hostedMachineProviderEffectHost';
import { createHostedMachineMaterializer, hostedMachineProvisionerTargets, readHostedMachineProvisionerTargetKey } from '@/app/workers/hostedMachineProvisionerTargets';
import { decryptBytes, encryptBytes } from '@/modules/encrypt';
import { db } from '@/storage/db';
import { TeamRole } from '@/storage/enums.generated';
import { afterTx, inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { resealMadeComputerCredential } from './madeComputerCredential';
import { isHomeProvidedMachine, isManagedMachineObservedAsleep, isNeverReportedMachine, readHostedCredentialRef } from './managedMachineProjection';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { warn } from '@/utils/logging/log';

import { admitManagedControl, reportManagedAcquire, reportManagedIntent, submitManagedIntent, updateManagedHostedLifecycleInTx } from './managedMutations';
import { cancelManagedCreation } from './managedRead';
import { readPrivateProvisionLifecycleRequest, submitPrivateProvisionLifecycle } from './readPrivateProvisionBrokerReceipt';
import { invalidateManagedMachineInTx, ManagedMachineError, projectManagedMachine, readManagedAdmissionState, readManagedCurrentRequestId, readStoredOpaquePresetLaunch,
    type StoredManagedMachine } from './managedRows';

const HOSTED_TEARDOWN_COPY_DATA_KEY_BYTES = 32;

type CleanupIO = Readonly<{
    signal: AbortSignal;
    fetch: typeof fetch;
    /** Optional per-copy DEK when not already held server-sealed on `admittedInput`. */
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

/**
 * Seals the per-copy DEK of one hosted ManagedMachine row. It lets the Home stop, start, keep running and delete that
 * computer, and nothing else: never make one, start a Run or rewrite the report. Its name is the stored one, from when it only deleted.
 */
export function sealHostedTeardownCopyDataKey(row: HostedTeardownCopyKeyScope, copyDataKey: Uint8Array): string {
    if (isHappierCloudCredentialDeployment()) throw new ManagedMachineError('broker_operation_unavailable');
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
    // Clean-up goes over many rows: one that can't be opened must not stop the others.
    if (isHappierCloudCredentialDeployment()) return null;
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

/** The same keys for the same computer under its new request, whose name the seals carry. Without it nobody could open the copy again. */
function resealHostedTeardownCopyDataKey(row: HostedTeardownCopyKeyScope & Pick<StoredManagedMachine, 'admittedInput'>, admittedActionRequestId: string) {
    const admitted = readManagedAdmissionState(row.admittedInput);
    const key = admitted.hostedTeardownCopyDataKeySealed === undefined ? null : openHostedTeardownCopyDataKey(row, admitted.hostedTeardownCopyDataKeySealed);
    if (!key) return {};
    try {
        const { hostedWakeCredentialSealed, ...retained } = admitted;
        const credential = hostedWakeCredentialSealed && resealMadeComputerCredential(row, hostedWakeCredentialSealed, admittedActionRequestId);
        return { admittedInput: { ...retained, hostedTeardownCopyDataKeySealed: sealHostedTeardownCopyDataKey({ ...row, admittedActionRequestId }, key),
            ...(credential ? { hostedWakeCredentialSealed: credential } : {}) } };
    } finally {
        key.fill(0);
    }
}

type OpenedHostedPresetSnapshot = Readonly<{
    parsed: ManagedMachinePresetStoredContentV1;
    recipients: ReturnType<typeof readStoredOpaquePresetLaunch>['recipients'];
    opened: ManagedMachinePresetContentV1;
}>;

type HostedPresetSnapshotRow = HostedTeardownCopyKeyScope & Pick<StoredManagedMachine, 'admittedInput' | 'launch' | 'presetId'>;

/**
 * The one place that opens a Home-hosted preset snapshot, strictly read-only: for teardown and orphan reconciliation here, and
 * for `readHostedNativeTarget`. For encrypted snapshots, uses the row's own per-copy `copyDataKey` strictly to decrypt and zeros
 * it before returning (never for making a computer, starting a Run, report rewriting, or retry).
 */
export async function openHostedPresetSnapshot(
    row: HostedPresetSnapshotRow,
    copyDataKeyOverride?: Uint8Array,
): Promise<OpenedHostedPresetSnapshot | null> {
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

/** The provider, and which of its computers this is once one was made: all that stopping, starting and keeping it takes, and all that leaves the snapshot for it. */
export async function readHostedNativeTarget(row: HostedPresetSnapshotRow, tx?: Tx) {
    if (isHomeProvidedMachine(row)) {
        const read = (scope: Tx) => readHomeComputerLeaseTargetInTx(scope, row.id);
        return tx ? await read(tx) : await inReadSnapshot(read);
    }
    const opened = (await openHostedPresetSnapshot(row))?.opened;
    return opened?.launch && { provider: opened.launch.provider,
        resource: opened.nativeResult?.kind === 'bound' ? opened.nativeResult.resource.value : undefined };
}

/** Wakes Home Compute after the Machine and its provider lease have committed their settlement. */
export async function scheduleHostedHomeComputeChangeInTx(tx: Tx, row: Pick<HostedPresetSnapshotRow, 'id' | 'custodianAccountId'>): Promise<void> {
    const lease = await tx.hostedSandboxLease.findUnique({
        where: { managedMachineId: row.id },
        select: { provider: true, teamId: true },
    });
    if (!lease || await teamOwnsComputeProviderInTx(tx, lease)) return;
    // The operator audience has its own Account writer locks. Begin this projection after the Machine commit.
    afterTx(tx, () => inTx(governanceTx => publishHomeGovernanceChangedInTx(governanceTx, {
        facet: 'compute', excludeAccountIds: [row.custodianAccountId],
    })));
}

/** Lifecycle effects use the Home's target. Keep the saved snapshot for the report. A provider the operator took away has no key to work with. */
async function readHomeLifecycleSnapshot(row: StoredManagedMachine): Promise<OpenedHostedPresetSnapshot> {
    const target = await inReadSnapshot(tx => readHomeComputerLeaseTargetInTx(tx, row.id));
    const launch = target && await readHomeComputerLeaseLaunch(target);
    if (!launch) throw new ManagedMachineNativeRefusal('credential_unavailable');
    const { content, recipients } = readStoredOpaquePresetLaunch(row.launch);
    const parsed = ManagedMachinePresetStoredContentV1Schema.parse(content);
    const fields = parsed.t === 'plain' ? parsed.v : { v: 1 as const, name: 'Cloud computer' };
    return { parsed, recipients, opened: { ...fields, launch: { ...launch, name: fields.name },
        nativeResult: target.resource === undefined ? undefined : AcquireResultV1Schema.parse({
            kind: 'bound', resource: { origin: 'created', contributionRef: launch.provider, schemaVersion: launch.schemaVersion, value: target.resource },
        }),
    } };
}

/** Settles any active HostedSandboxLease for a hosted Machine at stop/delete/orphan-reap boundaries. */
export async function settleActiveHostedSandboxLeaseForMachineInTx(
    tx: Tx,
    input: Readonly<{
        managedMachineId: string;
        endedAt: Date;
        activeStatus: 'settled' | 'hibernated';
        confirmedAbsent?: true;
        confirmedProviderResource?: JsonValue;
    }>,
    loadedLease?: HostedSandboxLease | null,
): Promise<void> {
    const lease = loadedLease === undefined
        ? await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: input.managedMachineId } })
        : loadedLease;
    if (!lease) return;
    if (lease.status === 'hibernated' && input.activeStatus === 'settled') {
        // A stopped computer that is deleted leaves its provider; its use was booked when it stopped.
        await tx.hostedSandboxLease.updateMany({ where: { id: lease.id, fenceToken: lease.fenceToken, status: 'hibernated' }, data: { status: 'settled' } });
        return;
    }
    if (lease.status !== 'reserved' && lease.status !== 'running') return;
    let providerResourceId = lease.providerResourceId;
    if (lease.status === 'reserved' && providerResourceId === null && isJsonObject(input.confirmedProviderResource)) {
        providerResourceId = extractHostedSandboxProviderResourceId(input.confirmedProviderResource, input.managedMachineId);
        await recordHostedSandboxResourceInTx(tx, {
            leaseId: lease.id, fenceToken: lease.fenceToken, providerResourceId, resource: input.confirmedProviderResource,
        });
    }
    const enrolled = lease.status === 'running' ? (await tx.managedMachine.findUnique({ where: { id: input.managedMachineId },
        select: { enrolledMachine: { select: { daemonStateVersion: true, active: true } } } }))?.enrolledMachine : undefined;
    await settleLoadedHostedSandboxLeaseInTx(tx, { ...lease, providerResourceId }, {
        unusable: enrolled ? isNeverReportedMachine(enrolled) : false,
        fenceToken: lease.fenceToken,
        endedAt: input.endedAt,
        status: lease.status === 'running' || (input.activeStatus === 'hibernated' && input.confirmedProviderResource !== undefined)
            ? input.activeStatus : 'failed',
        confirmedAbsent: input.confirmedAbsent,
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

    return await reportHostedPresetProviderAbsence(row, endedAt);
}

/** Apply a definitive absence through the managed deletion owner without issuing a second provider effect. */
export async function reportHostedPresetProviderAbsence(row: StoredManagedMachine, observedAt: Date, endedAt = observedAt,
    confirmedProviderResource?: JsonValue): Promise<boolean> {
    if (row.allocation === 'confirmed-absent') return true;
    if (row.allocation === 'unsubmitted') {
        const { machine } = await cancelManagedCreation({ actorAccountId: row.custodianAccountId,
            input: { homeId: row.homeId, managedId: row.id, expectedIntentRevision: row.intentRevision },
        }, { admittedCreationRecovery: true, onlyIfUnsubmitted: true });
        return machine.allocation === 'confirmed-absent';
    }
    const snapshot = ManagedMachinePresetStoredContentV1Schema.safeParse(readStoredOpaquePresetLaunch(row.launch).content);
    if (!snapshot.success) return false;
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
    const outstanding = submitted.machine.submittedNativeEffect;
    if (outstanding?.intent !== 'delete') return false;
    const reported = await reportManagedIntent({
        ...buildSubmittedManagedIntentCorrelation(machine, outstanding),
        presetContent: snapshot.data,
        result: { kind: 'confirmed' },
        observation: { availability: 'absent', storage: 'lost', observedAt: observedAt.getTime() },
    }, undefined, { endedAt, confirmedProviderResource });
    return reported.machine.allocation === 'confirmed-absent';
}

/** Refusals that stay until the person gives Happier a key again; any other may pass by itself. */
const KEY_REFUSALS = ['computer_key_unavailable', 'connected_service_credential_reconnect_required', 'credential_unavailable',
    'automation_resource_consent_required', 'automation_rearm_required'] as const;
type KeyRefusal = typeof KEY_REFUSALS[number];
const isKeyRefusal = (code: string): code is KeyRefusal => KEY_REFUSALS.some(refusal => refusal === code);

/** Says on the computer's page why the Home can't delete it. It stays there, with the Delete its owner asked for. The Home answers for one it provides. */
async function recordUndeletableHostedMachine(row: StoredManagedMachine, intentRevision: number, reason: 'resource_absent_under_current_key' | KeyRefusal,
    said: unknown = row.cleanup) {
    if (isHomeProvidedMachine(row) || (said as { reason?: unknown } | null)?.reason === reason) return;
    await inTx(async tx => {
        const { count } = await tx.managedMachine.updateMany({ where: { id: row.id, archivedAt: null, intentRevision },
            data: { cleanup: { disposition: 'unavailable', reason } } });
        if (count) await invalidateManagedMachineInTx(tx, row);
    });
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
    const credentialRef = readHostedCredentialRef(row);
    if (!credentialRef) return false;
    const nowMs = endedAt().getTime();
    // From here on the Home tries: the day it was planned for, or else the first try that failed.
    const plannedAt = admitted.hostedLifecycle?.deleteAt;
    const failingSince = typeof plannedAt === 'number' && plannedAt <= nowMs ? plannedAt : undefined;
    /**
     * After 30 days of trying the Home gives up and erases its key. The computer stays on the person's list, who removes it.
     * True when it gave up.
     */
    const endFailedTry = async (expectedIntentRevision: number): Promise<boolean> => {
        // The Home pays for the one it provides until it is gone, so nobody else takes that over.
        if (io.accountErasure || isHomeProvidedMachine(row)) return false;
        if (failingSince === undefined) {
            await inTx(async tx => {
                const current = await tx.managedMachine.findUnique({ where: { id: row.id } });
                // Its person may have taken the Delete back while it was being tried.
                if (!current || current.archivedAt !== null || current.allocation === 'confirmed-absent' || current.desired !== 'delete') return;
                await updateManagedHostedLifecycleInTx(tx, current, {
                    state: isManagedMachineObservedAsleep(current) ? 'stopped' : 'running',
                    ...readManagedAdmissionState(current.admittedInput).hostedLifecycle, deleteAt: nowMs,
                });
            });
            return false;
        }
        if (nowMs < failingSince + HOSTED_SANDBOX_DELETE_AFTER_MS) return false;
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

    const homeProvided = isHomeProvidedMachine(row);
    const snapshot = homeProvided ? await readHomeLifecycleSnapshot(row) : await openHostedPresetSnapshot(row, io.copyDataKey);
    if (!snapshot) {
        return (failingSince !== undefined || row.desired === 'delete' && admitted.hostedTeardownCopyDataKeySealed !== undefined)
            && await endFailedTry(row.intentRevision);
    }
    const { parsed, recipients } = snapshot;
    const opened = !homeProvided && io.reconciledNativeResult && snapshot.opened.launch
        ? {
            ...snapshot.opened,
            launch: { ...snapshot.opened.launch, provider: io.reconciledNativeResult.resource.contributionRef },
            nativeResult: io.reconciledNativeResult,
        }
        : snapshot.opened;
    const launch = opened.launch;
    if (!launch || opened.nativeResult?.kind !== 'bound' || opened.nativeResult.resource.origin !== 'created') return false;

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
        machine: (homeProvided || io.reconciledNativeResult) && cleanup.allocation === 'may-exist'
            ? { ...cleanup, allocation: 'bound' }
            : cleanup,
        opened,
    });
    if (!machine || machine.resource?.origin !== 'created') throw new ManagedMachineError('resource_mismatch');
    const correlation = { ...target, requestId, expectedIntentRevision: machine.intentRevision };

    let reported: Awaited<ReturnType<typeof reportManagedIntent>> | undefined;
    try {
        const { provider, policy, target: providerTarget, credential, account, isKeyUnchangedSince } = await openHostedProvider({
            managedId: row.id, requesterAccountId: row.custodianAccountId, requestId: row.admittedActionRequestId,
            pluginId: launch.provider.pluginId, localId: launch.provider.localId, credentialRef, made: true, ...(cleanup.creationState === 'canceled' ? { orphanCleanup: true } : {}),
        });
        const native = openManagedMachineProviderEffectHost({ plugin: provider.PLUGIN, pluginId: provider.PLUGIN.manifest.id,
            localId: providerTarget.localId, ...policy, fetch: io.fetch, signal: io.signal,
            bindMaterializer: context => createHostedMachineMaterializer(providerTarget, provider, credential, context, account),
        });
        const { inspect } = native.provisioner.actions;
        // To another team's key every computer is absent, and Delete would say so of one that still runs.
        // Since the first failed try only the provider's answers are recorded: the key that saw the computer then may say that it is gone.
        // What was recorded before may only say that its daemon was heard.
        const seenAt = cleanup.submittedNativeEffect?.intent === 'delete' && cleanup.observation?.availability === 'present'
            && failingSince !== undefined && cleanup.observation.observedAt >= failingSince
            ? cleanup.observation.observedAt : row.createdAt.getTime();
        if (!await isKeyUnchangedSince(new Date(seenAt))) {
            const seen = ProviderObservationV1Schema.parse(await native.invoke(inspect, { resource: machine.resource.value }));
            if (seen.availability === 'absent') {
                const reason = 'resource_absent_under_current_key';
                await recordUndeletableHostedMachine(row, machine.intentRevision, reason);
                throw new ManagedMachineNativeRefusal(reason);
            }
            // No answer doesn't show that this key knows the computer, and its Delete would take "not found" for done. The next try looks again.
            // A refused key ends this Delete below.
            if (seen.availability !== 'present' && seen.reason !== 'credential_unavailable') return await endFailedTry(cleanup.intentRevision);
        }
        const submitted = await submitManagedIntent(correlation);
        const outstanding = submitted.machine.submittedNativeEffect;
        if (outstanding?.intent !== 'delete') return false;
        const deletion = await executeManagedMachineDeleteIntent({ machine, io, async invoke(role, value) {
            return StrictJsonValueSchema.parse(await native.invoke(role === 'destroy' ? native.provisioner.actions.destroy : inspect, value));
        } });
        // The provider doesn't take the key, so nothing changed there: this Delete is over, and the next one first looks which key it has.
        const refusedKey = 'code' in deletion.result && deletion.result.code === 'credential_unavailable' ? deletion.result.code : undefined;
        const result = refusedKey ? { kind: 'refused' as const, code: refusedKey } : deletion.result;
        // For encrypted rows, preserve the existing stored ciphertext unchanged (copyDataKey is strictly read-only).
        const presetContent = parsed.t === 'encrypted'
            ? parsed
            : prepareManagedOpaquePresetReportV1({ machine: cleanup, content: parsed, recipients,
                opened: { ...opened, launch }, accountId: row.custodianAccountId, randomBytes,
                nativeControlResult: { kind: 'delete', result }, observation: deletion.observation })?.content;
        if (!presetContent) throw new ManagedMachineError('resource_mismatch');
        reported = await reportManagedIntent({
            // An earlier Delete may still be open there, when its owner pressed again after an outage: it ends under its own request.
            ...buildSubmittedManagedIntentCorrelation(machine, outstanding), presetContent,
            result: projectManagedOpaquePresetIntentResultV1(result),
            // An outage says nothing about the computer, so what was last seen of it stays.
            ...(deletion.observation && deletion.observation.availability !== 'unavailable'
                ? { observation: projectManagedOpaquePresetObservationV1(deletion.observation) } : {}),
        }, undefined, { endedAt: endedAt() });
        if (refusedKey) throw new ManagedMachineNativeRefusal(refusedKey);
    } catch (error) {
        if (await endFailedTry(cleanup.intentRevision)) return true;
        if (error instanceof ManagedMachineNativeRefusal && isKeyRefusal(error.code))
            await recordUndeletableHostedMachine(row, machine.intentRevision, error.code, reported ? reported.machine.cleanup : row.cleanup);
        throw error;
    }
    if (reported.machine.allocation === 'confirmed-absent') return true;
    return await endFailedTry(cleanup.intentRevision);
}

/** The provider itself said that this computer no longer exists. No answer, a refused key or a provider error is never this. */
export class HostedMachineGoneError extends ManagedMachineNativeRefusal {
    constructor(readonly managedId: string, cause?: unknown) { super('resource_absent', undefined, undefined, undefined, cause); }
}

/**
 * Records a computer its provider no longer has the way a confirmed Delete does, so nothing asks for it again.
 * An ordinary Run that still waited for it is let go first, to get another computer.
 */
export async function settleGoneHostedMachine(managedId: string, io: CleanupIO & Readonly<{
    destroyHostedMachine?: (row: StoredManagedMachine, io: CleanupIO) => Promise<boolean>;
}>): Promise<Readonly<{ settled: boolean; waitingRunId?: string; releasedPoolMachine?: StoredManagedMachine }>> {
    const released = await inTx(async tx => {
        const row = await tx.managedMachine.findUnique({ where: { id: managedId } });
        if (!row || row.archivedAt !== null) return null;
        if (readManagedAdmissionState(row.admittedInput).workflowRunId) return { row, waitingRunId: row.admittedActionRequestId };
        const waiting = await tx.automationRun.count({ where: { id: row.admittedActionRequestId, state: 'queued',
            claimedByMachineId: null, assignments: { none: {} } } }) === 1;
        const nextRequestId = randomUUID();
        return waiting ? { waitingRunId: row.admittedActionRequestId, row: await tx.managedMachine.update({ where: { id: managedId }, data: {
            admittedActionRequestId: nextRequestId, ...resealHostedTeardownCopyDataKey(row, nextRequestId),
            ...(row.desired === 'delete' ? {} : { desired: 'stop', desiredWhen: 'now', intentRevision: { increment: 1 } }),
        } }) } : { row };
    });
    if (!released) return { settled: false };
    const { row, waitingRunId } = released;
    const run = waitingRunId === undefined ? {} : { waitingRunId };
    if (row.allocation === 'confirmed-absent') return { settled: true, ...run };
    try {
        const settled = await (io.destroyHostedMachine ?? destroyHostedPresetMachine)(row, io);
        return { settled, ...run, ...(settled && row.machinePoolId ? { releasedPoolMachine: row } : {}) };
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
    const credentialRef = readHostedCredentialRef(row);
    const machine = projectManagedMachine(row);
    if (!credentialRef || !isManagedOpaquePresetMachineV1(machine)) return false;
    const homeProvided = isHomeProvidedMachine(row);
    const snapshot = homeProvided ? await readHomeLifecycleSnapshot(row) : await openHostedPresetSnapshot(row);
    if (!snapshot) return false;
    const { parsed, recipients, opened } = snapshot;
    const launch = opened.launch;
    if (!launch || !isJsonObject(launch.choices)) return false;
    if (homeProvided && opened.nativeResult?.kind === 'bound') return await destroyHostedPresetMachine(row, io);
    const openedProvider = await openHostedProvider({
        managedId: row.id, requesterAccountId: row.custodianAccountId, requestId: row.admittedActionRequestId,
        pluginId: launch.provider.pluginId, localId: launch.provider.localId,
        credentialRef, made: true,
        ...(row.creationState === 'canceled' ? { orphanCleanup: true } : {}),
        ifSupported: provisioner => provisioner.reconciliation?.action,
    }).catch(async (error: unknown) => {
        if (error instanceof ManagedMachineNativeRefusal && isKeyRefusal(error.code))
            await recordUndeletableHostedMachine(row, row.intentRevision, error.code);
        throw error;
    });
    if (!openedProvider) return false;
    const { target, provider, policy, credential, account, isKeyUnchangedSince } = openedProvider;
    const { provisioner, invoke } = openManagedMachineProviderEffectHost({
        plugin: provider.PLUGIN, pluginId: provider.PLUGIN.manifest.id, localId: target.localId,
        signal: io.signal, fetch: io.fetch, ...policy,
        bindMaterializer: context => createHostedMachineMaterializer(target, provider, credential, context, account),
    });
    if (!provisioner.reconciliation?.action) return false;
    const lookup = opened.nativeResult?.kind === 'pending'
        ? { nativeOperation: opened.nativeResult.nativeOperationRef.value }
        : { correlation: { managedId: row.id, requestId: row.admittedActionRequestId, launch: launch.choices } };
    const result = AcquireResultV1Schema.parse(await invoke(provisioner.reconciliation.action, lookup));
    if (result.kind === 'unknown') return false;
    // Another team's key doesn't find what an unanswered creation left behind.
    if (result.kind === 'rejected' && !await isKeyUnchangedSince(row.createdAt)) return false;
    // For encrypted `may-exist` orphans, keep `allocation: 'may-exist'` until destroy is terminal so
    // a transient destroy failure can re-reconcile from `launch.choices` without rewriting ciphertext.
    if (parsed.t === 'encrypted' && result.kind === 'bound' && !homeProvided) {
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
    const canceledAbsence = row.creationState === 'canceled' && result.kind === 'rejected';
    const reported = await reportManagedAcquire({
        homeId: row.homeId, requestId: canceledAbsence ? readManagedCurrentRequestId(row) : row.admittedActionRequestId,
        managedId: row.id, expectedIntentRevision: row.intentRevision, presetContent,
        result: projectManagedOpaquePresetAcquireResultV1(result),
    }, {
        expectedPresetContentDigest: digestManagedControllerPresetContentV1(parsed),
        ...(homeProvided && result.kind === 'bound' ? { homeProviderResource: result.resource } : {}),
        ...(canceledAbsence ? { requestAuthority: 'intent', cleanupReconciliation: true } : {}),
    });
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
            { launch: jsonPathEquals(['content', 'v', 'funding', 'kind'], 'home') },
            { admittedInput: jsonPathEquals(['homeFunding', 'kind'], 'home') },
            { admittedInput: jsonPathEquals(['privateProvisionBroker', 'arm', 'funding', 'kind'], 'home') },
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
            admittedInput: jsonPathEquals(['privateProvisionBroker', 'arm', 'funding', 'kind'], 'home'),
        },
        select: { id: true, homeId: true, custodianAccountId: true, admittedActionRequestId: true, admittedInput: true },
    });
    return rows.map(row => ({ managedId: row.id, request: readPrivateProvisionLifecycleRequest(row, 'cleanup') }));
}

async function providerErasureBlocksResume(managedMachineId: string, erasingAccountId: string): Promise<boolean> {
    return await inReadSnapshot(async tx => {
        const lease = await tx.hostedSandboxLease.findUnique({
            where: { managedMachineId },
            select: { teamId: true, provider: true },
        });
        if (!lease?.teamId || !await teamOwnsComputeProviderInTx(tx, lease)) return true;

        // A Team-funded computer can hold erasure only while someone else can replace its key.
        const administrator = await tx.teamMembership.findFirst({
            where: {
                ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE,
                teamId: lease.teamId,
                accountId: { not: erasingAccountId },
                role: { in: [TeamRole.owner, TeamRole.admin] },
            },
            select: { id: true },
        });
        return administrator !== null;
    });
}

/** Attempts hosted cleanup and returns the unconfirmed computers and their purge holds. */
export async function attemptOrdinaryHostedMachineErasure(
    accountId: string,
    options: Readonly<{ attempt: boolean; invocation: 'request' | 'resume' }>,
) {
    const homeId = await readCurrentServerIdentityId(process.env);
    if (!homeId) return [];
    const rows: StoredManagedMachine[] = await db.managedMachine.findMany({
        where: hostedManagedMachineWhere(accountId, homeId),
    });
    const ordinary = rows.filter(row => !readManagedAdmissionState(row.admittedInput).privateProvisionBroker).map(row => ({
        row, ref: readHostedCredentialRef(row),
    }));
    const resourceIds = [...new Set(ordinary.flatMap(({ ref }) => ref?.kind === 'saved_secret' ? [ref.resourceId] : []))];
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
        const providerFunded = ref?.kind === 'home';
        const ownSignIn = ref?.kind === 'saved_secret' && (owned.has(ref.resourceId)
            || readManagedAdmissionState(row.admittedInput).hostedWakeCredentialSealed !== undefined);
        if (options.attempt && (providerFunded || ownSignIn || row.allocation === 'unsubmitted')) {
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
            const launch = (await openHostedPresetSnapshot(row))?.opened.launch;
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
        const blocksPurge = options.invocation === 'request'
            ? providerFunded || ownSignIn
            : providerFunded && await providerErasureBlocksResume(row.id, accountId);
        return { machine, blocksPurge };
    }));
    return unconfirmed.flatMap(item => item ? [item] : []);
}
