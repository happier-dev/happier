import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { parseEnvToObject } from '../../../stack/scripts/utils/env/dotenv.mjs';
import { loadDevTargetsConfig } from '../../../stack/scripts/utils/dev_targets/config.mjs';
import { resolveStackEnvPath } from '../../../stack/scripts/utils/paths/paths.mjs';
import { applyRuntimeServerDatabaseEnv } from '../../../stack/scripts/utils/server/apply_runtime_server_database_env.mjs';
import { applyServerLightEnvDefaults } from '../../../stack/scripts/utils/server/apply_server_light_env_defaults.mjs';
import { resolveEffectiveDbProviderTransition } from '../../../stack/scripts/utils/server/effective_db_provider.mjs';
import { assertCanonicalManagedStackName } from '../../../stack/scripts/utils/stack/names.mjs';

const discord = '20261127131000_add_supporter_discord_user_id';
const restored = [
    '20261122100000_add_android_action_presentation',
    '20261129160000_add_supporter_contributor',
    '20261129170000_add_supporter_public_name_source',
    '20261130100000_separate_contributor_record',
    '20261201170000_add_contributor_code',
];
// 9cad664286b^ -> 9cad664286b. The schema checks below are specific to these exact bytes.
const checksums = {
    sqlite: {
        old: '06cf179e0ad1ec17a8137f47bf3d28b0c608b3aa48673b2f1ccfe9036386766f',
        released: '86451e7c26dfe48d4a92bd0ce0908f386f1d51e10ea9c71e3481fad6abb9b07e',
    },
    mysql: {
        old: 'de24c7130f110b2586bc529f94529260f2b22f146f59f9e5fb5cf5dc77d16873',
        released: '9502ee1611062b49673f56c2ee4b1a3d78d9c624a9ae4ce977c1244c27a4b317',
    },
};
const serverRoot = join(import.meta.dirname, '../..');
const migrations = [discord, ...restored];
const selectLedger = `SELECT id, migration_name, checksum, finished_at, rolled_back_at FROM _prisma_migrations
    WHERE migration_name IN (${migrations.map(() => '?').join(', ')})`;

class ReconciliationRefused extends Error {}

function requireFact(condition, message) {
    if (!condition) throw new ReconciliationRefused(message);
}

async function resolveTarget(stackName) {
    const { envPath, baseDir } = resolveStackEnvPath(stackName);
    requireFact(isAbsolute(baseDir), 'stack storage must be an absolute path on the server host');
    const stackDir = join(await realpath(dirname(baseDir)), stackName);
    requireFact(await realpath(envPath) === join(stackDir, 'env'), 'stack env must belong to the named stack');
    const env = parseEnvToObject(await readFile(envPath, 'utf8'));
    requireFact(Object.keys(env).length && (!env.HAPPIER_STACK_STACK || env.HAPPIER_STACK_STACK === stackName),
        'stack env identity differs from the requested stack');
    requireFact(/^(?:agent-)?qa-/.test(stackName) || env.HAPPIER_STACK_QA_DAEMON_TARGETS?.trim(),
        'stack is missing QA identity');
    requireFact(!env.HAPPIER_STACK_SHARED_DB_SOURCE_STACK?.trim() && !env.HAPPIER_STACK_SHARED_DB_SOURCE_ENV_FILE?.trim(),
        'shared database consumers must be reconciled by the database owner');
    const { config } = await loadDevTargetsConfig({ stackName, path: join(stackDir, 'dev-targets.json') });
    const placement = config.runtimePlacement?.server;
    requireFact(!placement || placement.mode === 'local', 'run against the named stack state on its server execution host');

    const serverComponentName = env.HAPPIER_STACK_SERVER_COMPONENT || 'happier-server-light';
    const target = resolveEffectiveDbProviderTransition({ nextServerComponentName: serverComponentName, env });
    requireFact(target.ok && Object.hasOwn(checksums, target.provider), 'requires a retained SQLite or MySQL QA database');
    if (target.provider === 'mysql') {
        const url = new URL(env.DATABASE_URL);
        requireFact(url.hostname && url.pathname.length > 1, 'MySQL requires an explicit database in the stack env');
        return { provider: target.provider, url };
    }

    requireFact(serverComponentName === 'happier-server-light', 'SQLite requires the server-light stack');
    applyServerLightEnvDefaults({ baseEnv: env, serverEnv: env, baseDir: stackDir });
    applyRuntimeServerDatabaseEnv({ env, serverDir: serverRoot });
    requireFact(/^file:(?:\/|[a-z]:[/\\])/iu.test(env.DATABASE_URL), 'SQLite requires an absolute stack database path');
    const fsUrl = new URL(env.DATABASE_URL);
    fsUrl.search = '';
    fsUrl.hash = '';
    const path = await realpath(fsUrl);
    const fromStack = relative(stackDir, path);
    requireFact(fromStack && !isAbsolute(fromStack) && fromStack !== '..' && !fromStack.startsWith(`..${sep}`)
        && (await stat(path)).isFile(), 'SQLite database must be an existing file inside the named stack');
    return { provider: target.provider, path };
}

async function readReleasedChecksums(provider) {
    const { providers } = JSON.parse(await readFile(new URL('../migrationsConsistency.released.json', import.meta.url), 'utf8'));
    const expected = providers[provider];
    requireFact(expected[discord] === checksums[provider].released, 'released checksum metadata differs');
    for (const name of migrations) {
        const sql = await readFile(join(serverRoot, 'prisma', provider, 'migrations', name, 'migration.sql'));
        requireFact(createHash('sha256').update(sql).digest('hex') === expected[name], `released SQL bytes differ for ${name}`);
    }
    return expected;
}

function readLedgerRow(rows, name, optional = false) {
    const matches = rows.filter(row => row.migration_name === name);
    if (optional && matches.length === 0) return;
    requireFact(matches.length === 1 && matches[0].finished_at != null && matches[0].rolled_back_at == null,
        `expected one finished, non-rolled-back ledger row for ${name}`);
    return matches[0];
}

async function reconcile({ provider, expected, readLedger, proveSchema, updateChecksum }) {
    const opposite = checksums[provider].old;
    const before = await readLedger();
    requireFact(before.every(row => migrations.includes(row.migration_name)), 'unexpected migration identity in ledger');
    const row = readLedgerRow(before, discord);
    requireFact(row.checksum === opposite || row.checksum === expected[discord], `unexpected checksum for ${discord}`);
    for (const name of restored) {
        // These five files were absent in the intermediate catalog. There is no old checksum to repair.
        const existing = readLedgerRow(before, name, true);
        requireFact(!existing || existing.checksum === expected[name], `unexpected checksum for ${name}`);
    }
    await proveSchema();
    if (row.checksum === expected[discord]) return false;
    requireFact(await updateChecksum(row.id, discord, opposite, expected[discord]) === 1,
        `guarded update did not change exactly one row for ${discord}`);
    const after = readLedgerRow(await readLedger(), discord);
    requireFact(after.id === row.id && after.checksum === expected[discord], `checksum readback differs for ${discord}`);
    return true;
}

async function reconcileSqlite(path, expected) {
    const db = new DatabaseSync(path);
    try {
        db.exec('BEGIN IMMEDIATE');
        try {
            const changed = await reconcile({
                provider: 'sqlite', expected, readLedger: () => db.prepare(selectLedger).all(...migrations),
                proveSchema() {
                    const table = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'SupporterRecord'").get()?.sql ?? '';
                    const column = db.prepare("SELECT type, [notnull], dflt_value, pk, hidden FROM pragma_table_xinfo('SupporterRecord') WHERE name = 'discordUserId'").get();
                    const index = db.prepare("SELECT [unique], origin, partial FROM pragma_index_list('SupporterRecord') WHERE name = 'SupporterRecord_discordUserId_key'").get();
                    const keys = db.prepare("SELECT name, coll, [desc] FROM pragma_index_xinfo('SupporterRecord_discordUserId_key') WHERE [key] = 1").all();
                    requireFact(column?.type === 'TEXT' && !column.notnull && column.dflt_value === null && !column.pk && !column.hidden
                        && /(?:\(|,)\s*(?:"discordUserId"|`discordUserId`|\[discordUserId\]|discordUserId)\s+TEXT\s*(?:,|\))/iu.test(table)
                        && [...table.matchAll(/\bdiscordUserId\b/giu)].length === 1
                        && index?.unique === 1 && index.origin === 'c' && index.partial === 0
                        && keys.length === 1 && keys[0].name === 'discordUserId' && keys[0].coll === 'BINARY' && keys[0].desc === 0,
                        'SQLite SupporterRecord schema differs from the released Discord migration');
                    requireFact(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = '_prisma_migrations'").get(),
                        'SQLite migration ledger has a trigger');
                },
                updateChecksum: (id, name, old, released) => db.prepare(`UPDATE _prisma_migrations SET checksum = ?
                    WHERE id = ? COLLATE BINARY AND migration_name = ? COLLATE BINARY AND checksum = ? COLLATE BINARY
                    AND finished_at IS NOT NULL AND rolled_back_at IS NULL`).run(released, id, name, old).changes,
            });
            db.exec('COMMIT');
            return changed;
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    } finally {
        db.close();
    }
}

async function reconcileMysql(url, expected) {
    const { createConnection } = await import('mariadb');
    url.protocol = 'mariadb:';
    if (!url.searchParams.has('allowPublicKeyRetrieval')) url.searchParams.set('allowPublicKeyRetrieval', 'true');
    const db = await createConnection(url.href);
    try {
        await db.beginTransaction();
        try {
            const changed = await reconcile({
                provider: 'mysql', expected, readLedger: () => db.query(`${selectLedger} FOR UPDATE`, migrations),
                async proveSchema() {
                    // Hold table metadata through commit so the proved column and index cannot change before the write.
                    await db.query('SELECT 1 FROM SupporterRecord LIMIT 0');
                    const [ledger] = await db.query(`SELECT ENGINE AS engine FROM information_schema.TABLES
                        WHERE TABLE_SCHEMA = DATABASE() AND BINARY TABLE_NAME = '_prisma_migrations'`);
                    requireFact(ledger?.engine === 'InnoDB', 'MySQL migration ledger must use InnoDB');
                    const columns = await db.query(`SELECT COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS defaultValue,
                        EXTRA AS extra, c.COLLATION_NAME = t.TABLE_COLLATION AS inheritedCollation
                        FROM information_schema.COLUMNS c JOIN information_schema.TABLES t USING (TABLE_SCHEMA, TABLE_NAME)
                        WHERE c.TABLE_SCHEMA = DATABASE() AND BINARY c.TABLE_NAME = 'SupporterRecord' AND BINARY COLUMN_NAME = 'discordUserId'`);
                    const keys = await db.query(`SELECT COLUMN_NAME AS name, NON_UNIQUE AS nonUnique, SUB_PART AS prefixLength,
                        COLLATION AS direction, INDEX_TYPE AS type, IS_VISIBLE AS visible
                        FROM information_schema.STATISTICS
                        WHERE TABLE_SCHEMA = DATABASE() AND BINARY TABLE_NAME = 'SupporterRecord'
                        AND BINARY INDEX_NAME = 'SupporterRecord_discordUserId_key'`);
                    const [table] = await db.query('SHOW CREATE TABLE SupporterRecord');
                    const [column] = columns;
                    const [key] = keys;
                    requireFact(columns.length === 1 && column.type === 'varchar(191)' && column.nullable === 'YES'
                        && column.defaultValue === null && column.extra === '' && Number(column.inheritedCollation) === 1
                        && [...table['Create Table'].matchAll(/\bdiscordUserId\b/giu)].length === 2
                        && keys.length === 1 && key.name === 'discordUserId' && Number(key.nonUnique) === 0
                        && key.prefixLength === null && key.direction === 'A' && key.type === 'BTREE' && key.visible === 'YES',
                        'MySQL SupporterRecord schema differs from the released Discord migration');
                    const triggers = await db.query(`SELECT 1 FROM information_schema.TRIGGERS
                        WHERE EVENT_OBJECT_SCHEMA = DATABASE() AND BINARY EVENT_OBJECT_TABLE = '_prisma_migrations'`);
                    requireFact(triggers.length === 0, 'MySQL migration ledger has a trigger');
                },
                async updateChecksum(id, name, old, released) {
                    const result = await db.query(`UPDATE _prisma_migrations SET checksum = ?
                        WHERE BINARY id = ? AND BINARY migration_name = ? AND BINARY checksum = ?
                        AND finished_at IS NOT NULL AND rolled_back_at IS NULL`, [released, id, name, old]);
                    return result.affectedRows;
                },
            });
            await db.commit();
            return changed;
        } catch (error) {
            await db.rollback();
            throw error;
        }
    } finally {
        await db.end();
    }
}

try {
    const [option, requested, ...extra] = process.argv.slice(2);
    requireFact(option === '--stack' && requested && !extra.length,
        'usage: node apps/server/scripts/migrations/reconcileReleasedHistory.mjs --stack <qa-stack>');
    const stackName = assertCanonicalManagedStackName(requested, 'QA');
    requireFact(stackName !== 'main' && !stackName.startsWith('repo-'), 'requires an owner-managed QA stack');
    const target = await resolveTarget(stackName);
    const expected = await readReleasedChecksums(target.provider);
    const changed = target.provider === 'sqlite' ? await reconcileSqlite(target.path, expected)
        : await reconcileMysql(target.url, expected);
    console.log(`[released-history] ${stackName} ${target.provider} ${discord}: ${changed ? 'reconciled' : 'already reconciled'} ${expected[discord]}`);
} catch (error) {
    // Driver errors can include SQL or connection details. Report the provider error code only.
    const reason = error instanceof ReconciliationRefused ? error.message
        : typeof error?.code === 'string' ? error.code : 'target or database verification failed';
    console.error(`[released-history] refused: ${reason}`);
    process.exitCode = 1;
}
