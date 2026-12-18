import { createHash, randomUUID } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readApprovalProfileArtifactV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { decodeAutomationSessionLifecycleConfiguration } from '../../sources/app/automations/automationSessionLifecycleConfigurationCodec';

import { applyPostgresMigrations, applySqliteMigrations } from '../prismaMigrations';
import { runPrismaMigrateCli } from '../prismaMigrateCli';
import { decodeAutomationRunCause, type CauseRow } from '../../sources/app/automations/automationRunCauseCodec';

const serverRoot = join(import.meta.dirname, '../..');
const previousMigration = '20261209082500_cloud_machine_default_access';
const migrationId = '20261209101500_automation_run_attention_kind';
type Provider = 'postgres' | 'sqlite' | 'mysql';
interface Database {
    execute(sql: string): Promise<unknown>;
    query(sql: string): Promise<Record<string, unknown>[]>;
}

async function readCorrection(provider: Provider): Promise<string> {
    const root = join(serverRoot, 'prisma', ...(provider === 'postgres' ? [] : [provider]), 'migrations', migrationId);
    return readFile(join(root, 'migration.sql'), 'utf8');
}

async function proveUpgrade(provider: Provider, db: Database, upgrade: () => Promise<unknown>) {
    const q = (name: string) => provider === 'mysql' ? `\`${name}\`` : `"${name}"`;
    const insert = async (table: string, values: Readonly<Record<string, string | number | null>>) => {
        const literal = (value: string | number | null) => value === null ? 'NULL'
            : typeof value === 'number' ? String(value) : `'${value.replaceAll("'", "''")}'`;
        await db.execute(`INSERT INTO ${q(table)} (${Object.keys(values).map(q)}) VALUES (${Object.values(values).map(literal)})`);
    };
    await insert('Account', { id: 'attention-upgrade-owner', publicKey: 'attention-upgrade-owner', updatedAt: '2026-11-17' });
    await insert('Automation', { id: 'attention-upgrade-workflow', accountId: 'attention-upgrade-owner', name: 'retained',
        templateCiphertext: 'opaque workflow', updatedAt: '2026-11-17' });
    // Pre-target schema/producer basis: 7f911f4c96cd303d125c20bbd1ea159d59dbd09a,
    // approvalProfileArtifactV1.ts and automationTriggerDefinition.ts. These are
    // retained 0.3 development shapes, not a released 0.2 upgrade fixture.
    await insert('AutomationTrigger', { id: 'retained-trigger', automationId: 'attention-upgrade-workflow',
        kind: 'sessionLifecycle', sessionLifecycleEventsJson: '["userActionRequired"]',
        sessionLifecyclePolicyKind: 'everyMatch', updatedAt: '2026-11-17' });
    const profile = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
        profile: { name: 'Retained profile', approvalWaivedSurfaces: { 'session.list': ['agent'] } } };
    const binaryLiteral = (value: string) => {
        const hex = Buffer.from(value).toString('hex');
        return provider === 'postgres' ? `decode('${hex}','hex')` : `X'${hex}'`;
    };
    const artifactHeader = binaryLiteral(JSON.stringify({ kind: profile.kind, name: profile.profile.name }));
    const artifactBody = binaryLiteral(JSON.stringify(profile));
    const artifactKey = binaryLiteral('opaque-key-fixture');
    await db.execute(`INSERT INTO ${q('Artifact')} (${['id', 'accountId', 'kind', 'header', 'body', 'dataEncryptionKey', 'updatedAt'].map(q)})
        VALUES ('retained-profile','attention-upgrade-owner','${APPROVAL_PROFILE_ARTIFACT_KIND_V1}',${artifactHeader},${artifactBody},${artifactKey},'2026-11-17')`);
    const run = { accountId: 'attention-upgrade-owner', automationId: 'attention-upgrade-workflow', state: 'succeeded',
        causeKind: 'trigger', causeTriggerKind: 'sessionLifecycle', triggerId: 'retained-trigger', causeTriggerRevision: 2,
        causeOccurredAt: '2026-11-17', causeSessionLifecycleEvent: 'parentTurnCompleted', causeSourceSessionId: 'source-session',
        causeSourceTurnId: 'source-turn', causeSessionLifecyclePolicyKind: 'everyMatch',
        scheduledAt: '2026-11-17', dueAt: '2026-11-17', updatedAt: '2026-11-17' };
    // Retain pre-attention-kind Runs from several existing trigger families.
    await insert('AutomationRun', { ...run, id: 'retained-completed', occurrenceKey: 'completed-occurrence' });
    await insert('AutomationRun', { ...run, id: 'retained-question',
        occurrenceKey: createHash('sha256').update('retained-question').digest('base64url'),
        causeSessionLifecycleEvent: 'userActionRequired', causeSessionLifecycleRequestId: 'legacy-question',
        causeSessionLifecycleRequestKind: 'user_action' });
    await insert('AutomationRunEvent', { id: 'retained-event', runId: 'retained-completed', type: 'succeeded' });
    await insert('WorkflowRunInvocation', { id: 'retained-invocation', runId: 'retained-completed', sequence: 0,
        memberOrdinal: 0, contentEnvelope: 'opaque invocation', updatedAt: '2026-11-17' });
    await insert('AutomationRun', { ...run, id: 'retained-action', occurrenceKey: 'action-occurrence',
        causeTriggerKind: 'action', causeSessionLifecycleEvent: null, causeSourceSessionId: null,
        causeSourceTurnId: null, causeSessionLifecyclePolicyKind: null, causeActionEvidenceJson: '{"actionId":"session.stop"}' });
    await insert('AutomationRun', { ...run, id: 'retained-presence', occurrenceKey: 'presence-occurrence',
        causeTriggerKind: 'pluginEvent', causeSessionLifecycleEvent: null, causeSourceSessionId: null,
        causeSourceTurnId: null, causeSessionLifecyclePolicyKind: null, causeEventPluginId: 'happier.machine.services',
        causeEventLocalId: 'machine-offline', causeSourceSelectorId: 'presence-selector',
        causePluginEventEvidenceJson: '{"kind":"machinePresence","payload":{"transition":"offline"}}' });
    const bytes = provider === 'postgres' ? "decode('0001ff','hex')" : "X'0001FF'";
    await db.execute(`UPDATE ${q('AutomationRun')} SET ${q('resultEnvelopeBytes')}=${bytes},
        ${q('workflowCheckpointEnvelopeBytes')}=${bytes} WHERE ${q('id')}='retained-completed'`);
    const tables = ['Automation', 'AutomationTrigger', 'Artifact', 'AutomationRun', 'AutomationRunEvent', 'WorkflowRunInvocation'];
    const before = await Promise.all(tables.map(table => db.query(`SELECT * FROM ${q(table)} ORDER BY ${q('id')}`)));
    const metadata = provider === 'sqlite' ? await db.query(`SELECT type,name,sql FROM sqlite_master
        WHERE tbl_name='AutomationRun' AND type IN ('index','trigger') ORDER BY type,name`) : null;
    const foreignKeys = provider === 'sqlite' ? await db.query('PRAGMA foreign_key_list("AutomationRun")') : null;
    // A predecessor-schema control proves that the authored ALTER, rather than
    // db push or a current-schema fixture, introduces this persisted fact.
    await expect(db.query(`SELECT ${q('causeSessionLifecycleAttentionKind')} FROM ${q('AutomationRun')}`)).rejects.toThrow();
    await upgrade();
    for (const [index, table] of tables.entries()) {
        const rows = await db.query(`SELECT * FROM ${q(table)} ORDER BY ${q('id')}`);
        if (table === 'AutomationRun') {
            for (const row of rows) expect(row.causeSessionLifecycleAttentionKind).toBeNull();
            expect(rows.map(({ causeSessionLifecycleAttentionKind, ...retained }) => retained)).toEqual(before[index]);
        } else expect(rows).toEqual(before[index]);
    }
    if (provider === 'sqlite') {
        expect(await db.query(`SELECT type,name,sql FROM sqlite_master WHERE tbl_name='AutomationRun'
            AND type IN ('index','trigger') ORDER BY type,name`)).toEqual(metadata);
        expect(await db.query('PRAGMA foreign_key_list("AutomationRun")')).toEqual(foreignKeys);
    }
    const [retainedTrigger] = await db.query(`SELECT * FROM ${q('AutomationTrigger')} WHERE ${q('id')}='retained-trigger'`);
    // The raw SQL adapter is the genuine untyped database boundary in this fixture.
    const trigger = retainedTrigger as Parameters<typeof decodeAutomationSessionLifecycleConfiguration>[0];
    expect(decodeAutomationSessionLifecycleConfiguration(trigger)).toEqual({ definition: {
        kind: 'sessionLifecycle', events: ['userActionRequired'], policy: { kind: 'everyMatch' },
    }, remainingOccurrences: null });
    const [retainedProfile] = await db.query(`SELECT ${q('body')} FROM ${q('Artifact')} WHERE ${q('id')}='retained-profile'`);
    if (!(retainedProfile?.body instanceof Uint8Array)) throw new Error('Stored profile body unavailable');
    // This crosses stored bytes into the canonical opened-content reader. It
    // does not claim Account transport/decryption or released-producer coverage.
    expect(readApprovalProfileArtifactV1({ artifactId: 'retained-profile',
        header: { kind: profile.kind, name: profile.profile.name },
        body: new TextDecoder().decode(retainedProfile.body) })).toEqual(profile);
    const readQuestionCause = async () => {
        const [row] = await db.query(`SELECT * FROM ${q('AutomationRun')} WHERE ${q('id')}='retained-question'`);
        // Provider drivers expose dates differently at this genuine SQL boundary.
        const date = (value: unknown) => value instanceof Date ? value : new Date(String(value));
        return decodeAutomationRunCause({
            ...row,
            causeSourceProjectId: null,
            causeOccurredAt: date(row.causeOccurredAt),
            createdAt: date(row.createdAt),
        } as CauseRow);
    };
    const legacyCause = await readQuestionCause();
    expect(legacyCause).toMatchObject({ triggerKind: 'sessionLifecycle', evidence: {
        event: 'userActionRequired', requestId: 'legacy-question', requestKind: 'user_action',
    } });
    expect(legacyCause && 'evidence' in legacyCause ? legacyCause.evidence : null).not.toHaveProperty('attentionKind');
    await db.execute(`UPDATE ${q('AutomationRun')} SET ${q('causeSessionLifecycleAttentionKind')}='blocked' WHERE ${q('id')}='retained-question'`);
    expect(await db.query(`SELECT ${q('causeSessionLifecycleAttentionKind')} FROM ${q('AutomationRun')} WHERE ${q('id')}='retained-question'`))
        .toEqual([{ causeSessionLifecycleAttentionKind: 'blocked' }]);
    expect(await readQuestionCause()).toMatchObject({ evidence: { attentionKind: 'blocked' } });
    if (provider === 'sqlite') {
        expect(await db.query('PRAGMA foreign_key_check')).toEqual([]);
        expect(await db.query('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }]);
    }
}

describe('Attention-kind authored storage upgrade', () => {
    it.each(['sqlite', 'postgres'] as const)('applies authored attention-kind SQL and preserves retained rows on %s', async provider => {
        const scratch = await mkdtemp(join(tmpdir(), 'happier-attention-upgrade-migration-'));
        const migrationsDir = join(scratch, 'migrations');
        const databasePath = join(scratch, 'test.sqlite');
        const sqlite = provider === 'sqlite' ? new DatabaseSync(databasePath) : null;
        const postgres = provider === 'postgres' ? new PGlite() : null;
        const db: Database = {
            execute: async sql => sqlite ? sqlite.exec(sql) : postgres!.exec(sql),
            query: async sql => sqlite ? sqlite.prepare(sql).all() : (await postgres!.query<Record<string, unknown>>(sql)).rows,
        };
        const deploy = () => sqlite ? applySqliteMigrations({ databasePath, migrationsDir })
            : applyPostgresMigrations({ db: postgres!, migrationsDir });
        try {
            const root = join(serverRoot, 'prisma', ...(provider === 'postgres' ? [] : [provider]), 'migrations');
            for (const entry of await readdir(root, { withFileTypes: true })) {
                if (entry.isDirectory() && entry.name <= previousMigration) {
                    await cp(join(root, entry.name), join(migrationsDir, entry.name), { recursive: true });
                }
            }
            await deploy();
            if (sqlite) sqlite.exec('PRAGMA foreign_keys=ON');
            const ledger = await db.query('SELECT migration_name,checksum FROM _prisma_migrations ORDER BY migration_name');
            await proveUpgrade(provider, db, async () => {
                const sql = await readCorrection(provider);
                await mkdir(join(migrationsDir, migrationId), { recursive: true });
                await writeFile(join(migrationsDir, migrationId, 'migration.sql'), sql);
                await deploy();
            });
            const after = await db.query('SELECT migration_name,checksum FROM _prisma_migrations ORDER BY migration_name');
            expect(after.filter(row => row.migration_name !== migrationId)).toEqual(ledger);
            expect(await deploy()).toEqual({ applied: [] });
        } finally {
            sqlite?.close();
            await postgres?.close();
            await rm(scratch, { recursive: true, force: true });
        }
    }, 120_000);

    const provider = process.env.HAPPIER_DB_PROVIDER;
    const nativeUrl = process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID && (provider === 'postgres'
        ? process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL : provider === 'mysql' ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : undefined);
    it.skipIf(!nativeUrl)('applies authored attention-kind SQL on the disposable native engine and preserves retained rows', async () => {
        if ((provider !== 'postgres' && provider !== 'mysql') || !nativeUrl) throw new Error('Disposable database harness required');
        const { createDbMaintenanceClient } = await import('../../sources/storage/prisma');
        const scratch = await mkdtemp(join(tmpdir(), 'happier-attention-upgrade-mysql-'));
        const migrationsDir = join(scratch, 'migrations');
        const databaseName = `attention_kind_${randomUUID().replaceAll('-', '')}`;
        const targetUrl = new URL(nativeUrl);
        targetUrl.pathname = `/${databaseName}`;
        const admin = await createDbMaintenanceClient(provider, nativeUrl);
        const client = await createDbMaintenanceClient(provider, targetUrl.toString());
        const db: Database = { execute: sql => client.$executeRawUnsafe(sql),
            query: sql => client.$queryRawUnsafe<Record<string, unknown>[]>(sql) };
        // Reuse the canonical provider migration owner against an isolated database,
        // not the launcher's already-current template.
        const deploy = () => runPrismaMigrateCli({ serverRoot, schemaPath: join(scratch, 'schema.prisma'), args: ['deploy'],
            env: { ...process.env, DATABASE_URL: targetUrl.toString(), HAPPIER_DB_PROVIDER: provider }, quiet: false });
        let created = false;
        try {
            await admin.$executeRawUnsafe(provider === 'mysql'
                ? `CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
                : `CREATE DATABASE "${databaseName}"`);
            created = true;
            const root = join(serverRoot, 'prisma', ...(provider === 'postgres' ? [] : ['mysql']));
            await copyFile(join(root, 'schema.prisma'), join(scratch, 'schema.prisma'));
            await mkdir(migrationsDir, { recursive: true });
            await copyFile(join(root, 'migrations/migration_lock.toml'), join(migrationsDir, 'migration_lock.toml'));
            for (const entry of await readdir(join(root, 'migrations'), { withFileTypes: true })) {
                if (entry.isDirectory() && entry.name <= previousMigration) {
                    await cp(join(root, 'migrations', entry.name), join(migrationsDir, entry.name), { recursive: true });
                }
            }
            await deploy();
            const ledgerSql = 'SELECT migration_name,checksum FROM _prisma_migrations ORDER BY migration_name';
            const before = await db.query(ledgerSql);
            expect(before.at(-1)?.migration_name).toBe(previousMigration);
            await proveUpgrade(provider, db, async () => {
                await mkdir(join(migrationsDir, migrationId));
                await writeFile(join(migrationsDir, migrationId, 'migration.sql'), await readCorrection(provider));
                await deploy();
            });
            const after = await db.query(ledgerSql);
            expect(after.filter(row => row.migration_name !== migrationId)).toEqual(before);
            expect(after.at(-1)?.migration_name).toBe(migrationId);
            await deploy();
            expect(await db.query(ledgerSql)).toEqual(after);
        } finally {
            await client.$disconnect();
            if (created) await admin.$executeRawUnsafe(provider === 'mysql' ? `DROP DATABASE \`${databaseName}\`` : `DROP DATABASE "${databaseName}"`);
            await admin.$disconnect();
            await rm(scratch, { recursive: true, force: true });
        }
    // The full authored predecessor chain can take several minutes on MySQL.
    // Its canonical harness owns execution lifetime; wait for the migrator's exit
    // rather than interrupting it with this test's competing local deadline.
    }, 0);
});
