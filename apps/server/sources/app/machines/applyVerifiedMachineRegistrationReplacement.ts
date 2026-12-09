import type { Tx } from "@/storage/inTx";
import { applyMachineReplacement, MachineReplacementWriteConflictError } from "./applyMachineReplacement";
import { validateMachineReplacement, type MachineReplacementRow } from "./validateMachineReplacement";
import { MachineRegistrationReplacementResultSchema, type MachineRegistrationReplacementResult } from '@happier-dev/protocol/machines/identity/machineReplacement';

export type { MachineRegistrationReplacementResult } from '@happier-dev/protocol/machines/identity/machineReplacement';

export type ApplyVerifiedMachineRegistrationReplacementParams = Readonly<{
    tx: Tx;
    accountId: string;
    replacementMachineId: string;
    replacesMachineId: string | null | undefined;
    replacementMachine?: MachineReplacementRow | null;
    reason: string;
    signInId?: string;
}>;

export class MachineRegistrationReplacementError extends Error {
    constructor(readonly statusCode: number, readonly reason: string) {
        super(reason);
    }
}

const MACHINE_REPLACEMENT_SELECT = {
    id: true,
    accountId: true,
    kind: true,
    active: true,
    revokedAt: true,
    contentPublicKeyFingerprint: true,
    replacedByMachineId: true,
} as const;

export async function applyVerifiedMachineRegistrationReplacement(
    params: ApplyVerifiedMachineRegistrationReplacementParams,
): Promise<MachineRegistrationReplacementResult | null> {
    const replacesMachineId = typeof params.replacesMachineId === "string" && params.replacesMachineId.trim()
        ? params.replacesMachineId.trim()
        : null;
    if (!replacesMachineId) return null;

    let oldMachine: MachineReplacementRow | null;
    let replacementMachine: MachineReplacementRow | null;
    if (params.replacementMachine !== undefined) {
        oldMachine = await params.tx.machine.findFirst({
            where: { accountId: params.accountId, id: replacesMachineId },
            select: MACHINE_REPLACEMENT_SELECT,
        });
        replacementMachine = params.replacementMachine;
    } else if (replacesMachineId === params.replacementMachineId) {
        oldMachine = await params.tx.machine.findFirst({
            where: { accountId: params.accountId, id: replacesMachineId },
            select: MACHINE_REPLACEMENT_SELECT,
        });
        replacementMachine = oldMachine;
    } else {
        const machines = await params.tx.machine.findMany({
            where: { accountId: params.accountId, id: { in: [replacesMachineId, params.replacementMachineId] } },
            select: MACHINE_REPLACEMENT_SELECT,
        });
        oldMachine = machines.find((machine) => machine.id === replacesMachineId) ?? null;
        replacementMachine = machines.find((machine) => machine.id === params.replacementMachineId) ?? null;
    }

    const validation = validateMachineReplacement({
        accountId: params.accountId,
        oldMachine,
        replacementMachine,
        replacementMachineId: params.replacementMachineId,
        source: "automatic",
    });
    if (!validation.ok) {
        if (validation.reason === "old_machine_replacement_conflict") {
            throw new MachineRegistrationReplacementError(validation.statusCode, validation.reason);
        }
        return MachineRegistrationReplacementResultSchema.parse({ status: 'skipped', replacesMachineId, reason: validation.reason });
    }
    if (validation.alreadyApplied) {
        return { status: "alreadyApplied", replacesMachineId };
    }

    try {
        await applyMachineReplacement({
            tx: params.tx,
            accountId: params.accountId,
            oldMachineId: replacesMachineId,
            replacementMachineId: params.replacementMachineId,
            reason: params.reason,
            source: "automatic",
            actorUserId: null,
            signInId: params.signInId,
        });
    } catch (error) {
        if (error instanceof MachineReplacementWriteConflictError) {
            throw new MachineRegistrationReplacementError(error.statusCode, error.reason);
        }
        throw error;
    }
    return { status: "applied", replacesMachineId };
}
