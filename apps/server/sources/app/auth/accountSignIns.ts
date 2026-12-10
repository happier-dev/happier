import type { AccountSignIn, LegacySignInsStatus } from "@happier-dev/protocol/auth/accountSignIns";

import { db, getActivePrismaRuntime, getDbProviderFromEnv } from "@/storage/db";
import { afterTx, inReadSnapshot, type Tx } from "@/storage/inTx";
import { log } from "@/utils/logging/log";
import { markAccountPushRegistrationsChanged } from "@/app/activity/markAccountPushRegistrationsChanged";
import { resolveJoinedMachineDriveReach } from "@/app/machines/machineDriveReach";

type AccountSignInKind = AccountSignIn["kind"];
type SignInTimestamp = Date | string | number | bigint;

function accountSignInTimestampMs(value: SignInTimestamp): number {
    return new Date(typeof value === "bigint" ? Number(value) : value).getTime();
}

function accountSignInSql() {
    const { raw, sql } = getActivePrismaRuntime();
    const mysql = getDbProviderFromEnv(process.env, "postgres") === "mysql";
    const quote = mysql ? "`" : '"';
    return { raw, sql, mysql, identifier: (name: string) => raw(`${quote}${name}${quote}`) };
}

export const CREDENTIAL_LAST_USED_UPDATE_INTERVAL_MS = 5 * 60 * 1000;

/** Whether the verifier found a live Machine binding for the signed credential. */
export function hasVerifiedMachineBinding(machineId: string | null | undefined): boolean {
    return typeof machineId === "string";
}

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
                .catch(() => log({ module: "account-notice", level: "warn", reason: "push_failed" }, "Sign-in notification delivery failed"));
        });
    }
    return id;
}

/** One sign-in, every legacy credential (rows with no sign-in), or every sign-in of the Account. */
export type SignInBoundStateScope = Readonly<{ signInId: string }> | "legacy" | "all";

/**
 * The one revocation rule for state bound to a sign-in. Retiring a sign-in scope clears its
 * Machines' pending content-root upgrade and deletes the push tokens and Live Activity targets it
 * registered, so a signed-out or revoked phone gets no further notifications or Live Activity
 * updates. The push-registration change is published only when a token was removed. Callers own
 * the retirement itself.
 */
export async function retireSignInBoundStateInTx(tx: Tx, accountId: string, scope: SignInBoundStateScope): Promise<void> {
    const signIn = scope === "all" ? {} : { signInId: scope === "legacy" ? null : scope.signInId };
    const { DbNull } = getActivePrismaRuntime();
    await tx.machine.updateMany({
        where: { accountId, ...signIn, contentRootUpgradeV1: { not: DbNull } },
        data: { contentRootUpgradeV1: DbNull },
    });
    const removed = await tx.accountPushToken.deleteMany({ where: { accountId, ...signIn } });
    await tx.accountLiveActivityTarget.deleteMany({ where: { accountId, ...signIn } });
    if (removed.count > 0) await markAccountPushRegistrationsChanged(tx, [accountId]);
}

export async function revokeAccountSignInInTx(tx: Tx, accountId: string, id: string): Promise<boolean> {
    const removed = await tx.accountSignIn.deleteMany({ where: { id, accountId } });
    if (removed.count === 1) await retireSignInBoundStateInTx(tx, accountId, { signInId: id });
    return removed.count === 1;
}

export async function listAccountSignIns(accountId: string, currentSignInId: string | undefined): Promise<{
    signIns: AccountSignIn[]; legacySignIns: LegacySignInsStatus;
}> {
    const { sql, identifier } = accountSignInSql();
    // Anchor on Account so legacy status is available even before the first recorded sign-in.
    // A revoked, replaced, or other Account's Machine leaves the sign-in unlinked.
    const rows = await inReadSnapshot(tx => tx.$queryRaw<Array<Readonly<{
        legacySignInsRevoked: boolean | number | bigint;
    }> & ({ id: null } | {
        id: string; kind: string; method: string | null; label: string | null;
        createdAt: SignInTimestamp; lastSeenAt: SignInTimestamp | null; machineId: string | null;
    })>>(sql`
        SELECT a.${identifier("legacySignInsRevoked")}, s.id, s.kind, s.method, s.label,
            s.${identifier("createdAt")}, s.${identifier("lastSeenAt")},
            m.id AS ${identifier("machineId")}
        FROM ${identifier("Account")} a
        LEFT JOIN ${identifier("AccountSignIn")} s ON s.${identifier("accountId")} = a.id
        LEFT JOIN ${identifier("Machine")} m ON m.${identifier("signInId")} = s.id
            AND m.${identifier("accountId")} = s.${identifier("accountId")}
            AND m.${identifier("revokedAt")} IS NULL AND m.${identifier("replacedByMachineId")} IS NULL
        WHERE a.id = ${accountId}
        ORDER BY CASE WHEN s.${identifier("lastSeenAt")} IS NULL THEN 1 ELSE 0 END,
            s.${identifier("lastSeenAt")} DESC, s.${identifier("createdAt")} DESC, s.id ASC
    `), { singleStatementRead: true });
    const account = rows[0];
    if (!account) throw new Error("Account unavailable while listing sign-ins");
    const legacySignIns = account.legacySignInsRevoked ? "none" : currentSignInId ? "possible" : "sign_in_required";
    const currentIndex = rows.findIndex(row => row.id === currentSignInId);
    if (currentIndex > 0) rows.unshift(...rows.splice(currentIndex, 1));
    const signIns = rows.flatMap(row => row.id === null ? [] : [{
        id: row.id,
        kind: row.kind as AccountSignInKind,
        method: row.method,
        label: row.label,
        createdAt: accountSignInTimestampMs(row.createdAt),
        lastSeenAt: row.lastSeenAt === null ? null : accountSignInTimestampMs(row.lastSeenAt),
        machineId: row.machineId,
        current: row.id === currentSignInId,
    }]);
    return { signIns, legacySignIns };
}

type SignedAccountSignInRawRow = Readonly<{
    id: string;
    label: string | null;
    lastSeenAt: SignInTimestamp | null;
    machineId: string | null;
    machineRevokedAt: unknown;
    machineReplacedByMachineId: string | null;
    machineDriveReach: unknown;
    machineAccessClass: unknown;
    accountMachineDriveReach: unknown;
    tokenEpoch: number | bigint;
    status: string;
}>;

const PG_READ_SIGNED_ACCOUNT_SIGN_IN_SQL =
    'SELECT s.id, s.label, s."lastSeenAt", m.id AS "machineId", '
    + 'm."revokedAt" AS "machineRevokedAt", m."replacedByMachineId" AS "machineReplacedByMachineId", '
    + 'm."driveReach" AS "machineDriveReach", CAST(m."accessClass" AS TEXT) AS "machineAccessClass", '
    + 'a."machineDriveReach" AS "accountMachineDriveReach", '
    + 'a."tokenEpoch", CAST(a.status AS TEXT) AS status '
    + 'FROM "AccountSignIn" s '
    + 'INNER JOIN "Account" a ON a.id = s."accountId" '
    + 'LEFT JOIN "Machine" m ON m."signInId" = s.id AND m."accountId" = s."accountId" '
    + 'WHERE s.id = $1 AND s."accountId" = $2';

export async function readSignedAccountSignIn(
    reader: Pick<Tx, "$queryRaw">,
    accountId: string,
    signInId: string,
) {
    let row: SignedAccountSignInRawRow | undefined;
    const rawUnsafe = (reader as { $queryRawUnsafe?: Tx["$queryRawUnsafe"] }).$queryRawUnsafe;
    if (typeof rawUnsafe === "function" && getDbProviderFromEnv(process.env, "postgres") === "postgres") {
        [row] = await rawUnsafe.call(reader, PG_READ_SIGNED_ACCOUNT_SIGN_IN_SQL, signInId, accountId) as SignedAccountSignInRawRow[];
    } else {
        const { sql, raw, mysql, identifier } = accountSignInSql();
        [row] = await reader.$queryRaw<SignedAccountSignInRawRow[]>(sql`
            SELECT s.id, s.label, s.${identifier("lastSeenAt")}, m.id AS ${identifier("machineId")},
                m.${identifier("revokedAt")} AS ${identifier("machineRevokedAt")},
                m.${identifier("replacedByMachineId")} AS ${identifier("machineReplacedByMachineId")},
                m.${identifier("driveReach")} AS ${identifier("machineDriveReach")},
                CAST(m.${identifier("accessClass")} AS ${raw(mysql ? "CHAR" : "TEXT")}) AS ${identifier("machineAccessClass")},
                a.${identifier("machineDriveReach")} AS ${identifier("accountMachineDriveReach")},
                a.${identifier("tokenEpoch")},
                CAST(a.status AS ${raw(mysql ? "CHAR" : "TEXT")}) AS status
            FROM ${identifier("AccountSignIn")} s
            INNER JOIN ${identifier("Account")} a ON a.id = s.${identifier("accountId")}
            LEFT JOIN ${identifier("Machine")} m ON m.${identifier("signInId")} = s.id AND m.${identifier("accountId")} = s.${identifier("accountId")}
            WHERE s.id = ${signInId} AND s.${identifier("accountId")} = ${accountId}
        `);
    }
    if (!row) return null;
    const machineDriveReach = resolveJoinedMachineDriveReach(row);
    return {
        signIn: {
            id: row.id,
            label: row.label,
            machineId: row.machineId,
            ...(machineDriveReach !== undefined ? { machineDriveReach } : {}),
            lastSeenAt: row.lastSeenAt === null
                ? null
                : row.lastSeenAt instanceof Date
                    ? row.lastSeenAt
                    : new Date(accountSignInTimestampMs(row.lastSeenAt)),
        },
        account: { tokenEpoch: Number(row.tokenEpoch), status: row.status },
    };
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
