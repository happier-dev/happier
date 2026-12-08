import { afterAll, beforeAll, expect, it } from "vitest";

import {
    readSavedSecretAudienceRecipientEnvelopeCensusInTx,
    readTeamResourceRecipientAccountsInTx,
} from "@/app/encryption/savedSecretRecipientEnvelopeCensus";
import { createDbMaintenanceClient, onDbClientQuery, type PrismaClientType } from "@/storage/prisma";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

const postgres = process.env.HAPPIER_DB_PROVIDER === "postgres";
let client: PrismaClientType;
let sqlite: LightSqliteHarness | undefined;
const reads: string[] = [];

beforeAll(async () => {
    if (postgres) {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Run only through the disposable PostgreSQL DB-contract harness");
        }
    } else {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: "happier-recipient-audience-", initAuth: false });
    }
    client = await createDbMaintenanceClient(postgres ? "postgres" : "sqlite", undefined, {
        log: [{ emit: "event", level: "query" }],
    });
    onDbClientQuery(client, ({ query }) => {
        if (/^SELECT\b/i.test(query)) reads.push(query);
    });
}, 180_000);

afterAll(async () => {
    await client?.$disconnect();
    await sqlite?.close();
});

it("reads the complete active Team audience without binding a parameter per member", async () => {
    const audience = Array.from({ length: 1_001 }, (_, index) => `audience-member-${index}`);
    const excluded = ["audience-guest", "audience-foreign", "audience-suspended"];
    await client.account.createMany({ data: [...audience, ...excluded].map(id => ({
        id, encryptionMode: "plain",
    })) });
    const team = await client.team.create({ data: { name: "Team audience" } });
    const foreign = await client.team.create({ data: { name: "Foreign audience" } });
    await client.teamMembership.createMany({ data: [
        ...audience.map(accountId => ({ accountId, teamId: team.id, role: "member" as const })),
        { accountId: excluded[0]!, teamId: team.id, role: "guest" },
        { accountId: excluded[1]!, teamId: foreign.id, role: "member" },
        { accountId: excluded[2]!, teamId: team.id, role: "member", status: "suspended" },
    ] });

    reads.length = 0;
    const census = await client.$transaction(tx =>
        readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, { teamIds: [team.id] }));
    expect(new Set(census.recipientAccountIds)).toEqual(new Set(audience));
    expect(new Set(census.recipients.map(row => row.account.accountId))).toEqual(new Set(audience));
    expect(reads).toHaveLength(1);
    expect(reads[0]?.match(/\?|\$\d+/g)?.length).toBeLessThan(10);

    reads.length = 0;
    const batch = await client.$transaction(tx =>
        readTeamResourceRecipientAccountsInTx(tx, [team.id, foreign.id], [audience[0]!, excluded[0]!]));
    expect(new Set(batch.memberIdsByTeam.get(team.id))).toEqual(new Set(audience));
    expect(batch.memberIdsByTeam.get(foreign.id)).toEqual([excluded[1]]);
    expect(new Set(batch.accountsById.keys())).toEqual(new Set([...audience, ...excluded.slice(0, 2)]));
    expect(reads.length).toBeLessThanOrEqual(3);
    for (const sql of reads) expect(sql.match(/\?|\$\d+/g)?.length).toBeLessThan(10);
});
