import { randomBytes } from 'node:crypto';
import { executeManagedMachineDeleteIntent } from '@happier-dev/cli-common/machines/managed';
import { hydrateManagedOpaquePresetMachineV1, prepareManagedOpaquePresetReportV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { isManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { projectManagedOpaquePresetIntentResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { projectManagedOpaquePresetObservationV1, SharedSavedSecretRefV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';

import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { settleErasedHostedSandboxLeasesInTx, settleHostedSandboxLeaseInTx } from '@/app/sandboxes/sandboxLedger';
import { openHostedProvider, openManagedMachineProviderEffectHost } from '@/app/workers/hostedMachineProviderEffectHost';
import { createHostedMachineMaterializer } from '@/app/workers/hostedMachineProvisionerTargets';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { warn } from '@/utils/logging/log';

import { admitManagedControl, reportManagedIntent, submitManagedIntent } from './managedMutations';
import { cancelManagedCreation } from './managedRead';
import { ManagedMachineError, projectManagedMachine, readManagedAdmissionState, readManagedCurrentRequestId, readStoredOpaquePresetLaunch,
    type StoredManagedMachine } from './managedRows';

export type HostedArchiveDeleter = (input: Readonly<{
    homeId: string;
    managedId: string;
    recoveryRef: string;
    signal: AbortSignal;
}>) => Promise<boolean>;

type CleanupIO = Readonly<{
    signal: AbortSignal;
    fetch: typeof fetch;
    deleteHostedArchive?: HostedArchiveDeleter;
}>;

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
    await settleHostedSandboxLeaseInTx(tx, {
        leaseId: lease.id,
        fenceToken: lease.fenceToken,
        endedAt: input.endedAt,
        status: lease.status === 'running' ? input.activeStatus : 'failed',
    });
}

export async function destroyHostedPresetMachine(row: StoredManagedMachine, io: CleanupIO): Promise<boolean> {
    const target = { homeId: row.homeId, managedId: row.id };
    if (row.allocation === 'unsubmitted') {
        const { machine } = await cancelManagedCreation({ actorAccountId: row.custodianAccountId,
            input: { ...target, expectedIntentRevision: row.intentRevision } }, { admittedCreationRecovery: true, onlyIfUnsubmitted: true });
        if (machine.allocation === 'confirmed-absent') {
            await inTx(tx => settleActiveHostedSandboxLeaseForMachineInTx(tx, {
                managedMachineId: row.id, endedAt: new Date(), activeStatus: 'settled',
            }));
            return true;
        }
        return false;
    }
    const { content, recipients } = readStoredOpaquePresetLaunch(row.launch);
    const parsed = ManagedMachinePresetStoredContentV1Schema.parse(content);
    const ref = SharedSavedSecretRefV1Schema.safeParse(row.bootstrapCredentialRef);
    if (parsed.t !== 'plain' || !ref.data?.resourceRevision || row.archivedAt !== null) return false;
    const opened = parsed.v;
    const launch = opened.launch;
    if (!launch || opened.nativeResult?.kind !== 'bound' || opened.nativeResult.resource.origin !== 'created') return false;

    const hostedLifecycle = readManagedAdmissionState(row.admittedInput).hostedLifecycle;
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
    const machine = hydrateManagedOpaquePresetMachineV1({ machine: cleanup, opened });
    if (!machine || machine.resource?.origin !== 'created') throw new ManagedMachineError('resource_mismatch');
    const correlation = { ...target, requestId, expectedIntentRevision: machine.intentRevision };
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
    const sealed = prepareManagedOpaquePresetReportV1({ machine: cleanup, content: parsed, recipients,
        opened: { ...opened, launch }, accountId: row.custodianAccountId, randomBytes,
        nativeControlResult: { kind: 'delete', result: deletion.result }, observation: deletion.observation });
    if (!sealed) throw new ManagedMachineError('resource_mismatch');
    const reported = await reportManagedIntent({ ...correlation, presetContent: sealed.content,
        result: projectManagedOpaquePresetIntentResultV1(deletion.result),
        ...(deletion.observation ? { observation: projectManagedOpaquePresetObservationV1(deletion.observation) } : {}),
    });
    if (reported.machine.allocation === 'confirmed-absent') {
        await inTx(tx => settleActiveHostedSandboxLeaseForMachineInTx(tx, {
            managedMachineId: row.id, endedAt: new Date(), activeStatus: 'settled',
        }));
        return true;
    }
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
        bootstrapCredentialRef: jsonPathEquals(['kind'], 'shared_resource'),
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
    const ids = await listHostedManagedMachineIdsForAccountInTx(db, accountId, env);
    const rows = ids.length > 0 ? await db.managedMachine.findMany({ where: { id: { in: [...ids] } } }) : [];
    const io = { signal: new AbortController().signal, fetch: globalThis.fetch };
    let pending = false;
    for (const row of rows) {
        try {
            if (!await destroyHostedPresetMachine(row, io)) pending = true;
        } catch {
            warn({ module: 'hosted-machine-cleanup', accountId, managedId: row.id }, 'Hosted Machine erasure is pending');
            pending = true;
        }
    }
    const leasesSettled = await inTx(tx => settleErasedHostedSandboxLeasesInTx(tx, accountId, new Date()));
    return !pending && leasesSettled;
}
