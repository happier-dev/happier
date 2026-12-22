import type { Tx } from "@/storage/inTx";
import { applyMachineReplacement, MachineReplacementWriteConflictError, readAppliedMachineReplacement } from "./applyMachineReplacement";
import { MachineRegistrationReplacementResultSchema, type MachineRegistrationReplacementResult } from '@happier-dev/protocol/machines/identity/machineReplacement';

export type { MachineRegistrationReplacementResult } from '@happier-dev/protocol/machines/identity/machineReplacement';

export type ApplyVerifiedMachineRegistrationReplacementParams = Readonly<{
    tx: Tx;
    accountId: string;
    replacementMachineId: string;
    replacesMachineId: string | null | undefined;
    reason: string;
    signInId?: string;
}>;

export class MachineRegistrationReplacementError extends Error {
    constructor(readonly statusCode: number, readonly reason: string) {
        super(reason);
    }
}

export async function applyVerifiedMachineRegistrationReplacement(
    params: ApplyVerifiedMachineRegistrationReplacementParams,
): Promise<MachineRegistrationReplacementResult | null> {
    const replacesMachineId = typeof params.replacesMachineId === "string" && params.replacesMachineId.trim()
        ? params.replacesMachineId.trim()
        : null;
    if (!replacesMachineId) return null;
    const target = { tx: params.tx, accountId: params.accountId, oldMachineId: replacesMachineId,
        replacementMachineId: params.replacementMachineId };
    if (await readAppliedMachineReplacement(target)) return { status: 'alreadyApplied', replacesMachineId };

    try {
        const status = await applyMachineReplacement({
            ...target,
            reason: params.reason,
            source: "automatic",
            actorUserId: null,
            signInId: params.signInId,
        });
        return { status, replacesMachineId };
    } catch (error) {
        if (error instanceof MachineReplacementWriteConflictError) {
            if (error.reason !== 'old_machine_replacement_conflict') {
                return MachineRegistrationReplacementResultSchema.parse({ status: 'skipped', replacesMachineId, reason: error.reason });
            }
            throw new MachineRegistrationReplacementError(error.statusCode, error.reason);
        }
        throw error;
    }
}
