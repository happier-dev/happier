import { createHash } from "node:crypto";
import { clearScopedWorkflowOriginReportsInTx } from "@/app/workflows/scopedWorkflowOriginReportGrantStorage";
import { OTHER_COMPUTER_SIGN_IN_METHOD_V1, type AccountSignIn, type LegacySignInsStatus } from "@happier-dev/protocol/auth/accountSignIns";
import { ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from "@happier-dev/protocol/changes";
import type { AccountStatusV1 } from "@happier-dev/protocol/home/governance";
import type { MachineAccessClassV1 } from "@happier-dev/protocol/machines/machineAccessV1";
import type { SessionInputMachineTargetV1 } from "@happier-dev/protocol/sessions/messages/sessionInputAdmission";

import { db, getActivePrismaRuntime, getDbProviderFromEnv } from "@/storage/db";
import { afterTx, inReadSnapshot, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { log } from "@/utils/logging/log";
import { markAccountPushRegistrationsChanged } from "@/app/activity/markAccountPushRegistrationsChanged";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { resolveJoinedMachineDriveReach } from "@/app/machines/machineDriveReach";
import { isSignedCredentialRecordCurrent } from "./signedCredentialCurrentness";

type AccountSignInKind = AccountSignIn["kind"];
type SignInTimestamp = Date | string | number | bigint;
const RESTRICTED_SESSION_SIGN_IN = "restricted_session";
const OTHER_COMPUTER_METHOD_PREFIX = `${OTHER_COMPUTER_SIGN_IN_METHOD_V1}:`;
const otherComputerSignInMethod = (machineId: string) => `${OTHER_COMPUTER_METHOD_PREFIX}${machineId}`;
const otherComputerSignInKinds = ["terminal", RESTRICTED_SESSION_SIGN_IN];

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
export const MANAGED_PAIRING_SIGN_IN_METHOD = "managed_pairing";

/** Whether the verifier found a live Machine binding for the signed credential. */
export function hasVerifiedMachineBinding(machineId: string | null | undefined): boolean {
    return typeof machineId === "string";
}

/**
 * This computer's own CLI sign-in: a terminal, or the Account sign-in a recovery-key or password
 * login makes once Home has tied it to a Machine (`Machine.signInId`). Where a terminal has a
 * capability, a bound Account sign-in has the same. An Account sign-in with no Machine is the app
 * and gains nothing here. `registering` is the Machine registration that is binding this sign-in now.
 */
export function isMachineCliSignIn(
    credential: Readonly<{ authTokenKind?: unknown; authMachineId?: string | null }>,
    options: Readonly<{ registering?: true }> = {},
): boolean {
    return credential.authTokenKind === "terminal"
        || credential.authTokenKind === "account" && (options.registering === true || hasVerifiedMachineBinding(credential.authMachineId));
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
    await markAccountChanged(tx, { accountId: input.accountId, kind: "account", entityId: ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1 });
    if (input.notify) {
        afterTx(tx, () => {
            void import("./publishAccountSignInNotice")
                .then(({ publishAccountSignInNotice }) => publishAccountSignInNotice(input.accountId, id))
                .catch(() => log({ module: "account-notice", level: "warn", reason: "push_failed" }, "Sign-in notification delivery failed"));
        });
    }
    return id;
}

/** Bulk sign-out retains each Machine's former sign-in reference. Legacy Machines
 * can have no reference at all. Both count as ended once the Account retires
 * legacy credentials, except for sign-ins the Account still records. */
export async function readEndedMachineSignInIdsInTx(
    tx: Tx, accountId: string, legacySignInsRevoked: boolean, signInIds: readonly (string | null)[],
): Promise<ReadonlySet<string | null>> {
    if (!legacySignInsRevoked) return new Set();
    const ended = new Set(signInIds);
    const recordedCandidates = [...ended].filter(id => id !== null);
    for (const ids of portableQueryChunks({ values: recordedCandidates, bindingsPerValue: 1, fixedBindings: 1 })) {
        const recorded = await tx.accountSignIn.findMany({
            where: { accountId, id: { in: [...ids] } }, select: { id: true },
        });
        for (const { id } of recorded) ended.delete(id);
    }
    return ended;
}

/** The other computer named by a sign-in when a person ends it. */
export async function readSignedInOtherComputerIdInTx(tx: Tx, accountId: string, signInId: string): Promise<string | null> {
    const signIn = await tx.accountSignIn.findFirst({ where: { id: signInId, accountId, kind: { in: otherComputerSignInKinds } },
        select: { method: true } });
    const listed = signIn && readListedSignInMethod({ method: signIn.method, machineId: null });
    return listed?.method === OTHER_COMPUTER_SIGN_IN_METHOD_V1 ? listed.machineId : null;
}

/**
 * The one sign-in this Account has on another person's computer. Every start there reuses it, so the
 * list keeps one row per computer; ending that row ends all of this Account's work there.
 */
export async function ensureOtherComputerSignInInTx(tx: Tx, accountId: string, machineId: string): Promise<string> {
    await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, "serializing");
    return await findOtherComputerSignInInTx(tx, accountId, machineId)
        ?? await createAccountSignInInTx(tx, { accountId, kind: "terminal", method: otherComputerSignInMethod(machineId) });
}

export async function findOtherComputerSignInInTx(tx: Tx, accountId: string, machineId: string): Promise<string | null> {
    return (await tx.accountSignIn.findFirst({ where: { accountId, kind: "terminal", method: otherComputerSignInMethod(machineId) },
        select: { id: true } }))?.id ?? null;
}

/** The retained sign-ins a recovery-key replacement is about to end. */
export async function listOtherComputerScheduleSignInsInTx(tx: Tx, accountId: string): Promise<readonly Readonly<{
    machineId: string; createdAt: Date;
}>[]> {
    const signIns = await tx.accountSignIn.findMany({
        where: { accountId, kind: "terminal", method: { startsWith: OTHER_COMPUTER_METHOD_PREFIX } },
        select: { method: true, createdAt: true },
    });
    return signIns.flatMap(({ method, createdAt }) => {
        const listed = readListedSignInMethod({ method, machineId: null });
        return listed.method === OTHER_COMPUTER_SIGN_IN_METHOD_V1 && listed.machineId !== null
            ? [{ machineId: listed.machineId, createdAt }] : [];
    });
}

/** Currentness of the exact computer sign-in the person brought back in a sealed Session grant. */
export async function isRenewedOtherComputerSignInCurrentInTx(tx: Tx, input: Readonly<{
    accountId: string; machineId: string; signInId: string; expectedAccountMode: "e2ee";
}>): Promise<boolean> {
    const signIn = await tx.accountSignIn.findFirst({
        where: { id: input.signInId, accountId: input.accountId, kind: "terminal", method: otherComputerSignInMethod(input.machineId) },
        select: { account: { select: { tokenEpoch: true, status: true, encryptionMode: true } } },
    });
    // The guest published this grant under the epoch of this row. An epoch change deletes the row.
    return signIn !== null && isSignedCredentialRecordCurrent({
        tokenEpoch: signIn.account.tokenEpoch, expectedAccountMode: input.expectedAccountMode,
    }, signIn.account);
}

/** Whether that sign-in, made for work that began at `workBeganAt`, still stands. One made later belongs to later work. */
export async function hasOtherComputerSignIn(reader: Pick<Tx, "accountSignIn">, accountId: string, machineId: string, workBeganAt: Date): Promise<boolean> {
    return await reader.accountSignIn.findFirst({ where: { accountId, kind: "terminal", method: otherComputerSignInMethod(machineId),
        createdAt: { lte: workBeganAt } }, select: { id: true } }) !== null;
}

/**
 * Whether a schedule still has on this computer the sign-in it was saved with. The person's own computer needs none, and
 * neither does a start signed for a controller or Happier.
 */
export async function hasKeptScheduleSignIn(reader: Pick<Tx, "accountSignIn">, input: Readonly<{
    accountId: string;
}> & KeptScheduleSignIn): Promise<boolean> {
    return !needsKeptScheduleSignIn(input.accountId, input)
        || await hasOtherComputerSignIn(reader, input.accountId, input.machineId, input.schedule.updatedAt);
}

type KeptScheduleSignIn = Readonly<{
    machineId: string;
    custodianAccountId: string;
    schedule: Readonly<{ updatedAt: Date; armedWorkflowGrant: unknown }>;
}>;

function needsKeptScheduleSignIn(accountId: string, { custodianAccountId, schedule }: KeptScheduleSignIn): boolean {
    return custodianAccountId !== accountId && schedule.armedWorkflowGrant === null;
}

/** Compare each saved date to the earliest retained sign-in on its computer. */
export async function readSchedulesWithoutKeptSignIn<T extends KeptScheduleSignIn>(
    reader: Pick<Tx, "accountSignIn">,
    accountId: string,
    schedules: readonly T[],
): Promise<T[]> {
    const required = schedules.filter(schedule => needsKeptScheduleSignIn(accountId, schedule));
    const methods = new Set(required.map(({ machineId }) => otherComputerSignInMethod(machineId)));
    const signedInAt = new Map<string, Date>();
    for (const chunk of portableQueryChunks({ values: [...methods], bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await reader.accountSignIn.groupBy({
            by: ["method"],
            where: { accountId, kind: "terminal", method: { in: [...chunk] } },
            _min: { createdAt: true },
        });
        for (const { method, _min } of rows) {
            if (method !== null && _min.createdAt !== null) signedInAt.set(method, _min.createdAt);
        }
    }
    return required.filter(({ machineId, schedule }) => {
        const signIn = signedInAt.get(otherComputerSignInMethod(machineId));
        return signIn === undefined || signIn > schedule.updatedAt;
    });
}

/** The stored `method` names the other computer; the public row carries the two apart. */
function readListedSignInMethod(row: Readonly<{ method: string | null; machineId: string | null }>) {
    return row.method?.startsWith(OTHER_COMPUTER_METHOD_PREFIX)
        ? { method: OTHER_COMPUTER_SIGN_IN_METHOD_V1, machineId: row.method.slice(OTHER_COMPUTER_METHOD_PREFIX.length) }
        : { method: row.method, machineId: row.machineId };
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
    if (scope === "all") await clearScopedWorkflowOriginReportsInTx(tx, { session: { accountId } });
    if (removed.count > 0) await markAccountPushRegistrationsChanged(tx, [accountId]);
}

export async function revokeAccountSignInInTx(tx: Tx, accountId: string, id: string): Promise<boolean> {
    const removed = await tx.accountSignIn.deleteMany({ where: { id, accountId } });
    if (removed.count !== 1) return false;
    await retireAccountSignInCredentialInTx(tx, accountId, id);
    return true;
}

async function retireAccountSignInCredentialInTx(tx: Tx, accountId: string, id: string): Promise<void> {
    await tx.machine.updateMany({ where: { accountId, signInId: id, revokedAt: null }, data: { signInId: null } });
    await retireSignInBoundStateInTx(tx, accountId, { signInId: id });
    await markAccountChanged(tx, { accountId, kind: "account", entityId: ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1 });
}

/** Loss of Full access ends the bearer and keeps its existing Sessions on the sign-in. */
export async function restrictOtherComputerSignInInTx(tx: Tx, accountId: string, machineId: string, id: string): Promise<boolean> {
    const narrowed = await tx.accountSignIn.updateMany({
        where: { id, accountId, kind: "terminal", method: otherComputerSignInMethod(machineId) },
        data: { kind: RESTRICTED_SESSION_SIGN_IN },
    });
    if (narrowed.count !== 1) return false;
    await clearScopedWorkflowOriginReportsInTx(tx, { session: { accountId }, machineId });
    await retireAccountSignInCredentialInTx(tx, accountId, id);
    return true;
}

export async function revokeOtherComputerSignInsInTx(tx: Tx, accountId: string, machineId: string): Promise<string[]> {
    const where = { accountId, method: otherComputerSignInMethod(machineId), kind: { in: otherComputerSignInKinds } };
    const signIns = await tx.accountSignIn.findMany({ where, select: { id: true, kind: true } });
    if (!signIns.length) return [];
    await tx.accountSignIn.deleteMany({ where });
    await clearScopedWorkflowOriginReportsInTx(tx, { session: { accountId }, machineId });
    for (const { id, kind } of signIns) {
        if (kind === "terminal") await retireAccountSignInCredentialInTx(tx, accountId, id);
    }
    if (!signIns.some(({ kind }) => kind === "terminal")) {
        await markAccountChanged(tx, { accountId, kind: "account", entityId: ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1 });
    }
    return signIns.map(({ id }) => id);
}

/** The revocation room and storage key for the sign-in an owner restores with input to this Session. */
export function restrictedSessionSignInId(target: SessionInputMachineTargetV1): string {
    const { homeId, accountId, sessionId, machineId, installationId } = target;
    const digest = createHash("sha256").update(JSON.stringify([homeId, accountId, sessionId, machineId, installationId])).digest("hex");
    return `restricted-session:${digest}`;
}

export async function readRestrictedSessionSignInInTx(tx: Tx, target: SessionInputMachineTargetV1,
    startSignInId: string, startEpoch: number, expectedAccountMode: "plain" | "e2ee" | undefined): Promise<boolean> {
    const exactId = restrictedSessionSignInId(target);
    const rows = await tx.accountSignIn.findMany({
        where: { id: { in: [startSignInId, exactId] }, accountId: target.accountId,
            method: otherComputerSignInMethod(target.machineId), kind: RESTRICTED_SESSION_SIGN_IN },
        select: { id: true, account: { select: { tokenEpoch: true, status: true, encryptionMode: true } } },
    });
    return rows.some(({ id, account }) => isSignedCredentialRecordCurrent({
        tokenEpoch: id === exactId ? account.tokenEpoch : startEpoch, expectedAccountMode,
    }, account));
}

/** The pending-input transaction has locked the Session and admitted this exact owner and placement. */
export async function restoreRestrictedSessionSignInInTx(tx: Tx, target: SessionInputMachineTargetV1,
    inputEpoch: number | undefined): Promise<void> {
    const id = restrictedSessionSignInId(target);
    if (await tx.accountSignIn.findUnique({ where: { id }, select: { id: true } })) return;
    const account = await tx.account.findUnique({ where: { id: target.accountId }, select: { tokenEpoch: true, status: true } });
    if (!isSignedCredentialRecordCurrent({ tokenEpoch: inputEpoch }, account)) return;
    await tx.accountSignIn.create({ data: { id, accountId: target.accountId, kind: RESTRICTED_SESSION_SIGN_IN,
        method: otherComputerSignInMethod(target.machineId) } });
    await markAccountChanged(tx, { accountId: target.accountId, kind: "account", entityId: ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1 });
}

export async function listAccountSignIns(
    accountId: string,
    currentSignInId: string | undefined,
    options?: Readonly<{ includeCurrentSignInMachineAccess?: boolean }>,
): Promise<{
    signIns: AccountSignIn[];
    legacySignIns: LegacySignInsStatus;
    currentSignInMachineAccess?: MachineAccessClassV1;
}> {
    const { sql, identifier } = accountSignInSql();
    const readMachineAccessClass = options?.includeCurrentSignInMachineAccess && currentSignInId
        ? (await import("@/app/machines/machineAccess")).resolveEffectiveMachineAccessClassInTx
        : undefined;
    // Anchor on Account so legacy status is available even before the first recorded sign-in.
    // A revoked, replaced, or other Account's Machine leaves the sign-in unlinked.
    const query = sql`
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
    `;
    const { rows, currentSignInMachineAccess } = await inReadSnapshot(async tx => {
        const rows = await tx.$queryRaw<Array<Readonly<{
            legacySignInsRevoked: boolean | number | bigint;
        }> & ({ id: null } | {
            id: string; kind: string; method: string | null; label: string | null;
            createdAt: SignInTimestamp; lastSeenAt: SignInTimestamp | null; machineId: string | null;
        })>>(query);
        const currentSignIn = readMachineAccessClass ? rows.find(row => row.id === currentSignInId) : undefined;
        const currentSignInMachineAccess = readMachineAccessClass && currentSignIn?.id && currentSignIn.machineId
            ? await readMachineAccessClass(tx, { actorAccountId: accountId, machineId: currentSignIn.machineId })
            : null;
        return { rows, currentSignInMachineAccess };
    }, { singleStatementRead: readMachineAccessClass === undefined });
    const account = rows[0];
    if (!account) throw new Error("Account unavailable while listing sign-ins");
    const legacySignIns = account.legacySignInsRevoked ? "none" : currentSignInId ? "possible" : "sign_in_required";
    const currentIndex = rows.findIndex(row => row.id === currentSignInId);
    if (currentIndex > 0) rows.unshift(...rows.splice(currentIndex, 1));
    const listedComputers = new Set<string>();
    const signIns = rows.flatMap(row => {
        if (row.id === null) return [];
        const method = readListedSignInMethod(row);
        if (method.method === OTHER_COMPUTER_SIGN_IN_METHOD_V1 && method.machineId !== null) {
            if (listedComputers.has(method.machineId)) return [];
            listedComputers.add(method.machineId);
        }
        return [{
            id: row.id,
            kind: (row.kind === RESTRICTED_SESSION_SIGN_IN ? "terminal" : row.kind) as AccountSignInKind,
            ...method,
            label: row.label,
            createdAt: accountSignInTimestampMs(row.createdAt),
            lastSeenAt: row.lastSeenAt === null ? null : accountSignInTimestampMs(row.lastSeenAt),
            current: row.id === currentSignInId,
        }];
    });
    return {
        signIns,
        legacySignIns,
        ...(currentSignInMachineAccess ? { currentSignInMachineAccess } : {}),
    };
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
    encryptionMode: string;
    settingsVersion: number | bigint;
    status: AccountStatusV1;
}>;

const PG_READ_SIGNED_ACCOUNT_SIGN_IN_SQL =
    'SELECT s.id, s.label, s."lastSeenAt", m.id AS "machineId", '
    + 'm."revokedAt" AS "machineRevokedAt", m."replacedByMachineId" AS "machineReplacedByMachineId", '
    + 'm."driveReach" AS "machineDriveReach", CAST(m."accessClass" AS TEXT) AS "machineAccessClass", '
    + 'a."machineDriveReach" AS "accountMachineDriveReach", '
    + 'a."tokenEpoch", CAST(a."encryptionMode" AS TEXT) AS "encryptionMode", a."settingsVersion", CAST(a.status AS TEXT) AS status '
    + 'FROM "AccountSignIn" s '
    + 'INNER JOIN "Account" a ON a.id = s."accountId" '
    + 'LEFT JOIN "Machine" m ON m."signInId" = s.id AND m."accountId" = s."accountId" '
    + `WHERE s.id = $1 AND s."accountId" = $2 AND s.kind <> '${RESTRICTED_SESSION_SIGN_IN}'`;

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
                a.${identifier("tokenEpoch")}, a.${identifier("settingsVersion")},
                CAST(a.${identifier("encryptionMode")} AS ${raw(mysql ? "CHAR" : "TEXT")}) AS ${identifier("encryptionMode")},
                CAST(a.status AS ${raw(mysql ? "CHAR" : "TEXT")}) AS status
            FROM ${identifier("AccountSignIn")} s
            INNER JOIN ${identifier("Account")} a ON a.id = s.${identifier("accountId")}
            LEFT JOIN ${identifier("Machine")} m ON m.${identifier("signInId")} = s.id AND m.${identifier("accountId")} = s.${identifier("accountId")}
            WHERE s.id = ${signInId} AND s.${identifier("accountId")} = ${accountId} AND s.kind <> ${RESTRICTED_SESSION_SIGN_IN}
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
        account: { tokenEpoch: Number(row.tokenEpoch), status: row.status,
            encryptionMode: row.encryptionMode, settingsVersion: Number(row.settingsVersion) },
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


/** The signed 0.2 pairing selector, not a 0.3 sign-in id. */
export function readLegacyPairingId(extras: unknown): string | undefined {
    if (typeof extras !== "object" || extras === null || !("session" in extras)) return undefined;
    return typeof extras.session === "string" && extras.session.length > 0 ? extras.session : undefined;
}

export async function isLegacyPairingCurrent(reader: Pick<Tx, "$queryRaw">, accountId: string, id: string): Promise<boolean> {
    const { sql, identifier } = accountSignInSql();
    const ended = await reader.$queryRaw<unknown[]>(sql`
        SELECT ${identifier("machineId")} FROM ${identifier("TerminalSignInMachine")}
        WHERE ${identifier("accountId")} = ${accountId} AND ${identifier("terminalSignInId")} = ${id}
            AND ${identifier("endedAt")} IS NOT NULL
        LIMIT 1
    `);
    return ended.length === 0;
}

/** Called only after Machine ownership/installation admission. An ended link is never revived. */
export async function linkLegacyPairingToMachineInTx(tx: Tx, input: Readonly<{
    accountId: string; machineId: string; pairingId: string;
}>): Promise<boolean> {
    if (!await isLegacyPairingCurrent(tx, input.accountId, input.pairingId)) return false;
    const machine = await tx.machine.findFirst({ where: { accountId: input.accountId, id: input.machineId, revokedAt: null }, select: { id: true } });
    if (!machine) return false;
    const key = { accountId: input.accountId, machineId: input.machineId, terminalSignInId: input.pairingId };
    await tx.terminalSignInMachine.upsert({ where: { accountId_terminalSignInId_machineId: key }, create: key, update: {} });
    return true;
}

/** Only an installation-proved replacement may keep a shared pairing alive. */
export async function revokeLegacyMachinePairingsInTx(tx: Tx, accountId: string, machine: Readonly<{
    id: string; replacedByMachineId: string | null; replacementSource: string | null;
}>): Promise<void> {
    const links = await tx.terminalSignInMachine.findMany({ where: { accountId, machineId: machine.id }, select: { terminalSignInId: true } });
    const ids = links.map(link => link.terminalSignInId).filter(id => id.length > 0);
    if (ids.length === 0) return;
    const automaticReplacementId = machine.replacementSource === "automatic" ? machine.replacedByMachineId : null;
    const replacement = automaticReplacementId
        ? await tx.machine.findFirst({ where: { accountId, id: automaticReplacementId, revokedAt: null }, select: { id: true } }) : null;
    const retained = replacement ? await tx.terminalSignInMachine.findMany({
        where: { accountId, machineId: replacement.id, terminalSignInId: { in: ids }, endedAt: null }, select: { terminalSignInId: true },
    }) : [];
    // Bootstrap copies legacy links to the recorded sign-in. Automatic replacement
    // transfers its unique Machine binding, including through later replacements,
    // without creating legacy links on the new Machine.
    const bound = automaticReplacementId ? await tx.machine.findMany({
        where: { accountId, signInId: { in: ids }, revokedAt: null, replacedByMachineId: null }, select: { signInId: true },
    }) : [];
    const kept = new Set([...retained.map(link => link.terminalSignInId), ...bound.map(machine => machine.signInId)]);
    const ending = ids.filter(id => !kept.has(id));
    if (ending.length === 0) return;
    await tx.terminalSignInMachine.updateMany({ where: { accountId, machineId: machine.id, terminalSignInId: { in: ending }, endedAt: null }, data: { endedAt: new Date() } });
    for (const id of ending) await revokeAccountSignInInTx(tx, accountId, id);
    afterTx(tx, async () => {
        const { eventRouter } = await import("@/app/events/eventRouter");
        for (const id of ending) eventRouter.disconnectSignInSockets(accountId, id);
    });
}
