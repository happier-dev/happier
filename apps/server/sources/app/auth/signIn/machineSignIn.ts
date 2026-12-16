import type { SignIn } from "@/app/auth/signIn/signIn";
import { isSignInCurrent } from "@/app/auth/signIn/signIn";
import { db } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";

/**
 * - `ended`: every sign-in seen on the Machine is ended.
 * - `replaced`: a sign-in stays, because the Machine that replaced this one still uses it.
 * - `unknown`: the Machine was never seen with a paired sign-in, or also used one that can't be tied to it.
 */
export type MachineSignInRemoval = "ended" | "replaced" | "unknown";

// Recorded too, so a removal never claims to have ended a sign-in it can't name.
const UNPAIRED_SIGN_IN = "";

function linkKey(signIn: SignIn, machineId: string) {
    return {
        accountId: signIn.accountId,
        terminalSignInId: signIn.terminalSignInId ?? UNPAIRED_SIGN_IN,
        machineId,
    };
}

/** Records that this sign-in is used on the Machine. False when the sign-in has ended. */
export async function linkSignInToMachineInTx(tx: Tx, signIn: SignIn, machineId: string): Promise<boolean> {
    if (!(await isSignInCurrent(tx, signIn))) return false;
    const key = linkKey(signIn, machineId);
    await tx.terminalSignInMachine.upsert({
        where: { accountId_terminalSignInId_machineId: key },
        create: key,
        update: {},
    });
    return true;
}

/**
 * Same, for a Machine that is already registered. The transaction runs only on first use; afterwards this is one read.
 * False when the sign-in has ended or the Machine was removed.
 */
export async function linkSignInToMachine(signIn: SignIn, machineId: string): Promise<boolean> {
    const existing = await db.terminalSignInMachine.findUnique({
        where: { accountId_terminalSignInId_machineId: linkKey(signIn, machineId) },
        select: { endedAt: true },
    });
    if (existing) return existing.endedAt === null;
    return await inTx(async (tx) => {
        const machine = await tx.machine.findFirst({
            where: { accountId: signIn.accountId, id: machineId, revokedAt: null },
            select: { id: true },
        });
        return machine !== null && await linkSignInToMachineInTx(tx, signIn, machineId);
    });
}

/**
 * A computer may pair another one (`happier auth approve`, pair-remote, SSH setup). The new sign-in is recorded on the
 * approver's Machines, so removing the approver ends it too, even once it has a Machine of its own: a stolen computer
 * could otherwise approve itself a second sign-in and keep it. Null when the approver is a computer whose sign-in is not
 * tied to any Machine yet: then nothing would end what it approves.
 */
export async function readApproverMachineIdsInTx(tx: Tx, approver: SignIn): Promise<readonly string[] | null> {
    if (!approver.terminalSignInId) return [];
    const machineIds = (await tx.terminalSignInMachine.findMany({
        where: { accountId: approver.accountId, terminalSignInId: approver.terminalSignInId, endedAt: null },
        select: { machineId: true },
    })).map((row) => row.machineId);
    return machineIds.length > 0 ? machineIds : null;
}

export async function linkApprovedPairingInTx(tx: Tx, params: Readonly<{
    accountId: string;
    terminalSignInId: string;
    machineIds: readonly string[];
}>): Promise<void> {
    for (const machineId of params.machineIds) {
        const key = { accountId: params.accountId, terminalSignInId: params.terminalSignInId, machineId };
        await tx.terminalSignInMachine.upsert({
            where: { accountId_terminalSignInId_machineId: key },
            create: key,
            update: {},
        });
    }
}

/** Ends the paired sign-ins seen on a Machine that is being removed. Safe to repeat. */
export async function endMachineSignInsInTx(tx: Tx, params: Readonly<{
    accountId: string;
    machine: Readonly<{ id: string; replacedByMachineId: string | null; replacementSource: string | null }>;
    endedAt: Date;
}>): Promise<Readonly<{ result: MachineSignInRemoval; terminalSignInIds: readonly string[] }>> {
    const { accountId, machine, endedAt } = params;
    const linked = (await tx.terminalSignInMachine.findMany({
        where: { accountId, machineId: machine.id },
        select: { terminalSignInId: true },
    })).map((row) => row.terminalSignInId);
    const paired = linked.filter((id) => id !== UNPAIRED_SIGN_IN);

    // One computer can be registered twice. Removing its old entry must not sign out the entry that replaced it. Only a
    // replacement the computer proved with its installation key counts: one set by hand could name any live Machine. An
    // entry that was removed itself doesn't count: two that name each other would otherwise keep the sign-in alive.
    const replacement = machine.replacedByMachineId && machine.replacementSource === "automatic" && paired.length > 0
        ? await tx.machine.findFirst({
            where: { accountId, id: machine.replacedByMachineId, revokedAt: null },
            select: { id: true },
        })
        : null;
    const stillUsed = replacement
        ? (await tx.terminalSignInMachine.findMany({
            where: {
                accountId,
                machineId: replacement.id,
                terminalSignInId: { in: paired },
                endedAt: null,
            },
            select: { terminalSignInId: true },
        })).map((row) => row.terminalSignInId)
        : [];
    const ending = paired.filter((id) => !stillUsed.includes(id));

    if (ending.length > 0) {
        await tx.terminalSignInMachine.updateMany({
            where: { accountId, machineId: machine.id, terminalSignInId: { in: ending }, endedAt: null },
            data: { endedAt },
        });
    }
    return {
        result: paired.length === 0 || linked.length > paired.length
            ? "unknown"
            : stillUsed.length > 0 ? "replaced" : "ended",
        terminalSignInIds: ending,
    };
}
