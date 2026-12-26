import { AsyncLocalStorage } from "node:async_hooks";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import {
    readSavedSecretAudienceRecipientEnvelopeCensusInTx,
    readTeamResourceRecipientAccountsInTx,
} from "@/app/encryption/savedSecretRecipientEnvelopeCensus";
import { SERVER_IDENTITY_ENV_KEY } from "@/app/serverIdentity/serverIdentity";
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { db, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { recordDriverStatements } from "@/testkit/driverStatements";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

const postgres = process.env.HAPPIER_DB_PROVIDER === "postgres";
let sqlite: LightSqliteHarness | undefined;
const reads: string[] = [];
// Only the counted transaction's own reads: background work of the database client reads too.
const counted = new AsyncLocalStorage<true>();
function observeRead(query: string) {
    if (counted.getStore() && /^\s*SELECT\b/i.test(query)) reads.push(query);
}

beforeAll(async () => {
    if (postgres) {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Run only through the disposable PostgreSQL DB-contract harness");
        }
        initDbPostgres({ onDriverStatement: recordDriverStatements(({ query }) => observeRead(query)) });
        await db.$connect();
    } else {
        sqlite = await createLightSqliteHarness({
            tempDirPrefix: "happier-recipient-audience-", initAuth: false, onSqliteStatementAttempt: observeRead,
        });
    }
    vi.stubEnv(SERVER_IDENTITY_ENV_KEY, "srv_team_recipient_audience");
}, 180_000);

afterAll(async () => {
    try {
        if (sqlite) await sqlite.close();
        else await shutdownDbClient();
    } finally {
        vi.unstubAllEnvs();
    }
});

it("reads the complete active Team audience without binding a parameter per member", async () => {
    const retained = await createEnrolledE2eeFixtureAccount();
    await db.account.update({ where: { id: retained.id }, data: { encryptionMode: "plain" } });
    const keylessMembers = Array.from({ length: 1_000 }, (_, index) => `audience-member-${index}`);
    const audience = [...keylessMembers, retained.id];
    const excluded = ["audience-guest", "audience-foreign", "audience-suspended"];
    await db.account.createMany({ data: [...keylessMembers, ...excluded].map(id => ({
        id, encryptionMode: "plain",
    })) });
    const team = await db.team.create({ data: { name: "Team audience" } });
    const foreign = await db.team.create({ data: { name: "Foreign audience" } });
    await db.teamMembership.createMany({ data: [
        ...audience.map(accountId => ({ accountId, teamId: team.id, role: "member" as const })),
        { accountId: excluded[0]!, teamId: team.id, role: "guest" },
        { accountId: excluded[1]!, teamId: foreign.id, role: "member" },
        { accountId: excluded[2]!, teamId: team.id, role: "member", status: "suspended" },
    ] });

    reads.length = 0;
    const census = await counted.run(true, () => db.$transaction(tx =>
        readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, { teamIds: [team.id] })));
    expect(new Set(census.recipientAccountIds)).toEqual(new Set(audience));
    expect(new Set(census.recipients.map(row => row.account.accountId))).toEqual(new Set(audience));
    const retainedRecipient = census.recipients.find(row => row.account.accountId === retained.id);
    expect(retainedRecipient?.readiness).toEqual({ status: "unavailable", reason: "plain_account" });
    expect(retainedRecipient?.signedXWingRecipient).toBeUndefined();
    const selectShapes = reads.map(sql => ({
        table: sql.match(/\bFROM\s+([^\s(]+)/i)?.[1],
        bindings: sql.match(/\?|\$\d+/g)?.length ?? 0,
    }));
    expect(reads, JSON.stringify(selectShapes)).toHaveLength(1);
    expect(reads[0]?.match(/\?|\$\d+/g)?.length).toBeLessThan(10);

    reads.length = 0;
    const batch = await counted.run(true, () => db.$transaction(tx =>
        readTeamResourceRecipientAccountsInTx(tx, [team.id, foreign.id], [audience[0]!, excluded[0]!])));
    expect(new Set(batch.memberIdsByTeam.get(team.id))).toEqual(new Set(audience));
    expect(batch.memberIdsByTeam.get(foreign.id)).toEqual([excluded[1]]);
    expect(new Set(batch.accountsById.keys())).toEqual(new Set([...audience, ...excluded.slice(0, 2)]));
    expect(reads.length).toBeLessThanOrEqual(3);
    for (const sql of reads) expect(sql.match(/\?|\$\d+/g)?.length).toBeLessThan(10);
});

it("keeps the qualified census read count fixed from two to twenty enrollment-pending Team members", async () => {
    const team = await db.team.create({ data: { name: "Enrollment census batching" } });
    const ready = await createEnrolledE2eeFixtureAccount();
    const inconsistent = await db.account.create({ data: { encryptionMode: "e2ee" } });
    await db.teamMembership.createMany({
        data: [ready, inconsistent].map(({ id }) => ({ teamId: team.id, accountId: id, role: "member" as const })),
    });
    const accounts = Array.from({ length: 20 }, (_, index) => ({
        id: `pending-census-${index}`, encryptionMode: "e2ee",
        ...createSignedAccountContentBinding(),
    }));
    await db.account.createMany({ data: accounts });
    async function addMembers(rows: typeof accounts) {
        await db.teamMembership.createMany({
            data: rows.map(({ id }) => ({ teamId: team.id, accountId: id, role: "member" as const })),
        });
    }
    await addMembers(accounts.slice(0, 2));
    async function observeCensus(size: number) {
        reads.length = 0;
        const census = await counted.run(true, () => db.$transaction(tx =>
            readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, { teamIds: [team.id] })));
        // By table, so that a further read says what it asked for.
        const statements = reads.map(sql => sql.match(/\bFROM\s+([^\s(]+)/i)?.[1] ?? sql);
        const byId = new Map(census.recipients.map(row => [row.account.accountId, row]));
        const pending = accounts.slice(0, size);
        expect(new Set(byId.keys())).toEqual(new Set([ready.id, inconsistent.id, ...pending.map(({ id }) => id)]));
        expect(byId.get(ready.id)).toMatchObject({
            readiness: { status: "available" },
            signedXWingRecipient: { binding: { accountId: ready.id } },
        });
        expect(byId.get(inconsistent.id)?.readiness).toEqual({ status: "unavailable", reason: "encryption_inconsistent" });
        expect(pending.map(({ id }) => byId.get(id)?.readiness)).toEqual(
            pending.map(() => ({ status: "unavailable", reason: "encryption_setup_required" })),
        );
        return statements;
    }
    const two = await observeCensus(2);
    await addMembers(accounts.slice(2));
    const twenty = await observeCensus(20);
    expect(twenty).toEqual(two);
    expect(two, JSON.stringify(two)).toHaveLength(2);
});
