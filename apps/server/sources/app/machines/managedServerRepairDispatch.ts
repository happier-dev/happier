import type { Server } from 'socket.io';
import { runServerRepairReboot } from '@happier-dev/cli-common/systemTasks';
import type { MachineRebootResultV1 } from '@happier-dev/protocol';
import type { MachineMaintenanceAdmissionV1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { discoverRpcTargets, readMachineRpcTargetPresence } from '@/app/api/socket/rpc/rpcTargetDiscovery';
import {
    admitMachineMaintenanceForMachineInTx,
    readConsumedMaintenanceOccurrencesInTx,
    recordConsumedMaintenanceOccurrenceInTx,
} from '@/app/machines/machineMaintenancePolicy';
import { readManagedWakeTargetBindingInTx } from '@/app/machines/managed/managedWakeBinding';
import { openActiveRepairCredentialInTx } from '@/app/machines/repairCredential';
import { hasManagedServerEnrollmentInTx } from '@/app/plans/accountPlanEntitlement';
import { inTx } from '@/storage/inTx';

export type ManagedServerRepairDaemonPresence = 'connected' | 'disconnected' | 'method-absent' | 'unknown';

export type MachineRebootRefusalV1 = Exclude<MachineRebootResultV1, { kind: 'accepted' }>;

export type ManagedServerLiveRebootResult =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; refusal: MachineRebootRefusalV1 }>
    | Readonly<{ ok: false; error: string }>;

export interface ManagedServerRepairDispatchInput {
    accountId: string;
    machineId: string;
    atMs?: number;
    /** Set when the caller explicitly requested provider power control rather than OS reboot. */
    requirePowerControl?: boolean;
    /** Socket.IO server used for the canonical Machine-room presence census. */
    io?: Server;
    /** Optional presence probe override for callers/tests without a live Socket.IO server. */
    readDaemonPresence?: (params: Readonly<{ accountId: string; machineId: string }>) => Promise<ManagedServerRepairDaemonPresence>;
    /** Canonical live-daemon reboot drain owner (`machines.reboot` path). */
    dispatchLiveDaemonReboot: (params: Readonly<{
        accountId: string;
        machineId: string;
        installationId: string | null;
    }>) => Promise<ManagedServerLiveRebootResult>;
    /** Optional pinned SSH transport override (defaults to `runServerRepairReboot`). */
    runRepairSshReboot?: typeof runServerRepairReboot;
    signal?: AbortSignal;
}

export type ManagedServerRepairDispatchResult =
    | Readonly<{
        ok: true;
        path: 'daemon_reboot';
        occurrenceStartDate: string;
    }>
    | Readonly<{
        ok: true;
        path: 'ssh_repair';
        occurrenceStartDate: string;
        cleanupFailure?: 'repair_key_cleanup_failed';
    }>
    | Readonly<{ ok: false; error: 'machine_unavailable' | 'repair_not_enrolled' | 'repair_credential_not_ready' }>
    | Readonly<{ ok: false; error: 'power_control_unavailable'; canControlPower: false }>
    | Readonly<{ ok: false; error: 'maintenance_not_admitted'; admission: Extract<MachineMaintenanceAdmissionV1, { admitted: false }> }>
    | Readonly<{ ok: false; error: 'daemon_presence_unknown' | 'daemon_reboot_unsupported' }>
    | Readonly<{ ok: false; error: 'daemon_reboot_refused'; refusal: MachineRebootRefusalV1 }>
    | Readonly<{ ok: false; error: 'daemon_reboot_failed'; cause: string }>
    | Readonly<{
        ok: false;
        error: 'ssh_host_key_changed' | 'repair_ssh_failed';
        cleanupFailure?: 'repair_key_cleanup_failed';
    }>;

async function resolveDaemonPresence(input: ManagedServerRepairDispatchInput): Promise<ManagedServerRepairDaemonPresence> {
    if (input.readDaemonPresence) {
        return await input.readDaemonPresence({ accountId: input.accountId, machineId: input.machineId });
    }
    if (!input.io) return 'unknown';
    const method = `${input.machineId}:${RPC_METHODS.MACHINES_REBOOT}`;
    const discovery = await discoverRpcTargets({
        io: input.io,
        userId: input.accountId,
        method,
    });
    if (discovery.targets.length > 0) return 'connected';
    const presence = await readMachineRpcTargetPresence({
        io: input.io,
        userId: input.accountId,
        method,
    });
    return presence;
}

function readErrorCode(error: unknown): string | undefined {
    if (!error || typeof error !== 'object') return undefined;
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
}

function readCleanupFailure(error: unknown): 'repair_key_cleanup_failed' | undefined {
    if (!error || typeof error !== 'object') return undefined;
    const cleanupFailure = (error as { cleanupFailure?: unknown }).cleanupFailure;
    return cleanupFailure === 'repair_key_cleanup_failed' ? cleanupFailure : undefined;
}

/**
 * Canonical Managed Server repair reboot dispatcher.
 * Admits once against the persisted maintenance policy and enrollment, routes live daemons through
 * the existing `machines.reboot` drain path, and invokes pinned `runServerRepairReboot` only when
 * a complete Machine-room census proves the daemon is disconnected.
 */
export async function dispatchManagedServerRepairReboot(
    input: ManagedServerRepairDispatchInput,
): Promise<ManagedServerRepairDispatchResult> {
    const atMs = input.atMs ?? Date.now();
    const preflight = await inTx(async tx => {
        if (!await hasManagedServerEnrollmentInTx(tx, input.accountId, input.machineId)) {
            return { ok: false as const, error: 'repair_not_enrolled' as const };
        }
        if (input.requirePowerControl) {
            const binding = await readManagedWakeTargetBindingInTx(tx, {
                actorAccountId: input.accountId,
                machineId: input.machineId,
            });
            if (binding?.canControlPower !== true) {
                return { ok: false as const, error: 'power_control_unavailable' as const, canControlPower: false as const };
            }
        }
        const consumedOccurrenceStartDates = await readConsumedMaintenanceOccurrencesInTx(tx, {
            accountId: input.accountId,
            machineId: input.machineId,
        });
        const maintenance = await admitMachineMaintenanceForMachineInTx(tx, {
            machineId: input.machineId,
            job: 'reboot',
            atMs,
            consumedOccurrenceStartDates,
        });
        if (!maintenance.ok) {
            return { ok: false as const, error: maintenance.error };
        }
        if (!maintenance.admission.admitted) {
            return {
                ok: false as const,
                error: 'maintenance_not_admitted' as const,
                admission: maintenance.admission,
            };
        }
        return {
            ok: true as const,
            installationId: maintenance.installationId,
            occurrenceStartDate: maintenance.admission.occurrenceStartDate,
        };
    });

    if (!preflight.ok) return preflight;

    const presence = await resolveDaemonPresence(input);
    if (presence === 'connected') {
        const liveResult = await input.dispatchLiveDaemonReboot({
            accountId: input.accountId,
            machineId: input.machineId,
            installationId: preflight.installationId,
        });
        if (!liveResult.ok) {
            if ('refusal' in liveResult) {
                return { ok: false, error: 'daemon_reboot_refused', refusal: liveResult.refusal };
            }
            return { ok: false, error: 'daemon_reboot_failed', cause: liveResult.error };
        }
        await inTx(tx => recordConsumedMaintenanceOccurrenceInTx(tx, {
            accountId: input.accountId,
            machineId: input.machineId,
            occurrenceStartDate: preflight.occurrenceStartDate,
        }));
        return {
            ok: true,
            path: 'daemon_reboot',
            occurrenceStartDate: preflight.occurrenceStartDate,
        };
    }

    if (presence === 'method-absent') {
        return { ok: false, error: 'daemon_reboot_unsupported' };
    }
    if (presence !== 'disconnected') {
        return { ok: false, error: 'daemon_presence_unknown' };
    }

    const credential = await inTx(tx => openActiveRepairCredentialInTx(tx, {
        accountId: input.accountId,
        machineId: input.machineId,
    }));
    if (!credential.ok) return credential;

    const runSsh = input.runRepairSshReboot ?? runServerRepairReboot;
    let sshResult: Awaited<ReturnType<typeof runServerRepairReboot>>;
    try {
        sshResult = await runSsh({
            address: credential.address,
            ...(credential.port !== undefined ? { port: credential.port } : {}),
            privateKey: credential.privateKey,
            trustedHostKey: credential.trustedHostKey,
            ...(input.signal ? { signal: input.signal } : {}),
        });
    } catch (error) {
        const cleanupFailure = readCleanupFailure(error);
        const code = readErrorCode(error);
        return {
            ok: false,
            error: code === 'ssh_host_key_changed' ? 'ssh_host_key_changed' : 'repair_ssh_failed',
            ...(cleanupFailure ? { cleanupFailure } : {}),
        };
    }

    await inTx(tx => recordConsumedMaintenanceOccurrenceInTx(tx, {
        accountId: input.accountId,
        machineId: input.machineId,
        occurrenceStartDate: preflight.occurrenceStartDate,
    }));
    return {
        ok: true,
        path: 'ssh_repair',
        occurrenceStartDate: preflight.occurrenceStartDate,
        ...(sshResult.cleanupFailure ? { cleanupFailure: sshResult.cleanupFailure } : {}),
    };
}
