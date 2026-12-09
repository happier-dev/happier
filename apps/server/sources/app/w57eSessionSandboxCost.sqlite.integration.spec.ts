import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { settleErasedHostedSandboxLeasesInTx } from "@/app/sandboxes/sandboxLedger";
import { listActivelyFollowingAccountIdsBySessionInTx, resolveSessionFollowFactsForAccountsInTx } from "@/app/session/personal/followFacts";
import { applySessionArchiveTransitionToFollowsInTx } from "@/app/session/follow/lifecycle";
import { findActiveSessionOrganizationFoldersById } from "@/app/session/organization/folderIdentity";
import { readSessionMetadataOwnerAccountModes } from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { readInheritedQuietPendingContextInTx } from "@/app/session/pending/retainedPendingContext";
import { resolveSessionHostReferencesForAuthenticationInTx } from "@/app/session/pluginCollectionHostReferenceAdapter";
import { backgroundDeliveryAuthentication } from "@/app/session/access/sessionAccessAuthentication";

type ObservedSql = Readonly<{ query: string; bindCount: number }>;

async function withObservedSqliteClient<T>(run: (
    client: Awaited<ReturnType<typeof createDbMaintenanceClient>>,
    observed: ObservedSql[],
) => Promise<T>): Promise<T> {
    const observed: ObservedSql[] = [];
    const client = await createDbMaintenanceClient("sqlite", undefined, {
        log: [{ emit: "event", level: "query" }],
    });
    onDbClientQuery(client, (event) => {
        if (!/^\s*(?:SELECT|UPDATE)\b/i.test(event.query)) return;
        let bindCount = 0;
        try {
            const parsed = JSON.parse(event.params);
            if (Array.isArray(parsed)) bindCount = parsed.length;
        } catch {
            bindCount = (event.query.match(/\?/g) ?? []).length;
        }
        observed.push({ query: event.query, bindCount });
    });
    await client.$connect();
    try {
        return await run(client, observed);
    } finally {
        await client.$disconnect();
    }
}

describe("W57-E Session & Sandbox Server Cost & P2029 Contracts (real SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w57e-server-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 180_000);

    beforeEach(async () => {
        harness.resetEnv();
        await db.hostedSandboxLease.deleteMany();
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("1. batches ManagedMachine lookups in settleErasedHostedSandboxLeasesInTx instead of N+1 per lease", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const leaseCount = 25;
        const now = new Date("2026-06-01T00:00:00Z");
        await db.hostedSandboxLease.createMany({
            data: Array.from({ length: leaseCount }, (_, i) => ({
                accountId: account.id,
                managedMachineId: `mm-w57e-${i}-${randomUUID()}`,
                provider: "fly",
                resourceTier: "large_4vcpu_8gb",
                reservedCredits: 1000,
                includedReservedCredits: 1000,
                settledCredits: 0,
                fenceToken: randomUUID(),
                status: "hibernated",
                createdAt: now,
                expiresAt: new Date(now.getTime() + 3600_000),
            })),
        });

        await withObservedSqliteClient(async (client, observed) => {
            const allDone = await settleErasedHostedSandboxLeasesInTx(client as never, account.id, now);
            expect(allDone).toBe(false);
            const managedMachineSelects = observed.filter((q) => /ManagedMachine/i.test(q.query));
            // Must batch into 1 findMany query, never 25 per-lease findUnique queries.
            expect(managedMachineSelects.length).toBeLessThanOrEqual(2);
            expect(Math.max(0, ...observed.map((q) => q.bindCount))).toBeLessThan(999);
        });
    });

    it("2. chunks >999 IDs without P2029 in followFacts, folderIdentity, metadataOwnerModes, retainedPendingContext, hostReferences, and follow lifecycle", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({
            data: {
                tag: `w57e-${randomUUID()}`,
                accountId: account.id,
                metadata: "{}",
                encryptionMode: "plain",
            },
        });
        const largeIds = Array.from({ length: 1_100 }, (_, i) => `id-w57e-${i}-${randomUUID().slice(0, 8)}`);

        await withObservedSqliteClient(async (client, observed) => {
            const bySession = await listActivelyFollowingAccountIdsBySessionInTx(client as never, {
                sessionIds: [session.id, ...largeIds],
            });
            expect(bySession.size).toBe(0);

            const facts = await resolveSessionFollowFactsForAccountsInTx(client as never, {
                sessionId: session.id,
                accountIds: [account.id, ...largeIds],
            });
            expect(facts.size).toBe(1_101);

            const folders = await findActiveSessionOrganizationFoldersById({
                tx: client as never,
                accountId: account.id,
                folderIds: largeIds,
            });
            expect(folders).toEqual([]);

            const retained = await readInheritedQuietPendingContextInTx(client as never, session.id, largeIds);
            expect(retained).toEqual([]);

            const refs = await resolveSessionHostReferencesForAuthenticationInTx({
                tx: client as never,
                accountId: account.id,
                targetIds: largeIds,
                authentication: backgroundDeliveryAuthentication(),
            });
            expect(refs.size).toBe(1_100);

            // Seed 1,050 follower accounts to test readSessionMetadataOwnerAccountModes & archive restore lifecycle
            const followerAccounts = Array.from({ length: 1_050 }, () => ({
                id: randomUUID(),
                encryptionMode: "plain",
            }));
            await client.account.createMany({ data: followerAccounts });
            const ownerModes = await readSessionMetadataOwnerAccountModes(
                client as never,
                followerAccounts.map((a) => a.id),
            );
            expect(ownerModes.size).toBe(1_050);

            await client.accountSessionFollow.createMany({
                data: followerAccounts.map((a) => ({
                    accountId: a.id,
                    sessionId: session.id,
                    following: true,
                    includeInVoice: true,
                    hasPersistentFollow: true,
                })),
            });
            await applySessionArchiveTransitionToFollowsInTx({
                tx: client as never,
                sessionId: session.id,
                wasArchived: true,
                isArchived: false,
            });

            expect(Math.max(0, ...observed.map((q) => q.bindCount))).toBeLessThan(999);
        });
    });
});
