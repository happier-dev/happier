import { expect, it } from 'vitest';
import { encodeSessionTeamCredentialSlotKeyV1 } from '@happier-dev/protocol';
import { openCurrentDatabase } from './releasedUpgrade.testkit';

it.each(['sqlite', 'postgres'] as const)('ends Team credential use with its Member, Group, Machine and custodian on %s', async (provider) => {
    const db = await openCurrentDatabase(provider);
    const sqlite = provider === 'sqlite';
    const exec = db.execute;
    const query = db.query;
    try {
        await exec(`INSERT INTO "Account" ("id","publicKey","updatedAt") VALUES ('custodian','custodian',CURRENT_TIMESTAMP),('member','member',CURRENT_TIMESTAMP);
            INSERT INTO "Team" ("id","name","updatedAt") VALUES ('team','Team',CURRENT_TIMESTAMP);
            INSERT INTO "TeamMembership" ("id","teamId","accountId","role") VALUES ('membership','team','member','member');
            INSERT INTO "TeamGroup" ("id","teamId","name","updatedAt") VALUES ('group','team','Group',CURRENT_TIMESTAMP);
            INSERT INTO "Machine" ("id","accountId","metadata","updatedAt") VALUES ('broker','custodian','{}',CURRENT_TIMESTAMP);
            INSERT INTO "Session" ("id","tag","accountId","metadata","updatedAt") VALUES ('session','session','member','{}',CURRENT_TIMESTAMP);`);
        await exec(`INSERT INTO "TeamCredentialResource" ("id","teamId","custodianAccountId","displayName","disclosureCeiling","sessionUsePolicy","sourceBindingJson","directSourceVersionsJson","brokerMachineId","updatedAt")
            VALUES ('resource','team','custodian','Shared','brokered_only','personal_allowed','{}','{}','broker',CURRENT_TIMESTAMP);
            INSERT INTO "TeamCredentialMemberGrant" ("resourceId","teamMembershipId","deliveryMode","updatedAt") VALUES ('resource','membership','brokered',CURRENT_TIMESTAMP);
            INSERT INTO "TeamCredentialGroupGrant" ("resourceId","teamGroupId","deliveryMode","updatedAt") VALUES ('resource','group','brokered',CURRENT_TIMESTAMP);
            INSERT INTO "TeamCredentialRecipientMaterial" ("id","resourceId","recipientAccountId","sourceMemberKey","sourceVersion","recipientMode","storedMaterial","updatedAt") VALUES ('material','resource','member','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','v1','plain',${sqlite ? "X'01'" : "decode('01','hex')"},CURRENT_TIMESTAMP);
            INSERT INTO "SavedSecretResource" ("id","ownerAccountId","displayName","kind","encryptionMode","storedContent","updatedAt") VALUES ('saved','custodian','Saved','opaque','plain','{}',CURRENT_TIMESTAMP);
            INSERT INTO "SavedSecretAccountGrant" ("resourceId","accountId","createdByAccountId") VALUES ('saved','member','custodian');
            INSERT INTO "TeamCredentialExternalApiKey" ("id","resourceId","teamMembershipId","label","displayPrefix","secretDigest") VALUES ('external','resource','membership','CI','hpk_12345678','digest');
            INSERT INTO "SessionTeamCredentialBinding" ("sessionId","slotKind","slotKey","resourceId","resourceRevision","updatedAt") VALUES ('session','provider_model',${sqlite ? "X'70726f76696465725f6d6f64656c'" : "decode('70726f76696465725f6d6f64656c','hex')"},'resource',0,CURRENT_TIMESTAMP);`);
        expect(await query(`SELECT "resourceId","resourceRevision" FROM "SessionTeamCredentialBinding" WHERE "slotKind"='provider_model'`))
            .toEqual([{ resourceId: 'resource', resourceRevision: 0 }]);
        expect(await query(`SELECT "authenticationEvidence" FROM "TeamCredentialExternalApiKey" WHERE "id"='external'`))
            .toEqual([{ authenticationEvidence: null }]);
        const authenticationEvidence = { v: 1, evidence: [{ kind: 'home_method', methodId: 'key_challenge' }] };
        await exec(`UPDATE "TeamCredentialExternalApiKey" SET "authenticationEvidence"='${JSON.stringify(authenticationEvidence)}' WHERE "id"='external'`);
        const evidenceRows = await query(`SELECT "authenticationEvidence" FROM "TeamCredentialExternalApiKey" WHERE "id"='external'`);
        expect(sqlite ? JSON.parse(String(evidenceRows[0].authenticationEvidence)) : evidenceRows[0].authenticationEvidence)
            .toEqual(authenticationEvidence);
        // The binding writer persists the prefixed canonical slot encoding
        // (encodeSessionTeamCredentialSlotKeyV1), not the unprefixed purpose key.
        const purpose = { consumer: { pluginId: `${'a'.repeat(254)}.a`, localId: 'b'.repeat(256) }, purpose: '\u0001'.repeat(128) };
        const slotKeys = [purpose, { ...purpose, purpose: `${'\u0001'.repeat(127)}\u0002` }]
            .map((value) => Buffer.from(encodeSessionTeamCredentialSlotKeyV1({ kind: 'connected_service_purpose', purpose: value }), 'utf8'));
        expect(slotKeys[0].byteLength).toBe(1318);
        const insertSlot = (key: Uint8Array) => {
            const hex = Buffer.from(key).toString('hex');
            const literal = sqlite ? `X'${hex}'` : `decode('${hex}','hex')`;
            return exec(`INSERT INTO "SessionTeamCredentialBinding" ("sessionId","slotKind","slotKey","resourceId","resourceRevision","updatedAt") VALUES ('session','connected_service_purpose',${literal},'resource',0,CURRENT_TIMESTAMP)`);
        };
        for (const key of slotKeys) await insertSlot(key);
        await expect(insertSlot(slotKeys[0])).rejects.toThrow();
        const storedKeys = await query('SELECT "slotKey" FROM "SessionTeamCredentialBinding" WHERE "slotKind"=\'connected_service_purpose\'');
        expect(storedKeys.map((row) => Buffer.from(row.slotKey as Uint8Array).toString('hex')).sort())
            .toEqual(slotKeys.map((key) => key.toString('hex')).sort());
        await exec(`INSERT INTO "TeamCredentialActivityEvent" ("id","teamId","resourceId","kind","actorAccountId","subjectDisplayName") VALUES ('activity','team','resource','resource_created','custodian','Shared');`);
        await expect(exec(`DELETE FROM "TeamMembership" WHERE "id"='membership'`)).rejects.toThrow();
        await exec(`DELETE FROM "TeamCredentialExternalApiKey" WHERE "id"='external'`);
        await exec(`DELETE FROM "TeamMembership" WHERE "id"='membership';
            INSERT INTO "TeamMembership" ("id","teamId","accountId","role") VALUES ('reinvited','team','member','member');
            DELETE FROM "Machine" WHERE "id"='broker';`);
        expect(await query('SELECT "resourceId" FROM "TeamCredentialMemberGrant"')).toEqual([]);
        expect(await query('SELECT "brokerMachineId","revision" FROM "TeamCredentialResource"')).toEqual([{ brokerMachineId: null, revision: 0 }]);
        await exec(`DELETE FROM "TeamGroup" WHERE "id"='group'`);
        expect(await query('SELECT "resourceId" FROM "TeamCredentialGroupGrant"')).toEqual([]);
        await exec(`DELETE FROM "Account" WHERE "id"='custodian'`);
        expect(await query('SELECT "id" FROM "TeamCredentialResource"')).toEqual([]);
        expect(await query('SELECT "resourceId" FROM "SessionTeamCredentialBinding"')).toEqual([]);
        expect(await query('SELECT "id" FROM "Team"')).toEqual([{ id: 'team' }]);
        expect(await query('SELECT "resourceId","actorAccountId","subjectDisplayName" FROM "TeamCredentialActivityEvent"'))
            .toEqual([{ resourceId: 'resource', actorAccountId: null, subjectDisplayName: 'Shared' }]);
        await exec(`DELETE FROM "Team" WHERE "id"='team'`);
        expect(await query('SELECT "id" FROM "TeamCredentialActivityEvent"')).toEqual([]);
        if (sqlite) expect(await query('PRAGMA foreign_key_check')).toEqual([]);
    } finally {
        await db.close();
    }
}, 60_000);
