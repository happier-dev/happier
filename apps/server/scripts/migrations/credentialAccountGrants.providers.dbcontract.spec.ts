import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

import { applyPostgresMigrations, applySqliteMigrations } from '../prismaMigrations';

const migrationId = '20261229100000_credential_account_grants';
const prisma = join(import.meta.dirname, '../../prisma');
type Database = {
    execute(sql: string): Promise<unknown>;
    query(sql: string): Promise<unknown[]>;
};
const updatedAt = '2026-12-29 01:00:00';
const owner = 'credential-owner';
const recipient = 'credential-recipient';
const teamId = 'credential-team';
const resourceId = 'team-credential';
const resource = {
    custodianAccountId: owner, displayName: 'Shared credential', disclosureCeiling: 'brokered_only',
    sessionUsePolicy: 'personal_allowed', sourceBindingJson: '{}', updatedAt,
};

function insert(db: Database, table: string, values: Record<string, string | number | null>, quote = '"') {
    const literal = (value: string | number | null) => value === null ? 'NULL'
        : typeof value === 'number' ? String(value) : `'${value.replaceAll("'", "''")}'`;
    const columns = Object.keys(values).map(name => `${quote}${name}${quote}`).join(', ');
    return db.execute(`INSERT INTO ${quote}${table}${quote} (${columns}) VALUES (${Object.values(values).map(literal)})`);
}

const children = [
    'TeamCredentialGroupGrant', 'TeamCredentialMemberGrant', 'TeamCredentialRecipientMaterial',
    'SessionTeamCredentialBinding', 'TeamCredentialExternalApiKey', 'TeamCredentialUsageLimit',
    'ConnectedServiceAuthGroupMember', 'MachineSecretGrant',
] as const;

async function seedExistingOffer(db: Database, binary: (hex: string) => string) {
    await insert(db, 'Team', { id: teamId, name: 'Team', updatedAt });
    await insert(db, 'TeamMembership', { id: 'member', teamId, accountId: recipient, role: 'member' });
    await insert(db, 'TeamGroup', { id: 'team-group', teamId, name: 'Group', updatedAt });
    await insert(db, 'Session', { id: 'session', tag: 'session', accountId: recipient, metadata: '{}', updatedAt });
    await insert(db, 'Machine', { id: 'machine', accountId: recipient, metadata: '{}', updatedAt });
    await insert(db, 'TeamCredentialResource', { id: resourceId, teamId, ...resource });
    await insert(db, 'TeamCredentialGroupGrant', { resourceId, teamGroupId: 'team-group', deliveryMode: 'direct', updatedAt });
    await insert(db, 'TeamCredentialMemberGrant', { resourceId, teamMembershipId: 'member', deliveryMode: 'brokered', updatedAt });
    await db.execute(`INSERT INTO "TeamCredentialRecipientMaterial"
        ("id","resourceId","recipientAccountId","sourceMemberKey","sourceVersion","recipientMode","storedMaterial","updatedAt")
        VALUES ('material','${resourceId}','${recipient}','member-key','source-version','plain',${binary('0102')},'${updatedAt}')`);
    await db.execute(`INSERT INTO "SessionTeamCredentialBinding"
        ("sessionId","slotKind","slotKey","resourceId","resourceRevision","updatedAt")
        VALUES ('session','provider_model',${binary('0103')},'${resourceId}',3,'${updatedAt}')`);
    await insert(db, 'TeamCredentialExternalApiKey', { id: 'key', resourceId, teamMembershipId: 'member',
        label: 'API key', displayPrefix: 'test', secretDigest: 'digest' });
    await insert(db, 'TeamCredentialUsageLimit', { id: 'limit', resourceId, subjectKind: 'resource',
        period: 'calendar_month', metric: 'requests', maximum: '25', updatedAt });
    const digests = { qualified_service_digest: 'a'.repeat(64), qualified_group_digest: 'b'.repeat(64) };
    await insert(db, 'ConnectedServiceAuthGroup', { id: 'pool', accountId: recipient, service_plugin_id: 'test.provider',
        service_local_id: 'manual', ...digests, groupId: 'group', policyJson: '{}', updatedAt });
    await insert(db, 'ConnectedServiceAuthGroupMember', { id: 'borrowed', groupDbId: 'pool', accountId: recipient,
        team_credential_resource_id: resourceId, ...digests, updatedAt });
    await insert(db, 'MachineSecretGrant', { subjectKey: 'machine-grant', kind: 'session_connected_account',
        machineId: 'machine', installationId: 'installation', contentEnvelope: '{}', sessionId: 'session',
        teamId, teamCredentialResourceId: resourceId });
}

async function assertPersonalGrantCascades(db: Database, quote = '"') {
    const personalRecipient = 'personal-recipient';
    await insert(db, 'Account', { id: personalRecipient, updatedAt }, quote);
    await insert(db, 'TeamCredentialResource', { id: 'personal-credential', teamId: null, ...resource }, quote);
    const grant = () => insert(db, 'TeamCredentialAccountGrant', {
        resourceId: 'personal-credential', accountId: personalRecipient, deliveryMode: 'brokered',
    }, quote);
    const list = () => db.query(`SELECT * FROM ${quote}TeamCredentialAccountGrant${quote}`);
    await grant();
    await expect(list()).resolves.toHaveLength(1);
    await db.execute(`DELETE FROM ${quote}Account${quote} WHERE id = '${personalRecipient}'`);
    await expect(list()).resolves.toEqual([]);
    await insert(db, 'Account', { id: personalRecipient, updatedAt }, quote);
    await grant();
    await db.execute(`DELETE FROM ${quote}TeamCredentialResource${quote} WHERE id = 'personal-credential'`);
    await expect(list()).resolves.toEqual([]);
}

it.each(['sqlite', 'postgres'] as const)('adds Account shares while preserving every dependent Team row on %s', async provider => {
    const scratch = await mkdtemp(join(tmpdir(), 'happier-credential-account-grants-'));
    const migrationsDir = join(prisma, ...(provider === 'sqlite' ? ['sqlite'] : []), 'migrations');
    const beforeDir = join(scratch, 'before');
    const databasePath = join(scratch, 'upgrade.sqlite');
    const sqlite = provider === 'sqlite' ? new DatabaseSync(databasePath) : null;
    const postgres = provider === 'postgres' ? new PGlite() : null;
    const db: Database = {
        execute: async sql => sqlite ? sqlite.exec(sql) : postgres!.exec(sql),
        query: async sql => sqlite ? sqlite.prepare(sql).all() : (await postgres!.query(sql)).rows,
    };
    const deploy = (directory: string) => sqlite
        ? applySqliteMigrations({ databasePath, migrationsDir: directory })
        : applyPostgresMigrations({ db: postgres!, migrationsDir: directory });
    try {
        await mkdir(beforeDir);
        for (const entry of await readdir(migrationsDir, { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.name >= migrationId) continue;
            const target = join(beforeDir, entry.name);
            await mkdir(target);
            await symlink(join(migrationsDir, entry.name, 'migration.sql'), join(target, 'migration.sql'));
        }
        await deploy(beforeDir);
        sqlite?.exec('PRAGMA foreign_keys=ON');
        for (const id of [owner, recipient]) await insert(db, 'Account', { id, updatedAt });
        await seedExistingOffer(db, hex => sqlite ? `X'${hex}'` : `decode('${hex}', 'hex')`);
        const capture = () => Promise.all(['TeamCredentialResource', ...children].map(table => db.query(`SELECT * FROM "${table}"`)));
        const before = await capture();
        expect(before.map(rows => rows.length)).toEqual(Array(children.length + 1).fill(1));
        await deploy(migrationsDir);
        await expect(capture()).resolves.toEqual(before);
        if (sqlite) expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
        // Verify the retained Team cascade before using the different lifetime of an Account grant.
        // The API key restricts membership deletion until the key is removed.
        await db.execute('DELETE FROM "TeamCredentialExternalApiKey"');
        await db.execute(`DELETE FROM "Team" WHERE id='${teamId}'`);
        await expect(capture()).resolves.toEqual(before.map(() => []));
        await assertPersonalGrantCascades(db);
    } finally {
        sqlite?.close();
        await postgres?.close();
        await rm(scratch, { recursive: true, force: true });
    }
}, 120_000);

const mysqlUrl = process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID && process.env.HAPPIER_TEST_MYSQL_DATABASE_URL;
(mysqlUrl ? it : it.skip)('persists Account shares and both cascades after deploying the MySQL migration', async () => {
    const { createDbMaintenanceClient } = await import('../../sources/storage/prisma');
    const client = await createDbMaintenanceClient('mysql', mysqlUrl || undefined);
    const db: Database = {
        execute: sql => client.$executeRawUnsafe(sql),
        query: sql => client.$queryRawUnsafe<unknown[]>(sql),
    };
    try {
        for (const id of [owner, recipient]) await insert(db, 'Account', { id, updatedAt }, '`');
        await assertPersonalGrantCascades(db, '`');
    } finally {
        await client.$disconnect();
    }
}, 120_000);
