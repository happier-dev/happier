import { randomBytes, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { decryptWithDataKey, encryptWithDataKey } from '../../../cli/src/api/encryption';

import { PLUGIN_COLLECTION_USAGE_EXPAND_MIGRATION } from '../../sources/app/plugins/data/collections/usageTotalsMigrationDeployment';
import { createDbMaintenanceClient, type PrismaClientType } from '../../sources/storage/prisma';
import { runPostgresMigrationDeploy } from '../migrate.full.deploy';
import { MYSQL_VOICE_GRANT_PROVENANCE_MIGRATION, runMysqlMigrationDeployMain } from '../migrate.mysql.deploy';
import { runSqliteMigrationDeploy } from '../migrate.sqlite.deploy';
import { applySqliteMigrations } from '../prismaMigrations';
import { runPrismaMigrateCli } from '../prismaMigrateCli';
import released from '../migrationsConsistency.released.json';

type Provider = keyof typeof released.providers;
const serverRoot = join(import.meta.dirname, '../..');

function providerRoot(provider: Provider): string {
    return join(serverRoot, 'prisma', ...(provider === 'postgres' ? [] : [provider]));
}

async function listMigrations(provider: Provider): Promise<string[]> {
    return (await readdir(join(providerRoot(provider), 'migrations'), { withFileTypes: true }))
        .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
}

async function stageMigrations(provider: Provider, stage: string, names: readonly string[]): Promise<void> {
    const source = providerRoot(provider);
    const migrations = join(stage, 'migrations');
    await mkdir(migrations);
    await copyFile(join(source, 'schema.prisma'), join(stage, 'schema.prisma'));
    await copyFile(join(source, 'migrations', 'migration_lock.toml'), join(migrations, 'migration_lock.toml'));
    for (const name of names) {
        await mkdir(join(migrations, name));
        await copyFile(join(source, 'migrations', name, 'migration.sql'), join(migrations, name, 'migration.sql'));
    }
}

async function proveUpgrade(provider: Provider, client: PrismaClientType, deploy: () => Promise<unknown>): Promise<void> {
    const quote = (name: string) => provider === 'mysql' ? '`' + name + '`' : '"' + name + '"';
    const account = quote('Account');
    const session = quote('Session');
    const columns = (...names: string[]) => names.map(quote).join(', ');
    await client.$executeRawUnsafe(`INSERT INTO ${account} (${columns('id', 'publicKey', 'updatedAt')})
        VALUES ('released-owner', 'released-public-key', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${session} (${columns('id', 'accountId', 'tag', 'metadata', 'updatedAt')})
        VALUES ('released-session', 'released-owner', 'released-tag', 'released-metadata', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('SessionSystemRecord')}
        (${columns('id', 'accountId', 'sessionId', 'namespace', 'kind', 'localId', 'content', 'updatedAt')})
        VALUES ('released-record', 'released-owner', 'released-session', 'fixture', 'note', 'one', '{"text":"retained record"}', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('SupporterRecord')}
        (${columns('id', 'accountId', 'code', 'publicNameSource', 'discordUserId', 'updatedAt')})
        VALUES ('released-supporter', 'released-owner', 'supporter-code', 'custom', '123456789', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('ContributorRecord')}
        (${columns('number', 'code', 'githubLogin', 'updatedAt')})
        VALUES (7, 'detached-contributor-code', 'original-contributor', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('AccountPushToken')}
        (${columns('id', 'accountId', 'token', 'androidActionPresentationV1', 'updatedAt')})
        VALUES ('released-push-token', 'released-owner', 'test-push-token', TRUE, CURRENT_TIMESTAMP)`);
    const readLedger = () => client.$queryRawUnsafe<{ migration_name: string; checksum: string }[]>(
        'SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
    );
    const originalLedger = await readLedger();
    expect(Object.fromEntries(originalLedger.map(row => [row.migration_name, row.checksum]))).toEqual(released.providers[provider]);

    await deploy();

    const upgradedLedger = await readLedger();
    expect(upgradedLedger.map(row => row.migration_name)).toEqual(await listMigrations(provider));
    expect(upgradedLedger.filter(row => Object.hasOwn(released.providers[provider], row.migration_name))).toEqual(originalLedger);
    expect(await client.account.findUniqueOrThrow({ where: { id: 'released-owner' }, select: {
        publicKey: true, pluginCollectionRows: true, legacySignInsRevoked: true,
    } })).toEqual({ publicKey: 'released-public-key', pluginCollectionRows: 0n, legacySignInsRevoked: false });
    expect(await client.session.findUniqueOrThrow({ where: { id: 'released-session' }, select: {
        accountId: true, metadata: true,
    } })).toEqual({ accountId: 'released-owner', metadata: 'released-metadata' });
    expect(await client.sessionSystemRecord.findUniqueOrThrow({ where: { id: 'released-record' }, select: {
        sessionId: true, ownerKind: true, version: true, content: true,
    } })).toEqual({ sessionId: 'released-session', ownerKind: 'host', version: 1, content: { text: 'retained record' } });
    expect(await client.$queryRawUnsafe(`SELECT ${columns('accountId', 'publicNameSource', 'discordUserId')}
        FROM ${quote('SupporterRecord')} WHERE ${quote('id')} = 'released-supporter'`))
        .toEqual([{ accountId: 'released-owner', publicNameSource: 'custom', discordUserId: '123456789' }]);
    expect(await client.$queryRawUnsafe(`SELECT ${columns('accountId', 'code', 'githubLogin')}
        FROM ${quote('ContributorRecord')} WHERE ${quote('number')} = 7`))
        .toEqual([{ accountId: null, code: 'detached-contributor-code', githubLogin: 'original-contributor' }]);
    expect(await client.$queryRawUnsafe(`SELECT ${columns('accountId', 'token')}
        FROM ${quote('AccountPushToken')} WHERE ${quote('id')} = 'released-push-token' AND ${quote('androidActionPresentationV1')} = TRUE`))
        .toEqual([{ accountId: 'released-owner', token: 'test-push-token' }]);
    await deploy();
    expect(await readLedger()).toEqual(upgradedLedger);
}

function deploySqlite(stage: string, databaseUrl: string) {
    return runSqliteMigrationDeploy({
        serverRoot,
        env: {
            DATABASE_URL: databaseUrl,
            HAPPY_SERVER_LIGHT_DATA_DIR: stage,
            HAPPIER_SQLITE_MIGRATIONS_DIR: join(providerRoot('sqlite'), 'migrations'),
        },
        runSchemaSync: async () => {},
    });
}

it('retains the original personal Artifact IDs, versions and content in both Account modes', async () => {
    const stage = await mkdtemp(join(tmpdir(), 'happier-released-artifacts-sqlite-'));
    const databasePath = join(stage, 'home.sqlite');
    const databaseUrl = 'file:' + databasePath;
    const client = await createDbMaintenanceClient('sqlite', databaseUrl);
    try {
        await stageMigrations('sqlite', stage, Object.keys(released.providers.sqlite));
        await applySqliteMigrations({ databasePath, migrationsDir: join(stage, 'migrations') });
        const keyPair = nacl.box.keyPair();
        const dataKey = randomBytes(32);
        const header = { v: 1, kind: 'artifact.legacy', title: 'Release notes' };
        const body = { body: 'Retained personal notes' };
        const e2eeEnvelope = sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'artifact',
            dataKey, recipientPublicKey: keyPair.publicKey, randomBytes });
        const fixtures = [
            { mode: 'e2ee', header: encryptWithDataKey(header, dataKey), body: encryptWithDataKey(body, dataKey), dataEncryptionKey: e2eeEnvelope },
            { mode: 'plain', header: Buffer.from(encodePlainArtifactStoredContent(header), 'base64'),
                body: Buffer.from(encodePlainArtifactStoredContent(body), 'base64'),
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') },
        ] as const;
        const retained = [];
        for (const fixture of fixtures) {
            const id = randomUUID();
            const accountId = `released-${fixture.mode}-owner`;
            const headerVersion = 2;
            const bodyVersion = 4;
            const seq = 6;
            await client.$executeRaw`INSERT INTO "Account" ("id", "encryptionMode", "updatedAt")
                VALUES (${accountId}, ${fixture.mode}, CURRENT_TIMESTAMP)`;
            await client.$executeRaw`INSERT INTO "Artifact"
                ("id", "accountId", "header", "body", "dataEncryptionKey", "headerVersion", "bodyVersion", "seq", "updatedAt")
                VALUES (${id}, ${accountId}, ${fixture.header}, ${fixture.body}, ${fixture.dataEncryptionKey},
                    ${headerVersion}, ${bodyVersion}, ${seq}, CURRENT_TIMESTAMP)`;
            retained.push({ id, accountId, headerVersion, bodyVersion, seq, fixture });
        }

        await deploySqlite(stage, databaseUrl);

        for (const { id, accountId, headerVersion, bodyVersion, seq, fixture } of retained) {
            const artifact = await client.artifact.findUniqueOrThrow({ where: { id }, select: {
                id: true, accountId: true, header: true, body: true, dataEncryptionKey: true,
                headerVersion: true, bodyVersion: true, seq: true, account: { select: { encryptionMode: true } },
            } });
            expect(artifact).toMatchObject({ id, accountId, headerVersion, bodyVersion, seq,
                account: { encryptionMode: fixture.mode } });
            expect(Buffer.from(artifact.header)).toEqual(Buffer.from(fixture.header));
            expect(Buffer.from(artifact.body)).toEqual(Buffer.from(fixture.body));
            expect(Buffer.from(artifact.dataEncryptionKey)).toEqual(Buffer.from(fixture.dataEncryptionKey));
            if (fixture.mode === 'plain') {
                expect(decodePlainArtifactStoredContent(artifact.header)).toEqual(header);
                expect(decodePlainArtifactStoredContent(artifact.body)).toEqual(body);
            } else {
                const opened = openEncryptedDataKeyEnvelopeV1({ envelope: artifact.dataEncryptionKey,
                    recipientSecretKeyOrSeed: keyPair.secretKey });
                if (!opened) throw new Error('The released Artifact data key did not open');
                expect(decryptWithDataKey(artifact.header, opened)).toEqual(header);
                expect(decryptWithDataKey(artifact.body, opened)).toEqual(body);
            }
        }
    } finally {
        await client.$disconnect();
        await rm(stage, { recursive: true, force: true });
    }
}, 120_000);

it('upgrades a populated released Home through SQLite deploy and preserves its data', async () => {
    const stage = await mkdtemp(join(tmpdir(), 'happier-released-home-sqlite-'));
    const databasePath = join(stage, 'home.sqlite');
    const databaseUrl = 'file:' + databasePath;
    const client = await createDbMaintenanceClient('sqlite', databaseUrl);
    try {
        await stageMigrations('sqlite', stage, Object.keys(released.providers.sqlite));
        await applySqliteMigrations({ databasePath, migrationsDir: join(stage, 'migrations') });
        await proveUpgrade('sqlite', client, () => deploySqlite(stage, databaseUrl));
        expect(await client.$queryRawUnsafe('PRAGMA foreign_key_check')).toEqual([]);
    } finally {
        await client.$disconnect();
        await rm(stage, { recursive: true, force: true });
    }
}, 120_000);

it('recounts existing collection rows before later Account columns are present', async () => {
    const stage = await mkdtemp(join(tmpdir(), 'happier-collection-recount-sqlite-'));
    const databasePath = join(stage, 'home.sqlite');
    const databaseUrl = 'file:' + databasePath;
    const client = await createDbMaintenanceClient('sqlite', databaseUrl);
    try {
        const beforeRecount = (await listMigrations('sqlite')).filter(name => name < PLUGIN_COLLECTION_USAGE_EXPAND_MIGRATION);
        await stageMigrations('sqlite', stage, beforeRecount);
        await applySqliteMigrations({ databasePath, migrationsDir: join(stage, 'migrations') });
        const accountId = 'collection-owner';
        const contractId = 'retained-contract';
        const pluginId = 'example.collection';
        const collectionId = 'notes';
        const contractDigest = 'a'.repeat(43);
        const contentEnvelope = { t: 'plain', v: { body: 'retained note' } };
        await client.$executeRaw`INSERT INTO "Account" ("id", "updatedAt") VALUES (${accountId}, CURRENT_TIMESTAMP)`;
        await client.pluginCollectionContract.create({
            data: {
                id: contractId, pluginId, collectionId, contractDigest, schemaVersion: 1,
                normalizedSchema: { type: 'object', properties: {} }, indexes: [], relations: [], privacyProjection: [],
            },
            select: { id: true },
        });
        await client.pluginCollectionRow.create({
            data: { id: 'retained-row', accountId, pluginId, collectionId, contractDigest, contractId,
                rowId: 'note', schemaVersion: 1, revision: 1, contentEnvelope },
            select: { id: true },
        });

        await deploySqlite(stage, databaseUrl);

        const usage = await client.pluginCollectionUsage.findUniqueOrThrow({
            where: { accountId_pluginId_collectionId: { accountId, pluginId, collectionId } },
            select: { rows: true, encodedBytes: true },
        });
        expect(usage.rows).toBe(1n);
        expect(usage.encodedBytes).toBeGreaterThan(0n);
        expect(await client.account.findUniqueOrThrow({
            where: { id: accountId }, select: { pluginCollectionRows: true, pluginCollectionEncodedBytes: true },
        })).toEqual({ pluginCollectionRows: usage.rows, pluginCollectionEncodedBytes: usage.encodedBytes });
        expect(await client.pluginCollectionRow.findUniqueOrThrow({
            where: { id: 'retained-row' }, select: { contentEnvelope: true },
        })).toEqual({ contentEnvelope });
    } finally {
        await client.$disconnect();
        await rm(stage, { recursive: true, force: true });
    }
}, 120_000);

for (const provider of ['postgres', 'mysql'] as const) {
    const databaseUrl = process.env[provider === 'postgres' ? 'HAPPIER_TEST_POSTGRES_DATABASE_URL' : 'HAPPIER_TEST_MYSQL_DATABASE_URL'];
    (databaseUrl ? it : it.skip)(`upgrades a populated released Home through native ${provider} deploy and preserves its data`, async () => {
        const stage = await mkdtemp(join(tmpdir(), 'happier-released-home-' + provider + '-'));
        const name = 'released_home_' + randomUUID().replaceAll('-', '');
        const fixtureUrl = new URL(databaseUrl!);
        // The sequential fixture can have several maintenance pools open against the same MySQL server.
        if (provider === 'mysql') fixtureUrl.searchParams.set('connection_limit', '1');
        const admin = await createDbMaintenanceClient(provider, fixtureUrl.toString());
        const scoped = new URL(fixtureUrl);
        if (provider === 'postgres') scoped.searchParams.set('schema', name);
        else scoped.pathname = '/' + name;
        const client = await createDbMaintenanceClient(provider, scoped.toString());
        const env = { ...process.env, DATABASE_URL: scoped.toString(), DIRECT_URL: '', HAPPIER_DB_PROVIDER: provider };
        let created = false;
        try {
            await admin.$executeRawUnsafe(provider === 'postgres' ? `CREATE SCHEMA "${name}"`
                : `CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
            created = true;
            await stageMigrations(provider, stage, Object.keys(released.providers[provider]));
            await runPrismaMigrateCli({ serverRoot, schemaPath: join(stage, 'schema.prisma'), args: ['deploy'], env, quiet: true });
            await proveUpgrade(provider, client, async () => {
                if (provider === 'postgres') return runPostgresMigrationDeploy(env);
                vi.stubEnv('DATABASE_URL', env.DATABASE_URL);
                // The test owns this isolated database and has no competing writers.
                vi.stubEnv('HAPPIER_DB_MIGRATION_APPROVAL', MYSQL_VOICE_GRANT_PROVENANCE_MIGRATION);
                try {
                    await runMysqlMigrationDeployMain();
                } finally {
                    vi.unstubAllEnvs();
                }
            });
        } finally {
            await client.$disconnect();
            if (created) await admin.$executeRawUnsafe(provider === 'postgres' ? `DROP SCHEMA "${name}" CASCADE`
                : `DROP DATABASE \`${name}\``);
            await admin.$disconnect();
            await rm(stage, { recursive: true, force: true });
        }
    }, provider === 'mysql' ? 300_000 : 120_000);
}
