import {
    MachineReachV1Schema,
    readMachineReachDenialDetailsV1,
    type MachineReachV1,
} from '@happier-dev/protocol';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

const unrestricted: MachineReachV1 = Object.freeze({ kind: 'any' });
const denied: MachineReachV1 = Object.freeze({ kind: 'machines', machineIds: Object.freeze([] as string[]) as string[] });
const ownMachine: MachineReachV1 = Object.freeze({ kind: 'own_machine' });

export type MachineDrivePolicy = Readonly<{
    rule: MachineReachV1;
    restricted: boolean;
}>;

/** The computer that drives another one, or null when Home can't name it. */
export type MachineDriveCaller = string | null;

export type VerifiedMachineDriveReach = Readonly<MachineDrivePolicy & { machineId: string }>;

export function hasFullMachineCustody(policy: MachineDrivePolicy | undefined): boolean {
    return policy?.restricted === false;
}

const deniedPolicy: MachineDrivePolicy = Object.freeze({ rule: denied, restricted: true });
const unrestrictedPolicy: MachineDrivePolicy = Object.freeze({ rule: unrestricted, restricted: false });
const restrictedOwnMachinePolicy: MachineDrivePolicy = Object.freeze({ rule: ownMachine, restricted: true });
const predecessorOwnMachinePolicy: MachineDrivePolicy = Object.freeze({ rule: ownMachine, restricted: false });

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

/** Caller holds the Account write fence. A rule already set deliberately is authoritative. */
export async function initializeAccountMachineDriveReachInTx(tx: Tx, accountId: string, rule: MachineReachV1): Promise<MachineReachV1> {
    const account = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: { machineDriveReach: true } });
    if (account.machineDriveReach != null) return resolveStoredMachineDriveReach(account.machineDriveReach, null);
    await tx.account.update({ where: { id: accountId }, data: { machineDriveReach: rule }, select: { id: true } });
    return rule;
}

export const machineDriveReachFields = {
    driveReach: true,
    accessClass: true,
    installationKeyIsPredecessor: true,
    signInId: true,
    account: { select: { machineDriveReach: true } },
} as const;

function resolveMachineDrivePolicy(row: Readonly<{
    driveReach: unknown;
    accessClass: unknown;
    installationKeyIsPredecessor: boolean;
    signInId: string | null;
    account: Readonly<{ machineDriveReach: unknown }>;
}>): MachineDrivePolicy {
    const restricted = row.accessClass === 'restricted';
    if (row.driveReach == null) {
        if (restricted) return restrictedOwnMachinePolicy;
        if (row.account.machineDriveReach == null) {
            return row.installationKeyIsPredecessor && row.signInId === null
                ? predecessorOwnMachinePolicy
                : unrestrictedPolicy;
        }
    }
    const defaultRule = restricted ? ownMachine
        : row.account.machineDriveReach ?? (row.installationKeyIsPredecessor && row.signInId === null ? ownMachine : null);
    return { rule: resolveStoredMachineDriveReach(row.driveReach, defaultRule), restricted };
}

export function resolveMachineDriveReach(row: Parameters<typeof resolveMachineDrivePolicy>[0]): MachineReachV1 {
    return resolveMachineDrivePolicy(row).rule;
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
    machineAccessClass: unknown;
    accountMachineDriveReach: unknown;
}>): MachineDrivePolicy | undefined {
    if (row.machineId === null) return undefined;
    if (row.machineRevokedAt != null || row.machineReplacedByMachineId != null) return deniedPolicy;
    const restricted = row.machineAccessClass === 'restricted';
    if (row.machineDriveReach == null) {
        if (restricted) return restrictedOwnMachinePolicy;
        if (row.accountMachineDriveReach == null) return unrestrictedPolicy;
    }
    return resolveMachineDrivePolicy({
        accessClass: row.machineAccessClass,
        driveReach: parseRawMachineDriveReachJson(row.machineDriveReach),
        installationKeyIsPredecessor: false,
        signInId: null,
        account: { machineDriveReach: parseRawMachineDriveReachJson(row.accountMachineDriveReach) },
    });
}

/** A caller without a verified Machine cannot inherit a custodial Account's authority. */
export async function readEffectiveMachineDriveReachInTx(
    reader: Tx,
    callerMachineId: string | null,
    verified?: VerifiedMachineDriveReach,
): Promise<MachineDrivePolicy> {
    if (callerMachineId === null) return deniedPolicy;
    if (verified !== undefined && verified.machineId === callerMachineId) return verified;
    const row = await reader.machine.findFirst({
        where: { id: callerMachineId, revokedAt: null, replacedByMachineId: null },
        select: machineDriveReachFields,
    });
    return row ? resolveMachineDrivePolicy(row) : deniedPolicy;
}

/** A Restricted origin can only drive itself or a current Restricted target. */
export async function readRestrictedDriveTargetsInTx(
    reader: Tx,
    policy: MachineDrivePolicy,
    callerMachineId: string | null,
    targetMachineIds: readonly string[],
): Promise<ReadonlySet<string> | undefined> {
    if (!policy.restricted || policy.rule.kind === 'own_machine') return undefined;
    const candidates = targetMachineIds.filter(target => target !== callerMachineId
        && readMachineReachDenialDetailsV1(policy.rule, callerMachineId, target) === null);
    const restrictedTargets = new Set<string>();
    for (const ids of portableQueryChunks({ values: candidates, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await reader.machine.findMany({
            where: { id: { in: [...ids] }, accessClass: 'restricted', revokedAt: null, replacedByMachineId: null },
            select: { id: true },
        });
        for (const { id } of rows) restrictedTargets.add(id);
    }
    return restrictedTargets;
}

export function projectMachineDriveReachDenial(
    policy: MachineDrivePolicy,
    callerMachineId: string | null,
    targetMachineId: string | null,
    restrictedTargets?: ReadonlySet<string>,
) {
    const storedDenial = readMachineReachDenialDetailsV1(policy.rule, callerMachineId, targetMachineId);
    const allowedByClass = !policy.restricted || (targetMachineId !== null
        && (targetMachineId === callerMachineId || restrictedTargets?.has(targetMachineId) === true));
    const details = storedDenial ?? (allowedByClass ? null : { rule: denied });
    return details ? { kind: 'denied' as const, code: 'machine_reach_denied' as const, details } : null;
}

export async function readMachineDriveRefusalInTx(
    reader: Tx,
    input: Readonly<{ callerMachineId: string | null; targetMachineId: string | null;
        policy?: MachineDrivePolicy }>,
) {
    const policy = input.policy ?? await readEffectiveMachineDriveReachInTx(reader, input.callerMachineId);
    const targets = input.targetMachineId === null ? [] : [input.targetMachineId];
    const restrictedTargets = await readRestrictedDriveTargetsInTx(reader, policy, input.callerMachineId, targets);
    return projectMachineDriveReachDenial(policy, input.callerMachineId, input.targetMachineId, restrictedTargets);
}

/**
 * Identity comes from signed credential verification or an already verified Session origin.
 * A Session on another person's Machine can carry the sign-in of its person's own computer. The two then name
 * different Machines, so the caller is known only for ending work on the Machine the Session runs on.
 */
export function readMachineDriveCallerId(auth: Readonly<{
    authMachineId?: unknown;
    authTokenKind?: unknown;
    authOtherComputer?: unknown;
}>, verifiedOriginMachineId?: string, readEndedWorkMachineId?: () => string | null): string | null | undefined {
    if (verifiedOriginMachineId !== undefined) {
        return typeof auth.authMachineId === 'string' && auth.authMachineId !== verifiedOriginMachineId
            && readEndedWorkMachineId?.() !== verifiedOriginMachineId ? null : verifiedOriginMachineId;
    }
    if (typeof auth.authMachineId === 'string') return auth.authMachineId;
    // An app sign-in stays unlimited when it lowers one call to automation (Voice, plugin UI): no Agent runs on a Machine.
    // A sign-in made for another person's computer reaches what the App that started the work reaches; its own
    // Machine access decides there, and it can never be one of this Account's computers.
    return auth.authTokenKind === 'terminal' && !auth.authOtherComputer ? null : undefined;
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
    authOtherComputer?: unknown;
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
