import { expect, it } from 'vitest';
import { encodeSessionTeamCredentialSlotKeyV1 } from '@happier-dev/protocol';
import { createDbMaintenanceClient } from '../../sources/storage/prisma';

const databaseUrl = process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : undefined;

(databaseUrl ? it : it.skip)('stores the longest canonical slot identities and keeps the activity after its credential on MySQL', async () => {
    const db = await createDbMaintenanceClient('mysql', databaseUrl);
    try {
        await db.$executeRawUnsafe("INSERT INTO `Account` (`id`,`publicKey`,`updatedAt`) VALUES ('account','account',CURRENT_TIMESTAMP(3))");
        await db.$executeRawUnsafe("INSERT INTO `Team` (`id`,`name`,`updatedAt`) VALUES ('team','Team',CURRENT_TIMESTAMP(3))");
        await db.$executeRawUnsafe("INSERT INTO `Session` (`id`,`tag`,`accountId`,`metadata`,`updatedAt`) VALUES ('session','session','account','{}',CURRENT_TIMESTAMP(3))");
        const sourceBindingJson = JSON.stringify({ value: 'source'.repeat(256) });
        await db.$executeRawUnsafe("INSERT INTO `TeamCredentialResource` (`id`,`teamId`,`custodianAccountId`,`displayName`,`disclosureCeiling`,`sessionUsePolicy`,`sourceBindingJson`,`updatedAt`) VALUES ('resource','team','account','Shared','brokered_only','personal_allowed',?,CURRENT_TIMESTAMP(3))", sourceBindingJson);
        await db.$executeRawUnsafe("INSERT INTO `SessionTeamCredentialBinding` (`sessionId`,`slotKind`,`slotKey`,`resourceId`,`resourceRevision`,`updatedAt`) VALUES ('session','provider_model',?,'resource',0,CURRENT_TIMESTAMP(3))", Buffer.from('provider_model'));
        // The binding writer persists the prefixed canonical slot encoding,
        // whose schema-valid maximum exceeds the unprefixed purpose key.
        const purpose = { consumer: { pluginId: `${'a'.repeat(254)}.a`, localId: 'b'.repeat(256) }, purpose: '\u0001'.repeat(128) };
        const keys = [purpose, { ...purpose, purpose: `${'\u0001'.repeat(127)}\u0002` }].map((value) => Buffer.from(encodeSessionTeamCredentialSlotKeyV1({ kind: 'connected_service_purpose', purpose: value }), 'utf8'));
        expect(keys[0].byteLength).toBe(1318);
        const insert = (key: Uint8Array) => db.$executeRawUnsafe("INSERT INTO `SessionTeamCredentialBinding` (`sessionId`,`slotKind`,`slotKey`,`resourceId`,`resourceRevision`,`updatedAt`) VALUES ('session','connected_service_purpose',?,'resource',0,CURRENT_TIMESTAMP(3))", key);
        for (const key of keys) await insert(key);
        await expect(insert(keys[0])).rejects.toThrow();
        const rows = await db.$queryRawUnsafe<Array<{ slotKey: Uint8Array }>>("SELECT `slotKey` FROM `SessionTeamCredentialBinding` WHERE `slotKind`='connected_service_purpose'");
        expect(rows.map((row) => Buffer.from(row.slotKey).toString('hex')).sort()).toEqual(keys.map((key) => key.toString('hex')).sort());
        expect(await db.$queryRawUnsafe('SELECT sourceBindingJson FROM TeamCredentialResource')).toEqual([{ sourceBindingJson }]);
        const maximumLengthResourceId = 'r'.repeat(256);
        const maximum = '9'.repeat(256);
        await db.$executeRawUnsafe(
            "INSERT INTO `TeamCredentialResource` (`id`,`teamId`,`custodianAccountId`,`displayName`,`disclosureCeiling`,`sessionUsePolicy`,`sourceBindingJson`,`updatedAt`) VALUES (?,'team','account','Shared','brokered_only','personal_allowed','{}',CURRENT_TIMESTAMP(3))",
            maximumLengthResourceId,
        );
        await db.$executeRawUnsafe(
            "INSERT INTO `TeamCredentialUsageLimit` (`id`,`resourceId`,`subjectKind`,`period`,`metric`,`maximum`,`updatedAt`) VALUES ('maximum-width-limit',?,'resource','calendar_month','requests',?,CURRENT_TIMESTAMP(3))",
            maximumLengthResourceId,
            maximum,
        );
        expect(await db.$queryRawUnsafe(
            "SELECT CHAR_LENGTH(`resourceId`) AS resourceIdLength,CHAR_LENGTH(`maximum`) AS maximumLength FROM `TeamCredentialUsageLimit` WHERE `id`='maximum-width-limit'",
        )).toEqual([{ resourceIdLength: 256n, maximumLength: 256n }]);
        await db.$executeRawUnsafe("INSERT INTO `TeamCredentialActivityEvent` (`id`,`teamId`,`resourceId`,`kind`,`actorAccountId`,`subjectDisplayName`) VALUES ('activity','team','resource','resource_created','account','Shared')");
        await db.$executeRawUnsafe("DELETE FROM `TeamCredentialResource` WHERE `id`='resource'");
        expect(await db.$queryRawUnsafe('SELECT resourceId FROM SessionTeamCredentialBinding')).toEqual([]);
        // Session ownership is RESTRICT; remove the fixture after its retention assertions.
        await db.$executeRawUnsafe("DELETE FROM `Session` WHERE `id`='session'");
        await db.$executeRawUnsafe("DELETE FROM `Account` WHERE `id`='account'");
        expect(await db.$queryRawUnsafe('SELECT resourceId,actorAccountId,subjectDisplayName FROM TeamCredentialActivityEvent'))
            .toEqual([{ resourceId: 'resource', actorAccountId: null, subjectDisplayName: 'Shared' }]);
        await db.$executeRawUnsafe("DELETE FROM `Team` WHERE `id`='team'");
        expect(await db.$queryRawUnsafe('SELECT id FROM TeamCredentialActivityEvent')).toEqual([]);
    } finally {
        await db.$disconnect();
    }
}, 120_000);
