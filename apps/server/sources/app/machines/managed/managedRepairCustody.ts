import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomBytes, randomUUID } from 'node:crypto';

import { BrokerMachineRepairRestartSuccessV1Schema, type BrokerMachineRepairScopeV1, type BrokerMachineRepairRestartV1 } from '@happier-dev/protocol/broker/brokerMachineRepairV1';

import { createManagedBootstrapSshKeyPair } from '@happier-dev/cli-common/machines/managed';
import {
    computeMachineRepairSetupReceiptDigestV1,
    MachineRepairSetupReceiptV1Schema,
    type MachineRepairSetupBodyV1,
} from '@happier-dev/protocol/machines/managed/repairCredentialV1';

import { settleMachineRepairTrustEpisodeInTx } from '@/app/activity/managedComputerNoticeEpisodes';
import { acquireAccountChangePublicationLocksInTx, markAccountChanged } from '@/app/changes/markAccountChanged';
import { isMonitorHostRefused } from '@/app/net/outboundIdentityFetch';
import { refreshManagedRepairHomeMonitorInTx, retireManagedRepairHomeMonitorsInTx } from '@/app/workers/homeMonitorPlacement';
import { db } from '@/storage/db';
import { isPrivateDeploymentBrokerConfigured } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { lockMachinePublicationInTx, resolveEffectiveMachineRoleInTx } from '@/app/machines/machineAccess';
import { clearBrokerRepairPermissionInTx } from '@/app/machines/machineMaintenancePolicy';
import { eraseManagedRepairReturnInTx } from '@/app/machines/machineAutomaticRestart';
import { lockAlwaysOnCapacityInTx } from '@/app/plans/accountPlanAddOns';
import { managedServerEnrollmentKey, readManagedRepairCapacityFailureInTx } from '@/app/plans/accountPlanEntitlement';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { decryptString, encryptString } from '@/modules/encrypt';
import { inTx, type Tx } from '@/storage/inTx';

import { managedRepairRequiresPublicAddress, managedRepairSshAvailable, normalizeManagedRepairAddress, runManagedRepairSsh, type ManagedRepairCommand, type ManagedRepairSshResult } from './runManagedRepairSsh';

export const BROKER_REPAIR_CUSTODY = 'broker:v1';

export type SetupBinding = Omit<MachineRepairSetupBodyV1, 'hostKey'>;
export type RepairOwner = Readonly<{ machineId: string; actorAccountId: string }>;
export type RepairFailure = Readonly<{ ok: false; error:
    | 'broker_unavailable' | 'ssh_unavailable' | 'target_invalid' | 'machine_unavailable' | 'machine_access_denied'
    | 'repair_off' | 'repair_unavailable' | 'host_key_changed' | 'management_off' | 'foreign_home' | 'setup_stale' | 'setup_proof_invalid' | 'custody_unavailable' }>;

const refusal = (error: RepairFailure['error']): RepairFailure => ({ ok: false, error });

function sealPath(binding: SetupBinding, hostKey?: string): string[] {
    return ['managed-machine-repair', binding.homeId, binding.accountId, binding.machineId,
        binding.installationId, binding.setupId, binding.address, String(binding.port), binding.publicKey,
        ...(hostKey ? [hostKey] : [])];
}

export function managedRepairHasPrivateBroker(repair?: { sealedKey: string } | null): boolean {
    if (repair?.sealedKey === BROKER_REPAIR_CUSTODY || isHappierCloudCredentialDeployment()) return true;
    return !repair && isPrivateDeploymentBrokerConfigured();
}

async function readManagedRepairMachineInTx(tx: Tx, machineId: string) {
    return tx.machine.findFirst({
        where: { id: machineId, kind: 'persistent', revokedAt: null, replacedByMachineId: null },
        select: { accountId: true, installationId: true, installationMlDsa65PublicKey: true },
    });
}

export async function beginManagedRepairSetup(input: RepairOwner & Readonly<{
    address: string; port: number; signal: AbortSignal;
}>): Promise<RepairFailure | Readonly<{ ok: true; setup: SetupBinding }>> {
    if (managedRepairHasPrivateBroker()) return refusal('broker_unavailable');
    const address = normalizeManagedRepairAddress(input.address);
    if (!address || !Number.isInteger(input.port) || input.port < 1 || input.port > 65535) return refusal('target_invalid');
    if (await managedRepairRequiresPublicAddress() && await isMonitorHostRefused(address, input.signal)) return refusal('target_invalid');
    const homeId = await getOrCreateServerIdentityId();
    if (!await managedRepairSshAvailable(input.signal)) return refusal('ssh_unavailable');

    const owner = await db.machine.findUnique({ where: { id: input.machineId }, select: { accountId: true } });
    if (!owner) return refusal('machine_unavailable');
    return inTx(async tx => {
        // Account retirement clears enrollment and repair custody under this same lock.
        await acquireAccountChangePublicationLocksInTx(tx, [owner.accountId], { intent: 'exclusive' });
        await lockMachinePublicationInTx(tx, input.machineId);
        const machine = await readManagedRepairMachineInTx(tx, input.machineId);
        if (machine?.accountId !== owner.accountId || !machine.installationId || !machine.installationMlDsa65PublicKey) {
            return refusal('machine_unavailable');
        }
        if (await resolveEffectiveMachineRoleInTx(tx, input) !== 'manage') return refusal('machine_access_denied');
        await lockAlwaysOnCapacityInTx(tx, [machine.accountId]);
        const enrollment = await tx.simpleCache.findUnique({
            where: { key: managedServerEnrollmentKey(machine.accountId, input.machineId) },
            select: { key: true },
        });
        if (!enrollment) return refusal('management_off');

        const prior = await tx.machineRepairCredential.findUnique({
            where: { machineId: input.machineId },
            select: { homeId: true, installationId: true },
        });
        if (prior && prior.homeId !== homeId) return refusal('foreign_home');
        if (prior) await eraseManagedRepairReturnInTx(tx, {
            accountId: machine.accountId, machineId: input.machineId, installationId: prior.installationId,
        });

        const keys = createManagedBootstrapSshKeyPair({ randomBytes });
        const setup = { homeId, accountId: machine.accountId, machineId: input.machineId,
            installationId: machine.installationId, setupId: randomUUID(), address, port: input.port, publicKey: keys.publicKey };
        const material = { homeId, installationId: setup.installationId, setupId: setup.setupId,
            address, port: input.port, repairPublicKey: keys.publicKey, sealedKey: sealKey(setup, keys.privateKey) };
        await tx.machineRepairCredential.upsert({
            where: { machineId: input.machineId },
            create: { machineId: input.machineId, ...material },
            update: { ...material, hostKey: null, trustFailure: null },
        });
        return { ok: true as const, setup };
    }, { signal: input.signal });
}

/** The signed-in Machine proves the settled native setup. Readiness follows a pinned status command. */
export async function finishManagedRepairSetup(input: RepairOwner & Readonly<{ receipt: unknown; signal: AbortSignal }>) {
    if (managedRepairHasPrivateBroker()) return refusal('broker_unavailable');
    const parsed = MachineRepairSetupReceiptV1Schema.safeParse(input.receipt);
    if (!parsed.success) return refusal('setup_proof_invalid');
    const { body, proof } = parsed.data;
    const homeId = await getOrCreateServerIdentityId();
    if (body.homeId !== homeId || body.machineId !== input.machineId) return refusal('setup_stale');

    const identity = {
        homeId, machineId: body.machineId, installationId: body.installationId, setupId: body.setupId,
        address: body.address, port: body.port, repairPublicKey: body.publicKey,
    };
    const admitted = await inTx(async tx => {
        const machine = await readManagedRepairMachineInTx(tx, input.machineId);
        if (machine?.installationId !== body.installationId || machine.accountId !== body.accountId
            || !machine.installationMlDsa65PublicKey) return refusal('setup_stale');

        if (await resolveEffectiveMachineRoleInTx(tx, input) !== 'manage') return refusal('machine_access_denied');
        if (!verifyMachineInstallationProof({
            proof, publicKey: machine.installationMlDsa65PublicKey,
            payload: {
                version: 1, installationId: body.installationId, machineId: body.machineId, accountId: body.accountId,
                machineRepairSetup: { requestBodyDigest: computeMachineRepairSetupReceiptDigestV1(body) },
            },
        })) return refusal('setup_proof_invalid');

        const record = await tx.machineRepairCredential.findFirst({
            where: { ...identity, hostKey: null }, select: { sealedKey: true },
        });
        return record ? { ok: true as const, record } : refusal('setup_stale');
    }, { isolationLevel: 'Serializable', signal: input.signal });
    if (!admitted.ok) return admitted;

    const privateKey = openKey(body, admitted.record.sealedKey);
    if (!privateKey) return refusal('custody_unavailable');
    const result = await runManagedRepairSsh({
        address: body.address, port: body.port, hostKey: body.hostKey, privateKey, command: 'status', signal: input.signal,
    });
    if (result.outcome !== 'service_active' && result.outcome !== 'service_failed' && result.outcome !== 'service_inactive') return { ok: false as const, result };

    const sealedKey = sealKey(body, privateKey, body.hostKey);
    const activated = await inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [body.accountId], { intent: 'exclusive' });
        await lockMachinePublicationInTx(tx, body.machineId);
        const failure = await readManagedRepairCapacityFailureInTx(tx, body.accountId, new Date());
        if (failure) return refusal(failure);
        const result = await tx.machineRepairCredential.updateMany({
            where: { ...identity, hostKey: null }, data: { hostKey: body.hostKey, trustFailure: null, sealedKey },
        });
        if (result.count === 1) {
            await settleMachineRepairTrustEpisodeInTx(tx, body.accountId, body.machineId, 'recovered');
            await refreshManagedRepairHomeMonitorInTx(tx, {
                enabled: true, machineId: body.machineId, accountId: body.accountId, now: new Date(),
            });
        }
        return result.count === 1 ? { ok: true as const } : refusal('setup_stale');
    }, { signal: input.signal });
    return activated.ok ? { ok: true as const, result }
        : { ...activated, ...(result.cleanupWarning ? { cleanupWarning: true as const } : {}) };
}

function sealKey(binding: SetupBinding, privateKey: string, hostKey?: string) {
    return Buffer.from(encryptString(sealPath(binding, hostKey), privateKey)).toString('base64');
}

function openKey(binding: SetupBinding, sealedKey: string, hostKey?: string) {
    if (sealedKey === BROKER_REPAIR_CUSTODY) return null;
    try {
        return decryptString(sealPath(binding, hostKey), Uint8Array.from(Buffer.from(sealedKey, 'base64')));
    } catch {
        return null;
    }
}

const repairSelection = {
    homeId: true, machineId: true, installationId: true, setupId: true, address: true, port: true,
    repairPublicKey: true, hostKey: true, sealedKey: true,
    machine: { select: { accountId: true, installationId: true } },
} as const;

export async function readManagedRepairCredentialsForMachines(machineIds: readonly string[], includeBroker = false) {
    const exclusiveBroker = isHappierCloudCredentialDeployment();
    if (machineIds.length === 0 || (!includeBroker && exclusiveBroker)) return [];
    const homeId = await getOrCreateServerIdentityId();
    const rows = await db.machineRepairCredential.findMany({
        where: {
            machineId: { in: [...machineIds] }, homeId, hostKey: { not: null }, trustFailure: null,
            ...(!includeBroker ? { sealedKey: { not: BROKER_REPAIR_CUSTODY } } : exclusiveBroker ? { sealedKey: BROKER_REPAIR_CUSTODY } : {}),
            machine: { kind: 'persistent', revokedAt: null, replacedByMachineId: null },
        },
        select: repairSelection,
    });
    return rows.flatMap(({ repairPublicKey, machine, hostKey, ...row }) =>
        hostKey && machine.installationId === row.installationId
            ? [{ ...row, accountId: machine.accountId, publicKey: repairPublicKey, hostKey }] : [],
    );
}

export type AdmittedManagedRepairCredential =
    Awaited<ReturnType<typeof readManagedRepairCredentialsForMachines>>[number];

export function isManagedRepairTrustFailure(outcome: string | null | undefined): outcome is 'host_key_changed' | 'authentication_failed' {
    return outcome === 'host_key_changed' || outcome === 'authentication_failed';
}

async function recordManagedRepairTrustFailureInTx(
    tx: Tx,
    credential: Pick<SetupBinding, 'accountId' | 'machineId' | 'installationId' | 'setupId'> & { hostKey: string },
    trustFailure: 'host_key_changed' | 'authentication_failed',
): Promise<void> {
    const { accountId, machineId, setupId, installationId, hostKey } = credential;
    const changed = await tx.machineRepairCredential.updateMany({
        where: { machineId, setupId, installationId, hostKey, trustFailure: null },
        data: { trustFailure },
    });
    if (changed.count === 0) return;
    if (trustFailure === 'host_key_changed') await settleMachineRepairTrustEpisodeInTx(tx, accountId, machineId, 'open');
    await markAccountChanged(tx, { accountId, kind: 'machine', entityId: machineId });
}

export async function runAdmittedManagedRepairSsh(input: Readonly<{
    credential: AdmittedManagedRepairCredential; command: ManagedRepairCommand; signal: AbortSignal;
}>): Promise<ManagedRepairSshResult> {
    const { credential, command, signal } = input;
    const privateKey = openKey(credential, credential.sealedKey, credential.hostKey);
    if (!privateKey) return { outcome: 'custody_unavailable' };
    const result = await runManagedRepairSsh({ ...credential, privateKey, command, signal });
    return projectManagedRepairTrust(credential, result);
}

export async function projectManagedRepairTrust(
    credential: AdmittedManagedRepairCredential, result: ManagedRepairSshResult,
): Promise<ManagedRepairSshResult> {
    const trustFailure = result.outcome;
    if (isManagedRepairTrustFailure(trustFailure)) {
        try {
            await inTx(async tx => {
                await acquireAccountChangePublicationLocksInTx(tx, [credential.accountId], { intent: 'exclusive' });
                await lockMachinePublicationInTx(tx, credential.machineId);
                await recordManagedRepairTrustFailureInTx(tx, credential, trustFailure);
            }, { isolationLevel: 'Serializable', transactionClass: 'artifact-create' });
        } catch {
            return { ...result, cleanupWarning: true };
        }
    }
    return result;
}

export async function readPersonalBrokerRepairEnrolmentInTx(tx: Tx, scope: Pick<BrokerMachineRepairScopeV1, 'accountId' | 'machineId'>) {
    const machine = await tx.machine.findFirst({
        where: {
            id: scope.machineId, accountId: scope.accountId, kind: 'persistent', revokedAt: null, replacedByMachineId: null,
            managedResource: { is: null },
        },
        select: { installationId: true, installationMlDsa65PublicKey: true },
    });
    if (!machine?.installationId || !machine.installationMlDsa65PublicKey) return null;
    const enrolment = await tx.simpleCache.findUnique({
        where: { key: managedServerEnrollmentKey(scope.accountId, scope.machineId) },
        select: { key: true },
    });
    return enrolment ? machine.installationId : null;
}

export async function projectPersonalBrokerRepairRestart(
    press: BrokerMachineRepairRestartV1,
    response: { status: number; body: unknown },
) {
    if (response.status !== 200) return response;
    const answer = BrokerMachineRepairRestartSuccessV1Schema.safeParse(response.body);
    if (!answer.success) return response;
    const { outcome } = answer.data.result;
    if (!isManagedRepairTrustFailure(outcome) && outcome !== 'service_active' && outcome !== 'service_failed'
        && outcome !== 'service_inactive') return response;
    try {
        await inTx(async tx => {
            await acquireAccountChangePublicationLocksInTx(tx, [press.accountId], { intent: 'exclusive' });
            await lockMachinePublicationInTx(tx, press.machineId);
            if (await readPersonalBrokerRepairEnrolmentInTx(tx, press) !== press.installationId) return;
            const prior = await tx.machineRepairCredential.findUnique({
                where: { machineId: press.machineId },
                select: { homeId: true, setupId: true, installationId: true, address: true, port: true,
                    hostKey: true, repairPublicKey: true, sealedKey: true, trustFailure: true },
            });
            if (prior && prior.homeId !== press.homeId) return;
            const { address, port, hostKey, publicKey } = press.target;
            const matchesBrokerTarget = prior?.sealedKey === BROKER_REPAIR_CUSTODY && prior.installationId === press.installationId
                && prior.address === address && prior.port === port && prior.hostKey === hostKey && prior.repairPublicKey === publicKey;
            if (isManagedRepairTrustFailure(outcome)) {
                if (matchesBrokerTarget) await recordManagedRepairTrustFailureInTx(tx, { ...press, setupId: prior.setupId, hostKey }, outcome);
                return;
            }
            if (matchesBrokerTarget && prior.trustFailure === null) return;
            const material = { homeId: press.homeId, installationId: press.installationId,
                setupId: press.operationId, address, port, hostKey, repairPublicKey: publicKey, sealedKey: BROKER_REPAIR_CUSTODY };
            await tx.machineRepairCredential.upsert({
                where: { machineId: press.machineId },
                create: { machineId: press.machineId, ...material },
                update: { ...material, trustFailure: null },
            });
            if (prior && !matchesBrokerTarget) {
                if (prior.sealedKey === BROKER_REPAIR_CUSTODY) await clearBrokerRepairPermissionInTx(tx, press.machineId);
                await eraseManagedRepairReturnInTx(tx, {
                    accountId: press.accountId, machineId: press.machineId, installationId: prior.installationId,
                });
                await retireManagedRepairHomeMonitorsInTx(tx, press.accountId, [press.machineId]);
            }
            await settleMachineRepairTrustEpisodeInTx(tx, press.accountId, press.machineId, 'recovered');
            await markAccountChanged(tx, { accountId: press.accountId, kind: 'machine', entityId: press.machineId });
        }, { isolationLevel: 'Serializable', transactionClass: 'artifact-create' });
    } catch {
        return { status: 200, body: { ok: true, result: { ...answer.data.result, cleanupWarning: true } } };
    }
    return response;
}
