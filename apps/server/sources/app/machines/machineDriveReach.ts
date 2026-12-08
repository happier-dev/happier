import {
    MachineReachV1Schema,
    readMachineReachDenialDetailsV1,
    type MachineReachV1,
} from '@happier-dev/protocol';
import type { Tx } from '@/storage/inTx';

const unrestricted: MachineReachV1 = { kind: 'any' };
const denied: MachineReachV1 = { kind: 'machines', machineIds: [] };

export function resolveStoredMachineDriveReach(override: unknown, accountDefault: unknown): MachineReachV1 {
    const stored = override ?? accountDefault;
    if (stored == null) return unrestricted;
    const parsed = MachineReachV1Schema.safeParse(stored);
    return parsed.success ? parsed.data : denied;
}

/** A caller without a verified Machine cannot inherit a custodial Account's authority. */
export async function readEffectiveMachineDriveReachInTx(
    reader: Tx,
    callerMachineId: string | null,
): Promise<MachineReachV1> {
    if (callerMachineId === null) return denied;
    const row = await reader.machine.findFirst({
        where: { id: callerMachineId, revokedAt: null, replacedByMachineId: null },
        select: { driveReach: true, account: { select: { machineDriveReach: true } } },
    });
    return row ? resolveStoredMachineDriveReach(row.driveReach, row.account.machineDriveReach) : denied;
}

export function projectMachineDriveReachDenial(
    rule: MachineReachV1,
    callerMachineId: string | null,
    targetMachineId: string | null,
) {
    const details = readMachineReachDenialDetailsV1(rule, callerMachineId, targetMachineId);
    return details ? { kind: 'denied' as const, code: 'machine_reach_denied' as const, details } : null;
}

export async function readMachineDriveRefusalInTx(
    reader: Tx,
    input: Readonly<{ callerMachineId: string | null; targetMachineId: string | null }>,
) {
    const rule = await readEffectiveMachineDriveReachInTx(reader, input.callerMachineId);
    return projectMachineDriveReachDenial(rule, input.callerMachineId, input.targetMachineId);
}

/** Identity comes from signed credential verification or an already verified Session origin. */
export function readMachineDriveCallerId(auth: Readonly<{
    authMachineId?: unknown;
    authTokenKind?: unknown;
    authAuthority?: unknown;
}>, verifiedOriginMachineId?: string): string | null | undefined {
    if (verifiedOriginMachineId !== undefined) {
        return typeof auth.authMachineId === 'string' && auth.authMachineId !== verifiedOriginMachineId
            ? null : verifiedOriginMachineId;
    }
    if (typeof auth.authMachineId === 'string') return auth.authMachineId;
    if (auth.authTokenKind === 'terminal'
        || auth.authTokenKind === 'account' && auth.authAuthority === 'account_automation') return null;
    return undefined;
}
