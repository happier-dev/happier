import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { observeLazyPrismaQuery } from "@/app/changes/accountPublicationContention.testkit";
import { createHomeConnectionDescriptorContinuityStoreForServer } from "@/app/features/homeConnectionDescriptorContinuity";
import { setHomeRoleInTx } from "@/app/home/governance/homeGovernanceService";
import { setAccountStatusInTx } from "@/app/home/governance/accountLifecycle";
import { acquireSessionManagerHomeFenceInTx } from "@/app/session/follow/sessionManagerFence";
import { setHomeIrohMode } from "@/app/home/reachability/homeReachability";
import { readHomeIrohEndpointLifecycleState, registerHomeIrohComposition, resetHomeIrohEndpointStateForTests } from "@/app/iroh/homeIrohEndpoint";
import { initEncrypt } from "@/modules/encrypt";
import { db, getDbProviderFromEnv, initDbPostgres } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";

import { setHomeSettings } from "./homeSettings";

type ObservedDelegate = "homeSettings" | "account";

/**
 * Interpose only at the real Prisma boundary; every domain decision and query remains real.
 * The hook runs after the first matching query of each attempt, or of the first attempt only.
 * Returns the restore function and the number of writer attempts observed; transactions the
 * hook itself starts (a competing writer) pass through uncounted.
 */
function afterFirstQuery(
    delegateName: ObservedDelegate,
    method: "findUnique" | "findMany" | "create" | "updateMany",
    afterQuery: () => Promise<void>,
    options: Readonly<{ firstAttemptOnly?: boolean }> = {},
) {
    const original = db.$transaction;
    const attempts = { count: 0 };
    let hookRunning = false;
    db.$transaction = new Proxy(original, {
        apply(target, receiver, args: unknown[]) {
            const callback = args[0];
            if (typeof callback !== "function" || hookRunning) return Reflect.apply(target, receiver, args);
            return Reflect.apply(target, receiver, [async (tx: Tx) => {
                attempts.count += 1;
                let observed = options.firstAttemptOnly === true && attempts.count > 1;
                const delegate = new Proxy(tx[delegateName], {
                    get(owner, property, delegateReceiver) {
                        const member: unknown = Reflect.get(owner, property, delegateReceiver);
                        if (property !== method || typeof member !== "function") return member;
                        return (...queryArgs: unknown[]) => observeLazyPrismaQuery(Reflect.apply(member, owner, queryArgs),
                            () => ({ started() {}, settled() {} }), undefined, async consume => {
                                const value = await consume();
                                if (!observed) {
                                    observed = true;
                                    hookRunning = true;
                                    try { await afterQuery(); } finally { hookRunning = false; }
                                }
                                return value;
                            });
                    },
                });
                return await callback(new Proxy(tx, {
                    get(owner, property, proxyReceiver) {
                        return property === delegateName ? delegate : Reflect.get(owner, property, proxyReceiver);
                    },
                }));
            }, ...args.slice(1)]);
        },
    });
    return { restore: () => { db.$transaction = original; }, attempts };
}

/** Resolves once some PostgreSQL backend in this database waits on a lock, or when stopped. */
async function untilSomeBackendWaitsOnLock(stopped: () => boolean): Promise<"waiting" | "stopped"> {
    while (!stopped()) {
        const [{ waiting }] = await db.$queryRawUnsafe<Array<{ waiting: boolean }>>(
            "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock') AS waiting");
        if (waiting) return "waiting";
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    return "stopped";
}

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("Home settings Account publication", () => {
    let homeDir: string;
    let reachabilityEnv: NodeJS.ProcessEnv;
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Run with the disposable PostgreSQL DB-contract harness");
        }
        initDbPostgres();
        await db.$connect();
        process.env.HANDY_MASTER_SECRET ??= "home-settings-disposable-contract";
        await initEncrypt();
        homeDir = await mkdtemp(join(tmpdir(), "home-settings-publication-"));
        reachabilityEnv = { HAPPIER_DB_PROVIDER: "postgres", HAPPIER_HOME_DIR: homeDir,
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test", HAPPIER_CANONICAL_SERVER_URL: "https://home.example.test",
            HAPPIER_SERVER_IDENTITY_ID: `srv_${"a".repeat(32)}` };
    });
    afterAll(async () => { await db.$disconnect(); await rm(homeDir, { recursive: true, force: true }); });
    afterEach(async () => {
        await resetHomeIrohEndpointStateForTests();
        await db.homeAdministrationEvent.deleteMany({});
        await db.homeSettings.deleteMany({});
        await db.account.deleteMany({});
    });

    function composeIroh() {
        const continuityStore = createHomeConnectionDescriptorContinuityStoreForServer(reachabilityEnv);
        if (!continuityStore) throw new Error("Postgres descriptor continuity store missing");
        registerHomeIrohComposition({ env: reachabilityEnv, apiPort: 43123, continuityStore, native: null });
    }

    async function writeSettings(writer: "settings" | "iroh", actorAccountId: string) {
        if (writer === "iroh") return await setHomeIrohMode({ actorAccountId, mode: "disabled", settingsRevision: 0, env: reachabilityEnv });
        return await setHomeSettings({ actorAccountId,
            write: { expectedRevision: 0, values: { HAPPIER_HOME_DISPLAY_NAME: "Hot cursor Home" } } });
    }

    it.each(["settings", "iroh"] as const)("commits a %s write while another writer advances the owner Account cursor", async writer => {
        const owner = await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } });
        if (writer === "iroh") composeIroh();
        let running = true;
        let advances = 0;
        let nextAdvance: (() => void) | undefined;
        const { restore } = afterFirstQuery("account", "findMany", async () => {
            // Every settings attempt must cross a committed cursor advance after its first Account read.
            await new Promise<void>(resolve => { nextAdvance = resolve; });
        });
        const hotCursor = (async () => {
            while (running) {
                await inTx(async tx => {
                    await markAccountChanged(tx, { accountId: owner.id, kind: "account", entityId: "self" });
                });
                advances += 1;
                nextAdvance?.();
                nextAdvance = undefined;
            }
        })();
        try {
            const result = await writeSettings(writer, owner.id);
            expect(result.status).toBe("applied");
            expect((await db.homeSettings.findUniqueOrThrow({ where: { id: "home" } })).values)
                .toEqual(writer === "iroh" ? { HAPPIER_HOME_IROH_MODE: "disabled" } : { HAPPIER_HOME_DISPLAY_NAME: "Hot cursor Home" });
            expect(await db.homeAdministrationEvent.count()).toBe(1);
            expect(advances).toBeGreaterThan(0);
        } finally {
            running = false;
            restore();
            await hotCursor;
        }
    });

    async function withdraw(writer: "settings" | "iroh", actorAccountId: string, otherOwnerAccountId: string) {
        // The canonical competing authority writers: demotion for settings, suspension for Reach.
        if (writer === "settings") {
            const result = await inTx(tx => setHomeRoleInTx(tx, { actorAccountId: otherOwnerAccountId,
                targetAccountId: actorAccountId, homeRole: "admin", env: {}, emailDeliveryReady: false }));
            expect(result.status).toBe("ok");
        } else {
            const result = await inTx(tx => setAccountStatusInTx(tx, { actorAccountId: otherOwnerAccountId,
                targetAccountId: actorAccountId, status: "suspended", authority: "home_administration" }));
            expect(result.status).toBe("applied");
        }
    }

    it.each(["settings", "iroh"] as const)("refuses a %s write whose owner's authority is withdrawn before admission", async writer => {
        const actor = await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } });
        const otherOwner = await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } });
        if (writer === "iroh") composeIroh();
        let cursorAfterWithdrawal: readonly { id: string; seq: number }[] = [];
        // The writer's transaction has started and read its Account audience; the withdrawal
        // commits before the writer's single admission takes the cohort locks.
        const { restore } = afterFirstQuery("account", "findMany", async () => {
            await withdraw(writer, actor.id, otherOwner.id);
            cursorAfterWithdrawal = await db.account.findMany({ select: { id: true, seq: true }, orderBy: { id: "asc" } });
        }, { firstAttemptOnly: true });
        try {
            expect(await writeSettings(writer, actor.id)).toEqual({ status: "forbidden" });
            expect(await db.homeSettings.findUnique({ where: { id: "home" } })).toBeNull();
            expect(await db.homeAdministrationEvent.count({ where: { targetKind: "setting" } })).toBe(0);
            expect(await db.account.findMany({ select: { id: true, seq: true }, orderBy: { id: "asc" } })).toEqual(cursorAfterWithdrawal);
            if (writer === "iroh") expect(readHomeIrohEndpointLifecycleState().status).toBe("not-composed");
        } finally { restore(); }
    });

    it.each(["settings", "iroh"] as const)("applies a withdrawal that arrives during an admitted %s write after that write commits", async writer => {
        const actor = await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } });
        const otherOwner = await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } });
        if (writer === "iroh") composeIroh();
        let withdrawal: Promise<void> | undefined;
        const { restore } = afterFirstQuery("homeSettings", "create", async () => {
            // The real settings row is written under the writer's admission. The competing
            // authority writer must wait for this write instead of committing underneath it.
            withdrawal = withdraw(writer, actor.id, otherOwner.id);
            let settled = false;
            const outcome = await Promise.race([
                withdrawal.then(() => "committed" as const, () => "failed" as const),
                untilSomeBackendWaitsOnLock(() => settled),
            ]).finally(() => { settled = true; });
            expect(outcome).toBe("waiting");
        }, { firstAttemptOnly: true });
        try {
            expect((await writeSettings(writer, actor.id)).status).toBe("applied");
            await withdrawal;
            expect((await db.homeSettings.findUniqueOrThrow({ where: { id: "home" } })).values)
                .toEqual(writer === "iroh" ? { HAPPIER_HOME_IROH_MODE: "disabled" } : { HAPPIER_HOME_DISPLAY_NAME: "Hot cursor Home" });
            expect(await db.homeAdministrationEvent.count({ where: { targetKind: "setting" } })).toBe(1);
            expect(await db.homeAdministrationEvent.count({ where: { targetKind: "account", targetId: actor.id } })).toBe(1);
            expect(await db.account.findUniqueOrThrow({ where: { id: actor.id }, select: { homeRole: true, status: true } }))
                .toEqual(writer === "iroh" ? { homeRole: "owner", status: "suspended" } : { homeRole: "admin", status: "active" });
        } finally { restore(); }
    });

    it("wakes every Home administrator once from one admitted settings write", async () => {
        const owner = await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } });
        const admins = await Promise.all([1, 2].map(() => db.account.create({ data: { homeRole: "admin", encryptionMode: "plain" } })));
        const member = await db.account.create({ data: { homeRole: "member", encryptionMode: "plain" } });
        const before = new Map((await db.account.findMany({ select: { id: true, seq: true } })).map(row => [row.id, row.seq]));
        const { restore, attempts } = afterFirstQuery("homeSettings", "findUnique", async () => {});
        try {
            expect((await writeSettings("settings", owner.id)).status).toBe("applied");
            expect(attempts.count).toBe(1);
        } finally { restore(); }
        const after = new Map((await db.account.findMany({ select: { id: true, seq: true } })).map(row => [row.id, row.seq]));
        for (const id of [owner.id, ...admins.map(admin => admin.id)]) expect(after.get(id)).toBe(before.get(id)! + 1);
        expect(after.get(member.id)).toBe(before.get(member.id));
    });

    it("replays a settings write whose administrator audience grew before its admission locks, then wakes the new administrator", async () => {
        const owner = await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } });
        const otherOwner = await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } });
        const member = await db.account.create({ data: { homeRole: "member", encryptionMode: "plain" } });
        let promotedSeq = -1;
        const { restore, attempts } = afterFirstQuery("account", "findMany", async () => {
            // The first attempt read the audience; a promotion commits before its cohort locks.
            const promoted = await inTx(tx => setHomeRoleInTx(tx, { actorAccountId: otherOwner.id,
                targetAccountId: member.id, homeRole: "admin", env: {}, emailDeliveryReady: false }));
            expect(promoted.status).toBe("ok");
            promotedSeq = (await db.account.findUniqueOrThrow({ where: { id: member.id }, select: { seq: true } })).seq;
        }, { firstAttemptOnly: true });
        try {
            expect((await writeSettings("settings", owner.id)).status).toBe("applied");
            expect(attempts.count).toBe(2);
        } finally { restore(); }
        expect((await db.account.findUniqueOrThrow({ where: { id: member.id }, select: { seq: true } })).seq).toBe(promotedSeq + 1);
        expect(await db.homeAdministrationEvent.count({ where: { targetKind: "setting" } })).toBe(1);
    });

    it("waits behind the Session manager Home fence without a deadlock replay", async () => {
        const owner = await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } });
        expect((await setHomeSettings({ actorAccountId: owner.id,
            write: { expectedRevision: 0, values: { HAPPIER_HOME_DISPLAY_NAME: "Fenced Home" } } })).status).toBe("applied");
        let fenced!: () => void;
        const fenceHeld = new Promise<void>(resolve => { fenced = resolve; });
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        let managerAttempts = 0;
        // The canonical HomeSettings → Account writer: Home fence first, then the owner's cursor.
        const manager = inTx(async tx => {
            managerAttempts += 1;
            await acquireSessionManagerHomeFenceInTx(tx);
            fenced();
            await gate;
            await markAccountChanged(tx, { accountId: owner.id, kind: "account", entityId: "self" });
        });
        await fenceHeld;
        const { restore, attempts } = afterFirstQuery("homeSettings", "findUnique", async () => {});
        try {
            const settings = setHomeSettings({ actorAccountId: owner.id,
                write: { expectedRevision: 1, values: { HAPPIER_HOME_DISPLAY_NAME: "After the fence" } } });
            expect(await untilSomeBackendWaitsOnLock(() => false)).toBe("waiting");
            release();
            await manager;
            expect((await settings).status).toBe("applied");
            expect(attempts.count).toBe(1);
            expect(managerAttempts).toBe(1);
        } finally { release(); restore(); }
    });

    it.each(["settings", "iroh"] as const)("keeps a concurrent %s write under the same revision compare-and-set", async writer => {
        const owner = await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } });
        if (writer === "iroh") composeIroh();
        const results = await Promise.all([
            writeSettings(writer, owner.id),
            setHomeSettings({ actorAccountId: owner.id, write: { expectedRevision: 0,
                values: { METRICS_PORT: 9191 } } }),
        ]);
        expect(results.map(result => result.status).sort()).toEqual(["applied", "revision_conflict"]);
        const record = await db.homeSettings.findUniqueOrThrow({ where: { id: "home" } });
        expect(record.revision).toBe(1);
        expect(record.values).toEqual(results[0].status === "applied"
            ? writer === "iroh" ? { HAPPIER_HOME_IROH_MODE: "disabled" } : { HAPPIER_HOME_DISPLAY_NAME: "Hot cursor Home" }
            : { METRICS_PORT: 9191 });
        expect(await db.homeAdministrationEvent.count()).toBe(1);
    });
});
