import { randomUUID } from "node:crypto";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { normalizeVerifiedEmail } from "../../../../packages/protocol/src/auth/verifiedEmail";
import { splitMigrationStatements } from "../../sources/migrations/missingMigrationReconciliation";
import { createDbMaintenanceClient, type PrismaClientType } from "../../sources/storage/prisma";
import { readTransactionDatabaseTime } from "../../sources/storage/transactionDatabaseTime";
import released from "../migrationsConsistency.released.json";
import { runPrismaMigrateCli } from "../prismaMigrateCli";

// Only a dedicated test server may receive this database, never DATABASE_URL.
const databaseUrl = process.env.HAPPIER_TEST_MYSQL_DATABASE_URL?.trim();
const serverRoot = join(import.meta.dirname, "../..");
const mysqlRoot = join(serverRoot, "prisma/mysql");

/** One released MySQL Home, upgraded once; each case owns its rows. */
describe.skipIf(!databaseUrl)("released MySQL Home upgrade", () => {
    const firstName = "a".repeat(191);
    const lastName = "b".repeat(191);
    const trimWhitespace = "\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
    const edgeFirst = `${trimWhitespace}Ada${trimWhitespace}`;
    const edgeLast = "\u0085\u200bLovelace\u200b\u0085";
    const databaseName = `released_upgrade_${randomUUID().replaceAll("-", "")}`;
    let admin: PrismaClientType;
    let db: PrismaClientType;
    let stage: string;
    let deployCurrent: () => Promise<unknown>;
    let accessKeys: Record<string, unknown>[];

    beforeAll(async () => {
        const isolatedUrl = new URL(databaseUrl!);
        isolatedUrl.pathname = `/${databaseName}`;
        admin = await createDbMaintenanceClient("mysql", databaseUrl);
        db = await createDbMaintenanceClient("mysql", isolatedUrl.toString());
        stage = await mkdtemp(join(tmpdir(), "happier-released-mysql-"));
        const deploy = (schemaPath: string) => runPrismaMigrateCli({
            serverRoot, schemaPath, args: ["deploy"], env: { ...process.env, DATABASE_URL: isolatedUrl.toString() }, quiet: true,
        });
        deployCurrent = () => deploy(join(mysqlRoot, "schema.prisma"));
        const execute = async (sql: string) => {
            for (const statement of splitMigrationStatements(sql)) await db.$executeRawUnsafe(statement);
        };
        await admin.$executeRawUnsafe(`CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
        await cp(join(mysqlRoot, "schema.prisma"), join(stage, "schema.prisma"));
        for (const name of ["migration_lock.toml", ...Object.keys(released.providers.mysql)]) {
            await cp(join(mysqlRoot, "migrations", name), join(stage, "migrations", name), { recursive: true });
        }
        await deploy(join(stage, "schema.prisma"));
        await db.$executeRawUnsafe(
            "INSERT INTO `Account` (`id`,`publicKey`,`firstName`,`lastName`,`updatedAt`) VALUES ('long','long',?,?,CURRENT_TIMESTAMP(3)),('trim','trim',?,?,CURRENT_TIMESTAMP(3)),('blank','blank',?,?,CURRENT_TIMESTAMP(3)),('edge','edge',?,?,CURRENT_TIMESTAMP(3))",
            firstName, lastName, "\tAda\n", "\u00a0Lovelace\u00a0", "\t \n", "\u00a0", edgeFirst, edgeLast,
        );
        await execute(`
            INSERT INTO Account (id, publicKey, updatedAt) VALUES
                ('owner', 'owner', CURRENT_TIMESTAMP), ('recipient', 'recipient', CURRENT_TIMESTAMP);
            INSERT INTO Session (id, accountId, tag, metadata, dataEncryptionKey, updatedAt) VALUES
                ('archived', 'owner', 'archived', '{}', X'00ff0080', CURRENT_TIMESTAMP),
                ('legacy-null', 'owner', 'legacy-null', '{}', NULL, CURRENT_TIMESTAMP),
                ('empty', 'owner', 'empty', '{}', X'', CURRENT_TIMESTAMP);
            INSERT INTO SessionShare (id, sessionId, sharedByUserId, sharedWithUserId, encryptedDataKey, updatedAt) VALUES
                ('owner-share', 'archived', 'owner', 'owner', X'00ff0080', CURRENT_TIMESTAMP),
                ('recipient-share', 'archived', 'owner', 'recipient', X'ff00010280', CURRENT_TIMESTAMP);
            INSERT INTO PublicSessionShare (id, sessionId, createdByUserId, tokenHash, encryptedDataKey, updatedAt)
                VALUES ('link', 'archived', 'owner', X'dead', X'deadbeef', CURRENT_TIMESTAMP);
        `);
        await execute(`
            INSERT INTO Account (id,publicKey,updatedAt) VALUES ('alice','alice',CURRENT_TIMESTAMP(3)),('bob','bob',CURRENT_TIMESTAMP(3));
            INSERT INTO Machine (id,accountId,metadata,updatedAt) VALUES ('alice-machine','alice','{}',CURRENT_TIMESTAMP(3));
            INSERT INTO Session (id,accountId,tag,metadata,updatedAt) VALUES ('alice-session','alice','alice-session','{}',CURRENT_TIMESTAMP(3)),('bob-session','bob','bob-session','{}',CURRENT_TIMESTAMP(3));
            INSERT INTO AccessKey (id,accountId,machineId,sessionId,data,dataVersion,createdAt,updatedAt) VALUES ('old-key','alice','alice-machine','alice-session','opaque-predecessor',7,'2026-01-01 12:00:00','2026-01-02 12:00:00');
        `);
        await db.$executeRawUnsafe("INSERT INTO `Account` (`id`,`publicKey`,`updatedAt`) VALUES ('active','active',CURRENT_TIMESTAMP(3)),('retired','retired',CURRENT_TIMESTAMP(3)),('expired','expired',CURRENT_TIMESTAMP(3)),('lookalike','lookalike',CURRENT_TIMESTAMP(3))");
        await db.$executeRawUnsafe("INSERT INTO `RepeatKey` (`key`,`value`,`expiresAt`) VALUES ('auth_disabled_retired','retired','2100-01-01'),('auth_disabled_expired','expired','2000-01-01'),('authXdisabledXlookalike','unrelated','2100-01-01'),('AUTH_DISABLED_active','unrelated','2100-01-01')");
        await db.$executeRawUnsafe("INSERT INTO `Account` (`id`,`publicKey`,`updatedAt`) VALUES ('one','one',CURRENT_TIMESTAMP(3)), ('two','two',CURRENT_TIMESTAMP(3)), ('three','three',CURRENT_TIMESTAMP(3)), ('four','four',CURRENT_TIMESTAMP(3))");
        await db.$executeRawUnsafe("INSERT INTO `AccountIdentity` (`id`,`accountId`,`provider`,`providerUserId`,`updatedAt`) VALUES ('external','one','github','preserved-subject',CURRENT_TIMESTAMP(3))");
        accessKeys = await db.$queryRawUnsafe<Record<string, unknown>[]>("SELECT * FROM AccessKey");
        await deployCurrent();
    }, 600_000);

    afterAll(async () => {
        await db?.$disconnect();
        await admin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${databaseName}\``);
        await admin?.$disconnect();
        if (stage) await rm(stage, { recursive: true, force: true });
    }, 120_000);

    it("has nothing left to apply", async () => {
        const readLedger = () => db.$queryRawUnsafe("SELECT migration_name,checksum FROM _prisma_migrations ORDER BY migration_name");
        const ledger = await readLedger();
        await deployCurrent();
        expect(await readLedger()).toEqual(ledger);
    });

    it("keeps profile names and joins them beyond the old part width", async () => {
        expect(await db.$queryRawUnsafe("SELECT `id`,`firstName`,`lastName`,`name` FROM `Account` WHERE `id` IN ('blank','edge','long','trim') ORDER BY `id`"))
            .toEqual([
                { id: "blank", firstName: "\t \n", lastName: "\u00a0", name: null },
                { id: "edge", firstName: edgeFirst, lastName: edgeLast, name: `${edgeFirst.trim()} ${edgeLast.trim()}` },
                { id: "long", firstName, lastName, name: `${firstName} ${lastName}` },
                { id: "trim", firstName: "\tAda\n", lastName: "\u00a0Lovelace\u00a0", name: "Ada Lovelace" },
            ]);
    });

    it("keeps owner and recipient Session keys and isolates the public-link key", async () => {
        expect(await db.$queryRawUnsafe(`SELECT sessionId, recipientAccountId, LOWER(HEX(encryptedDataKey)) AS bytes FROM SessionDataKeyEnvelope ORDER BY sessionId, recipientAccountId`)).toEqual([
            { sessionId: 'archived', recipientAccountId: 'owner', bytes: '00ff0080' },
            { sessionId: 'archived', recipientAccountId: 'recipient', bytes: 'ff00010280' },
            { sessionId: 'empty', recipientAccountId: 'owner', bytes: '' },
        ]);
        expect(await db.$queryRawUnsafe(`SELECT LOWER(HEX(encryptedDataKey)) AS bytes FROM PublicSessionShare`)).toEqual([{ bytes: 'deadbeef' }]);
        await expect(db.$executeRawUnsafe(`INSERT INTO SessionDataKeyEnvelope VALUES ('archived', 'recipient', X'01')`)).rejects.toThrow();
        await db.$executeRawUnsafe(`DELETE FROM SessionShare WHERE sharedWithUserId = 'recipient'`);
        await db.$executeRawUnsafe(`DELETE FROM Account WHERE id = 'recipient'`);
        expect(await db.$queryRawUnsafe(`SELECT recipientAccountId FROM SessionDataKeyEnvelope WHERE sessionId = 'archived'`)).toEqual([{ recipientAccountId: 'owner' }]);
        await db.$executeRawUnsafe(`DELETE FROM Session WHERE id = 'archived'`);
        expect(await db.$queryRawUnsafe(`SELECT sessionId FROM SessionDataKeyEnvelope`)).toEqual([{ sessionId: 'empty' }]);
    });

    it("keeps access keys and lets another Account hold one for the same Machine", async () => {
        expect(await db.$queryRawUnsafe("SELECT * FROM AccessKey")).toEqual(accessKeys.map(row => ({ ...row, machineEnvelope: null })));
        const insert = (id: string, accountId = "bob", machineId = "alice-machine", sessionId = "bob-session") => db.$executeRaw`
            INSERT INTO AccessKey (id,accountId,machineId,sessionId,data,dataVersion,updatedAt)
            VALUES (${id},${accountId},${machineId},${sessionId},'opaque-requester',9,CURRENT_TIMESTAMP(3))`;
        await insert("new-key");
        expect(await db.$queryRawUnsafe("SELECT accountId,machineId,sessionId,dataVersion FROM AccessKey WHERE id='new-key'"))
            .toEqual([{ accountId: "bob", machineId: "alice-machine", sessionId: "bob-session", dataVersion: 9 }]);
        await expect(insert("duplicate")).rejects.toThrow();
        await expect(insert("missing-account", "missing")).rejects.toThrow();
        await expect(insert("missing-machine", "bob", "missing")).rejects.toThrow();
        await expect(insert("missing-session", "bob", "alice-machine", "missing")).rejects.toThrow();
        await expect(db.$executeRawUnsafe("DELETE FROM Machine WHERE id='alice-machine'")).rejects.toThrow();
        await expect(db.$executeRawUnsafe("DELETE FROM Session WHERE id='bob-session'")).rejects.toThrow();
        await db.$executeRawUnsafe("DELETE FROM AccessKey WHERE machineId='alice-machine'");
        expect(await db.$queryRawUnsafe("SELECT id FROM Session WHERE accountId IN ('alice','bob') ORDER BY id"))
            .toEqual([{ id: "alice-session" }, { id: "bob-session" }]);
    });

    it("keeps disabled Accounts disabled, and scopes Teams and Groups", async () => {
        try {
            expect(await db.$queryRawUnsafe("SELECT `id`,`homeRole`,`status` FROM `Account` WHERE `id` IN ('active','expired','lookalike','retired') ORDER BY `id`")).toEqual([
                { id: "active", homeRole: "member", status: "active" },
                { id: "expired", homeRole: "member", status: "active" },
                { id: "lookalike", homeRole: "member", status: "active" },
                { id: "retired", homeRole: "member", status: "disabled" },
            ]);
            expect(await db.$queryRawUnsafe("SELECT `key` FROM `RepeatKey` ORDER BY BINARY `key`")).toEqual([{ key: "AUTH_DISABLED_active" }, { key: "authXdisabledXlookalike" }]);
            await db.$executeRawUnsafe("INSERT INTO `Team` (`id`,`name`,`updatedAt`) VALUES ('a','Same',CURRENT_TIMESTAMP(3)),('b','Same',CURRENT_TIMESTAMP(3))");
            await db.$executeRawUnsafe("INSERT INTO `TeamMembership` (`id`,`teamId`,`accountId`,`role`) VALUES ('ma','a','active','owner'),('mb','b','expired','guest')");
            await db.$executeRawUnsafe("INSERT INTO `TeamGroup` (`id`,`teamId`,`name`,`updatedAt`) VALUES ('design','a','Design',CURRENT_TIMESTAMP(3))");
            await expect(db.$executeRawUnsafe("INSERT INTO `TeamGroupMembership` (`teamId`,`teamGroupId`,`teamMembershipId`) VALUES ('a','design','mb')")).rejects.toThrow();
            await expect(db.$executeRawUnsafe("INSERT INTO `TeamExternalGroupBinding` (`id`,`teamId`,`teamGroupId`,`externalGroupId`,`bindingMode`) VALUES ('none','a','design','external','native_target')")).rejects.toThrow();
            await db.$executeRawUnsafe("INSERT INTO `TeamGroupMembership` (`teamId`,`teamGroupId`,`teamMembershipId`,`nativeContribution`) VALUES ('a','design','ma',true)");
            vi.stubEnv("HAPPIER_DB_PROVIDER", "mysql");
            vi.useFakeTimers({ toFake: ["Date"] });
            vi.setSystemTime(new Date("2100-01-01T00:00:00Z"));
            await db.$transaction(async (tx) => {
                const time = await readTransactionDatabaseTime(tx);
                expect(time.getUTCFullYear()).toBeLessThan(2100);
                await tx.$executeRawUnsafe("UPDATE `TeamMembership` SET `sessionAccessStartsAt`=? WHERE `id`='ma'", time);
                const rows = await tx.$queryRawUnsafe<Array<{ sessionAccessStartsAt: Date }>>("SELECT `sessionAccessStartsAt` FROM `TeamMembership` WHERE `id`='ma'");
                expect(rows[0]?.sessionAccessStartsAt.getTime()).toBe(time.getTime());
            });
            vi.useRealTimers();
            await db.$executeRawUnsafe("UPDATE `TeamMembership` SET `accountId`='lookalike' WHERE `id`='ma'");
            expect(await db.$queryRawUnsafe("SELECT `teamMembershipId` FROM `TeamGroupMembership`")).toEqual([{ teamMembershipId: "ma" }]);
            await db.$executeRawUnsafe("DELETE FROM `TeamMembership` WHERE `id`='ma'");
            expect(await db.$queryRawUnsafe("SELECT `teamMembershipId` FROM `TeamGroupMembership`")).toEqual([]);
        } finally {
            vi.useRealTimers();
            vi.unstubAllEnvs();
        }
    });

    it("keeps sign-in identities exact and stores full-length subjects and addresses", async () => {
        const email = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}.${"e".repeat(63)}`;
        expect(email.length).toBe(320);
        const opaqueSubject = "S".repeat(512);
        const providerLogin = "l".repeat(320);
        await db.$executeRawUnsafe("INSERT INTO `AccountIdentity` (`id`,`accountId`,`provider`,`providerUserId`,`updatedAt`) VALUES ('native','one','email',?,CURRENT_TIMESTAMP(3))", email);
        await db.$executeRawUnsafe("INSERT INTO `AccountIdentity` (`id`,`accountId`,`provider`,`providerUserId`,`providerLogin`,`updatedAt`) VALUES ('workos','three','workos',?,?,CURRENT_TIMESTAMP(3))", opaqueSubject,providerLogin);
        await db.$executeRawUnsafe("INSERT INTO `AccountIdentity` (`id`,`accountId`,`provider`,`providerUserId`,`updatedAt`) VALUES ('exact-no-space','two','oidc','subject',CURRENT_TIMESTAMP(3))");
        await db.$executeRawUnsafe("INSERT INTO `AccountIdentity` (`id`,`accountId`,`provider`,`providerUserId`,`updatedAt`) VALUES ('exact-trailing-space','four','oidc','subject ',CURRENT_TIMESTAMP(3))");
        await expect(db.$executeRawUnsafe("INSERT INTO `AccountIdentity` (`id`,`accountId`,`provider`,`providerUserId`,`updatedAt`) VALUES ('collision','two','email',?,CURRENT_TIMESTAMP(3))", email)).rejects.toThrow();
        await db.$executeRawUnsafe("INSERT INTO `AccountEmail` (`accountId`,`address`,`normalizedEmail`) VALUES ('one',?,?),('two',?,?)", email,email,email,email);
        expect(await db.$queryRawUnsafe("SELECT `accountId` FROM `AccountIdentity` WHERE `provider`='email' AND `providerUserId`=?",email)).toEqual([{accountId:"one"}]);
        expect(await db.$queryRawUnsafe("SELECT `accountId` FROM `AccountIdentity` WHERE `provider`='workos' AND `providerUserId`=?",opaqueSubject)).toEqual([{accountId:"three"}]);
        expect(await db.$queryRawUnsafe("SELECT `providerLogin` FROM `AccountIdentity` WHERE `id`='workos'")).toEqual([{providerLogin}]);
        expect(await db.$queryRawUnsafe("SELECT `accountId` FROM `AccountIdentity` WHERE `provider`='oidc' AND `providerUserId`='subject'")).toEqual([{accountId:"two"}]);
        expect(await db.$queryRawUnsafe("SELECT `accountId` FROM `AccountIdentity` WHERE `provider`='oidc' AND `providerUserId`='subject '")).toEqual([{accountId:"four"}]);
        expect(await db.$queryRawUnsafe(`SELECT c.COLLATION_NAME AS collation, co.PAD_ATTRIBUTE AS padAttribute
            FROM information_schema.COLUMNS c
            JOIN information_schema.COLLATIONS co ON co.COLLATION_NAME=c.COLLATION_NAME
            WHERE c.TABLE_SCHEMA=DATABASE() AND c.TABLE_NAME='AccountIdentity' AND c.COLUMN_NAME='providerUserId'`))
            .toEqual([{ collation: "utf8mb4_0900_bin", padAttribute: "NO PAD" }]);
        expect(await db.$queryRawUnsafe("SELECT `accountId` FROM `AccountEmail` WHERE `normalizedEmail`=? ORDER BY `accountId`",email)).toEqual([{accountId:"one"},{accountId:"two"}]);
        const changedEmail = `z${email.slice(1)}`;
        await db.$executeRawUnsafe("UPDATE `AccountIdentity` SET `providerUserId`=? WHERE `id`='native'",changedEmail);
        expect(await db.$queryRawUnsafe("SELECT `providerUserId` FROM `AccountIdentity` WHERE `id`='native'")).toEqual([{providerUserId:changedEmail}]);
        expect(await db.$queryRawUnsafe("SELECT `providerUserId` FROM `AccountIdentity` WHERE `id`='external'")).toEqual([{providerUserId:"preserved-subject"}]);
        // Native mailbox equality is the protocol normalizer's exact output.
        const unaccented = normalizeVerifiedEmail("jose@example.com")!.normalizedEmail;
        const accented = normalizeVerifiedEmail("josé@example.com")!.normalizedEmail;
        expect(unaccented).not.toBe(accented);
        await db.$executeRawUnsafe("UPDATE `AccountIdentity` SET `providerUserId`=? WHERE `id`='native'", unaccented);
        expect(await db.$queryRawUnsafe("SELECT `accountId` FROM `AccountIdentity` WHERE `provider`='email' AND `providerUserId`=?", accented)).toEqual([]);
        await db.$executeRawUnsafe("INSERT INTO `AccountIdentity` (`id`,`accountId`,`provider`,`providerUserId`,`updatedAt`) VALUES ('accented','two','email',?,CURRENT_TIMESTAMP(3))", accented);
        // External opaque subjects are exact too (OIDC Core section 2).
        // Widening must retain the old row without making case variants aliases.
        expect(await db.$queryRawUnsafe("SELECT `accountId` FROM `AccountIdentity` WHERE `provider`='github' AND `providerUserId`='PRESERVED-SUBJECT'")).toEqual([]);
        await db.$executeRawUnsafe("INSERT INTO `AccountIdentity` (`id`,`accountId`,`provider`,`providerUserId`,`updatedAt`) VALUES ('external-case','two','github','PRESERVED-SUBJECT',CURRENT_TIMESTAMP(3))");
        await expect(db.$executeRawUnsafe("INSERT INTO `AccountIdentity` (`id`,`accountId`,`provider`,`providerUserId`,`updatedAt`) VALUES ('external-duplicate','three','github','preserved-subject',CURRENT_TIMESTAMP(3))")).rejects.toThrow();
        await db.$executeRawUnsafe("INSERT INTO `AccountPasswordCredential` (`accountId`,`credential`) VALUES ('one','{}')");
        await db.$executeRawUnsafe("DELETE FROM `Account` WHERE `id`='one'");
        expect(await db.$queryRawUnsafe("SELECT `accountId` FROM `AccountPasswordCredential`")).toEqual([]);
        expect(await db.$queryRawUnsafe("SELECT `accountId` FROM `AccountEmail`")).toEqual([{accountId:"two"}]);
    });
});
