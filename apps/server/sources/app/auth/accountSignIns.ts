import type { AccountSignIn } from "@happier-dev/protocol/auth/accountSignIns";

import { db } from "@/storage/db";
import { afterTx, inReadSnapshot, type Tx } from "@/storage/inTx";
import { log } from "@/utils/logging/log";

type AccountSignInKind = AccountSignIn["kind"];

export const CREDENTIAL_LAST_USED_UPDATE_INTERVAL_MS = 5 * 60 * 1000;

export async function createAccountSignInInTx(tx: Tx, input: Readonly<{
    id?: string;
    accountId: string;
    kind: AccountSignInKind;
    method?: string;
    notify?: boolean;
}>): Promise<string> {
    const { id } = await tx.accountSignIn.create({
        data: {
            ...(input.id !== undefined ? { id: input.id } : {}),
            accountId: input.accountId,
            kind: input.kind,
            method: input.method,
        },
        select: { id: true },
    });
    if (input.notify) {
        afterTx(tx, () => {
            void import("./publishAccountSignInNotice")
                .then(({ publishAccountSignInNotice }) => publishAccountSignInNotice(input.accountId, id))
                .catch(() => log({ module: "account-sign-in-notice", level: "warn", reason: "push_failed" }, "Sign-in notification delivery failed"));
        });
    }
    return id;
}

export async function revokeAccountSignInInTx(tx: Tx, accountId: string, id: string): Promise<boolean> {
    const removed = await tx.accountSignIn.deleteMany({ where: { id, accountId } });
    return removed.count === 1;
}

export async function listAccountSignIns(accountId: string, currentSignInId: string | undefined): Promise<AccountSignIn[]> {
    return await inReadSnapshot(async tx => {
        const signIns = await tx.accountSignIn.findMany({
            where: { accountId },
            orderBy: [{ lastSeenAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }, { id: "asc" }],
        });
        const machines = signIns.length === 0 ? [] : await tx.machine.findMany({
            where: { accountId, signInId: { in: signIns.map(row => row.id) }, revokedAt: null, replacedByMachineId: null },
            select: { signInId: true, id: true },
        });
        const machineIds = new Map(machines.map(machine => [machine.signInId, machine.id]));
        const currentIndex = signIns.findIndex(row => row.id === currentSignInId);
        if (currentIndex > 0) signIns.unshift(...signIns.splice(currentIndex, 1));
        return signIns.map(row => ({
            id: row.id,
            kind: row.kind as AccountSignInKind,
            method: row.method,
            label: row.label,
            createdAt: row.createdAt.getTime(),
            lastSeenAt: row.lastSeenAt?.getTime() ?? null,
            machineId: machineIds.get(row.id) ?? null,
            current: row.id === currentSignInId,
        }));
    });
}

export async function recordAccountSignInLastSeen(input: Readonly<{
    accountId: string;
    signIn: { id: string; label: string | null; lastSeenAt: Date | null };
    label: string | null;
}>): Promise<void> {
    const now = new Date();
    const threshold = new Date(now.getTime() - CREDENTIAL_LAST_USED_UPDATE_INTERVAL_MS);
    const labelChanged = input.label !== null && input.label !== input.signIn.label;
    if (!labelChanged && input.signIn.lastSeenAt && input.signIn.lastSeenAt > threshold) return;
    await db.accountSignIn.updateMany({
        where: {
            id: input.signIn.id,
            accountId: input.accountId,
            OR: [
                { lastSeenAt: null },
                { lastSeenAt: { lte: threshold } },
                ...(labelChanged ? [{ label: input.signIn.label }] : []),
            ],
        },
        data: { lastSeenAt: now, ...(labelChanged ? { label: input.label } : {}) },
    });
}
