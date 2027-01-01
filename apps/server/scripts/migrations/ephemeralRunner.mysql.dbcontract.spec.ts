import { describe, expect, it } from "vitest";

import { createDbMaintenanceClient } from "../../sources/storage/prisma";

const url = process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : undefined;

describe("ephemeral Runner MySQL persistence", () => {
    (url ? it : it.skip)("preserves reservations, defaults, JSON materialization, and explicit creator cleanup", async () => {
        const db = await createDbMaintenanceClient("mysql", url);
        try {
            await db.$executeRawUnsafe("INSERT INTO `Account` (`id`,`publicKey`,`updatedAt`) VALUES ('activation-account','activation-account',CURRENT_TIMESTAMP(3)),('machine-account','machine-account',CURRENT_TIMESTAMP(3))");
            await db.$executeRawUnsafe("INSERT INTO `Machine` (`id`,`accountId`,`metadata`,`updatedAt`) VALUES ('preexisting-machine','machine-account','{}',CURRENT_TIMESTAMP(3))");

            expect(await db.$queryRawUnsafe("SELECT `kind` FROM `Machine` WHERE `id`='preexisting-machine'"))
                .toEqual([{ kind: "persistent" }]);
            await db.$executeRawUnsafe("INSERT INTO `Machine` (`id`,`accountId`,`metadata`,`kind`,`runnerContentKeyBinding`,`updatedAt`) VALUES ('runner-machine','machine-account','{}','ephemeral_session_runner',JSON_OBJECT('v',1),CURRENT_TIMESTAMP(3))");
            await db.$executeRawUnsafe(`
                INSERT INTO \`EphemeralRunnerActivation\` (
                    \`id\`,\`creatorAccountId\`,\`creatorTokenEpoch\`,\`draftId\`,\`sessionId\`,\`machineId\`,\`state\`,
                    \`progressPhase\`,\`workspacePolicy\`,
                    \`homeServerIdentityId\`,\`activationSigningPublicKey\`,\`authoringCommitment\`,\`artifact\`,
                    \`endpointFactsRecipient\`,\`authenticationEvidence\`,\`claim\`,\`endpointFacts\`,\`credentialSelection\`,\`review\`,\`consent\`,\`readiness\`,
                    \`sealedBootstrap\`,\`updatedAt\`
                ) VALUES (
                    'activation','activation-account',7,'draft','reserved-session','reserved-machine','materialized',
                    'creating_session','choose_on_endpoint',
                    'home',REPEAT('k',2603),'commitment',JSON_OBJECT('v',1),JSON_OBJECT('v',1),JSON_OBJECT('v',1),JSON_OBJECT('v',1),
                    JSON_OBJECT('v',1),JSON_OBJECT('v',1),JSON_OBJECT('v',1),JSON_OBJECT('v',1),JSON_OBJECT('v',1),JSON_OBJECT('v',1),CURRENT_TIMESTAMP(3)
                )
            `);
            expect(await db.$queryRawUnsafe("SELECT `progressPhase`, `activationSigningPublicKey` FROM `EphemeralRunnerActivation` WHERE `id`='activation'"))
                .toEqual([{ progressPhase: "creating_session", activationSigningPublicKey: "k".repeat(2_603) }]);

            await expect(db.$executeRawUnsafe(`
                INSERT INTO \`EphemeralRunnerActivation\` (
                    \`id\`,\`creatorAccountId\`,\`creatorTokenEpoch\`,\`draftId\`,\`sessionId\`,\`machineId\`,\`state\`,
                    \`homeServerIdentityId\`,\`activationSigningPublicKey\`,\`authoringCommitment\`,\`artifact\`,
                    \`endpointFactsRecipient\`,\`workspacePolicy\`,\`updatedAt\`
                ) VALUES ('duplicate','activation-account',7,'draft-2','reserved-session','other-machine','pending','home','key','commitment',JSON_OBJECT(),JSON_OBJECT(),'choose_on_endpoint',CURRENT_TIMESTAMP(3))
            `)).rejects.toMatchObject({ code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "1062" } } } });

            const jsonColumns = await db.$queryRawUnsafe<Array<{ COLUMN_NAME: string; IS_NULLABLE: string; DATA_TYPE: string }>>(`
                SELECT COLUMN_NAME, IS_NULLABLE, DATA_TYPE
                FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME IN ('Machine', 'EphemeralRunnerActivation')
                  AND COLUMN_NAME IN ('runnerContentKeyBinding','artifact','endpointFactsRecipient','authenticationEvidence','claim','endpointFacts','credentialSelection','review','consent','readiness','sealedBootstrap')
                ORDER BY COLUMN_NAME
            `);
            expect(jsonColumns).toHaveLength(11);
            expect(jsonColumns.every((column) => column.DATA_TYPE === "json")).toBe(true);
            expect(jsonColumns.filter((column) => ["artifact", "endpointFactsRecipient"].includes(column.COLUMN_NAME)))
                .toEqual([
                    { COLUMN_NAME: "artifact", IS_NULLABLE: "NO", DATA_TYPE: "json" },
                    { COLUMN_NAME: "endpointFactsRecipient", IS_NULLABLE: "NO", DATA_TYPE: "json" },
                ]);
            expect(jsonColumns.filter((column) => !["artifact", "endpointFactsRecipient"].includes(column.COLUMN_NAME))
                .every((column) => column.IS_NULLABLE === "YES"))
                .toBe(true);

            const [progressPhaseColumn] = await db.$queryRawUnsafe<Array<{ IS_NULLABLE: string; DATA_TYPE: string }>>(`
                SELECT IS_NULLABLE, DATA_TYPE
                FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = 'EphemeralRunnerActivation'
                  AND COLUMN_NAME = 'progressPhase'
            `);
            expect(progressPhaseColumn).toEqual({ IS_NULLABLE: "YES", DATA_TYPE: "varchar" });

            const identifiers = await db.$queryRawUnsafe<Array<{ name: string }>>(`
                SELECT CONSTRAINT_NAME AS name FROM information_schema.TABLE_CONSTRAINTS
                    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'EphemeralRunnerActivation'
                UNION ALL
                SELECT INDEX_NAME AS name FROM information_schema.STATISTICS
                    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'EphemeralRunnerActivation'
            `);
            expect(identifiers.filter(({ name }) => name.length > 64)).toEqual([]);

            await expect(db.$executeRawUnsafe("DELETE FROM `Account` WHERE `id`='activation-account'"))
                .rejects.toThrow();
            expect(await db.$queryRawUnsafe("SELECT `id` FROM `EphemeralRunnerActivation`"))
                .toEqual([{ id: "activation" }]);
            await db.$executeRawUnsafe("DELETE FROM `EphemeralRunnerActivation` WHERE `id`='activation'");
            await db.$executeRawUnsafe("DELETE FROM `Account` WHERE `id`='activation-account'");
            expect(await db.$queryRawUnsafe("SELECT `kind` FROM `Machine` ORDER BY `id`")).toEqual([
                { kind: "persistent" },
                { kind: "ephemeral_session_runner" },
            ]);
        } finally {
            await db.$disconnect();
        }
    });
});
