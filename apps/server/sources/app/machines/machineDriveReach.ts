import {
    MachineReachV1Schema,
    readMachineReachDenialDetailsV1,
    type MachineReachV1,
} from '@happier-dev/protocol';
import type { Tx } from '@/storage/inTx';

const unrestricted: MachineReachV1 = { kind: 'any' };
const denied: MachineReachV1 = { kind: 'machines', machineIds: [] };
const ownMachine: MachineReachV1 = { kind: 'own_machine' };

export type VerifiedMachineDriveReach = Readonly<{
    machineId: string;
    rule: MachineReachV1;
}>;

const requestVerifiedMachineDriveReach = new WeakMap<object, VerifiedMachineDriveReach>();

/** Scoped strictly to one HTTP request object — never cached across requests or sockets. */
export function recordRequestMachineDriveReach(
    request: object,
    verified: VerifiedMachineDriveReach | undefined,
): void {
    if (verified) {
        requestVerifiedMachineDriveReach.set(request, verified);
    } else {
        requestVerifiedMachineDriveReach.delete(request);
    }
}

export function readRequestMachineDriveReach(request: object): VerifiedMachineDriveReach | undefined {
    return requestVerifiedMachineDriveReach.get(request);
}

function parseRawMachineDriveReachJson(value: unknown): unknown {
    if (value == null) return null;
    if (typeof value !== 'string') return value;
    try {
        return JSON.parse(value);
    } catch {
        // Malformed stored JSON fails closed inside resolveStoredMachineDriveReach.
        return value;
    }
}

export function resolveStoredMachineDriveReach(override: unknown, accountDefault: unknown): MachineReachV1 {
    const stored = override ?? accountDefault;
    if (stored == null) return unrestricted;
    const parsed = MachineReachV1Schema.safeParse(stored);
    return parsed.success ? parsed.data : denied;
}

export const machineDriveReachFields = {
    driveReach: true,
    installationKeyIsPredecessor: true,
    signInId: true,
    account: { select: { machineDriveReach: true } },
} as const;

export function resolveMachineDriveReach(row: Readonly<{
    driveReach: unknown;
    installationKeyIsPredecessor: boolean;
    signInId: string | null;
    account: Readonly<{ machineDriveReach: unknown }>;
}>): MachineReachV1 {
    const defaultRule = row.installationKeyIsPredecessor && row.signInId === null ? ownMachine : null;
    return resolveStoredMachineDriveReach(row.driveReach, row.account.machineDriveReach ?? defaultRule);
}

/**
 * Resolve the effective Machine drive-reach rule from raw joined Machine/Account columns
 * already read by `readSignedAccountSignIn`. Mirrors `readEffectiveMachineDriveReachInTx`:
 * revoked or replaced Machines fail closed (`denied`), and malformed JSON fails closed.
 */
export function resolveJoinedMachineDriveReach(row: Readonly<{
    machineId: string | null;
    machineRevokedAt: unknown;
    machineReplacedByMachineId: unknown;
    machineDriveReach: unknown;
    accountMachineDriveReach: unknown;
}>): MachineReachV1 | undefined {
    if (row.machineId === null) return undefined;
    if (row.machineRevokedAt != null || row.machineReplacedByMachineId != null) return denied;
    return resolveStoredMachineDriveReach(
        parseRawMachineDriveReachJson(row.machineDriveReach),
        parseRawMachineDriveReachJson(row.accountMachineDriveReach),
    );
}

/** A caller without a verified Machine cannot inherit a custodial Account's authority. */
export async function readEffectiveMachineDriveReachInTx(
    reader: Tx,
    callerMachineId: string | null,
    verified?: VerifiedMachineDriveReach,
): Promise<MachineReachV1> {
    if (callerMachineId === null) return denied;
    if (verified !== undefined && verified.machineId === callerMachineId) return verified.rule;
    const row = await reader.machine.findFirst({
        where: { id: callerMachineId, revokedAt: null, replacedByMachineId: null },
        select: machineDriveReachFields,
    });
    return row ? resolveMachineDriveReach(row) : denied;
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

/**
 * Extract the verified Machine drive-reach caller from an external-action
 * execution authorization binding. Signed external-action executions retain
 * the verified Agent origin Machine when `sessionActionOrigin` is present
 * (failing closed to `null` if `sessionActionSource.machineId` is absent),
 * and otherwise return `undefined` to defer to the already-admitted root.
 */
export function readVerifiedBindingDriveCaller(
    binding: Readonly<{
        sessionActionOrigin?: unknown;
        sessionActionSource?: Readonly<{ machineId?: unknown }>;
    }> | undefined,
): Readonly<{ callerMachineId: string | null }> | undefined {
    if (!binding?.sessionActionOrigin) return undefined;
    const originMachineId = typeof binding.sessionActionSource?.machineId === 'string'
        ? binding.sessionActionSource.machineId
        : null;
    return { callerMachineId: originMachineId };
}

/**
 * Resolve the verified Machine drive-reach caller for an authenticated HTTP request.
 * Ordinary requests reuse `readMachineDriveCallerId` plus any request-scoped verified reach.
 * Signed external-action executions delegate to `readVerifiedBindingDriveCaller`.
 */
export function readRequestMachineDriveCaller(request: Readonly<{
    authMachineId?: unknown;
    authTokenKind?: unknown;
    authAuthority?: unknown;
    externalActionExecutionAuthorized?: unknown;
    externalActionExecutionAuthorizationBinding?: Readonly<{
        sessionActionOrigin?: unknown;
        sessionActionSource?: Readonly<{ machineId?: unknown }>;
    }>;
}>): Readonly<{
    callerMachineId: string | null;
    verifiedDriveReach?: VerifiedMachineDriveReach;
}> | undefined {
    if (request.externalActionExecutionAuthorized === true) {
        return readVerifiedBindingDriveCaller(request.externalActionExecutionAuthorizationBinding);
    }
    const callerMachineId = readMachineDriveCallerId(request);
    if (callerMachineId === undefined) return undefined;
    const verifiedDriveReach = readRequestMachineDriveReach(request);
    return {
        callerMachineId,
        ...(verifiedDriveReach ? { verifiedDriveReach } : {}),
    };
}
