import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db, initDbPostgres } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { mutateConnectedServiceCredential, mutateConnectedServiceCredentialHealth } from "./mutation";

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("PostgreSQL credential write contention", () => {
    beforeAll(async () => {
        if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL for DB contract test");
        initDbPostgres();
        await db.$connect();
    });
    afterEach(() => { vi.unstubAllEnvs(); });
    afterAll(async () => { await db.$disconnect(); });

    const where = (accountId: string) => ({
        accountId_vendor_profileId: { accountId, vendor: "claude-subscription", profileId: "work" },
    });

    function save(accountId: string, token: string, extra: { expectedCredentialRevision?: string | null; refreshLeaseOwnerId?: string } = {}) {
        return mutateConnectedServiceCredential({
            accountId,
            serviceId: "claude-subscription",
            profileId: "work",
            token: new Uint8Array(Buffer.from(token)),
            metadata: { v: 2, format: "account_scoped_v1", kind: "oauth", providerEmail: null, providerAccountId: "acct" },
            expiresAt: null,
            storageMode: "sealed",
            incomingIdentity: { providerEmail: null, providerAccountId: "acct" },
            allowProviderIdentityChange: false,
            ...extra,
        });
    }

    async function setup() {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const first = await save(account.id, "first");
        if (first.status !== "written") throw new Error(`fixture: ${first.status}`);
        return { accountId: account.id, revision: first.credentialRevision };
    }

    const storedToken = async (accountId: string) =>
        Buffer.from((await db.serviceAccountToken.findUniqueOrThrow({ where: where(accountId) })).token).toString();

    /** Run `write` while another transaction has bumped Account.seq and not committed yet. */
    async function whileAccountIsBusy<T>(accountId: string, write: () => Promise<T>): Promise<T> {
        let release!: () => void;
        let bumped!: () => void;
        const released = new Promise<void>((resolve) => { release = resolve; });
        const holding = new Promise<void>((resolve) => { bumped = resolve; });
        const holder = inTx(async (tx) => {
            await tx.account.update({ where: { id: accountId }, data: { seq: { increment: 1 } } });
            bumped();
            await released;
        });
        await holding;
        const pending = write();
        pending.catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 300));
        release();
        await holder;
        return await pending;
    }

    it("stores a rotated credential without a retry while the account cursor moves", async () => {
        vi.stubEnv("HAPPIER_DB_TX_MAX_RETRIES", "0");
        const { accountId, revision } = await setup();
        await expect(whileAccountIsBusy(accountId, () => save(accountId, "rotated", { expectedCredentialRevision: revision })))
            .resolves.toMatchObject({ status: "written" });
        expect(await storedToken(accountId)).toBe("rotated");
    });

    it("stores credential health without a retry while the account cursor moves", async () => {
        vi.stubEnv("HAPPIER_DB_TX_MAX_RETRIES", "0");
        const { accountId, revision } = await setup();
        await expect(whileAccountIsBusy(accountId, () => mutateConnectedServiceCredentialHealth({
            accountId,
            serviceId: "claude-subscription",
            profileId: "work",
            expectedCredentialRevision: revision,
            health: { v: 1, status: "connected", reconnectRequired: false },
        }))).resolves.toMatchObject({ status: "written" });
    });

    it("lets exactly one of many writers replace the same revision", async () => {
        const { accountId, revision } = await setup();
        const results = await Promise.all(Array.from({ length: 8 }, (_, index) =>
            save(accountId, `writer-${index}`, { expectedCredentialRevision: revision })));
        const winners = results.flatMap((result, index) => result.status === "written" ? [index] : []);
        expect(winners).toHaveLength(1);
        expect(results.filter((result) => result.status === "superseded")).toHaveLength(7);
        expect(await storedToken(accountId)).toBe(`writer-${winners[0]}`);
    });

    it("creates a missing credential once when several writers expect no row", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const results = await Promise.all([1, 2, 3, 4].map((n) => save(account.id, `new-${n}`, { expectedCredentialRevision: null })));
        expect(results.filter((result) => result.status === "written")).toHaveLength(1);
    });

    it("rejects a refresh result whose lease moves to another owner during the write", async () => {
        const { accountId, revision } = await setup();
        const inOneMinute = new Date(Date.now() + 60_000);
        await db.serviceAccountToken.update({
            where: where(accountId),
            data: { refreshLeaseOwnerMachineId: "daemon-a", refreshLeaseExpiresAt: inOneMinute },
        });
        let write!: ReturnType<typeof save>;
        await db.$transaction(async (tx) => {
            await tx.serviceAccountToken.update({ where: where(accountId), data: { refreshLeaseOwnerMachineId: "daemon-b" } });
            write = save(accountId, "late", { expectedCredentialRevision: revision, refreshLeaseOwnerId: "daemon-a" });
            write.catch(() => {});
            await new Promise((resolve) => setTimeout(resolve, 300));
        });
        await expect(write).resolves.toMatchObject({ status: "superseded", reason: "refresh_lease_lost" });
        expect(await storedToken(accountId)).toBe("first");
    });
});
