import { assertSupportedMigrationPredecessor, deployServerMigrations } from "../../sources/migrations/deployServerMigrations";
import {
    inspectPgliteFormat,
    readPgliteFormat,
    RELAY_RUNTIME_IRREVERSIBLE_MIGRATIONS,
} from '@happier-dev/cli-common/firstPartyRuntime/server';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { openPgliteMigrationSession } from '../pgliteMigrationSession';
import { readForwardRecoveryUpdaterRefusal } from '../../sources/app/runtime/updaterMigrationAdmission';
import { runMysqlMigrationDeploy } from '../../sources/migrations/mysqlMigrationAdmission';
import type { DbProvider } from '../../sources/config/databaseProvider';
import {
    assertPrismaMigrationName,
    hasFinishedPrismaMigration,
    readFinishedPrismaMigrationNames,
    type CreatePrismaMigrationLedgerClient,
} from '../../sources/migrations/readPrismaMigrationLedger';
import type { AdmitPglitePg17 } from '../../sources/storage/restorePglitePg17';
import { resolveMigrationEnv } from '../migrationEnv';

export interface FullRuntimeMigrationProcessBoundary {
    spawn(command: string, args: string[], options: {
        cwd: string;
        env: NodeJS.ProcessEnv;
        stdio: 'inherit';
        onStdoutLine?: (line: string) => void;
    }): Promise<{
        error?: Error;
        status: number | null;
        signal: NodeJS.Signals | null;
    }>;
}

interface FullRuntimeMigrationOptions {
    executablePath: string;
    env: NodeJS.ProcessEnv;
    processBoundary?: FullRuntimeMigrationProcessBoundary;
    pgliteBoundary?: FullRuntimePgliteBoundary;
    createClient?: CreatePrismaMigrationLedgerClient;
}

interface FullRuntimeMigrationLedgerCheckOptions {
    env: NodeJS.ProcessEnv;
    migrationName: string;
    createClient?: CreatePrismaMigrationLedgerClient;
    pgliteBoundary?: FullRuntimePgliteBoundary;
}

export interface FullRuntimePgliteBoundary {
    open(env: NodeJS.ProcessEnv, admitDatabase?: (databaseDir: string) => Promise<void>, admitPg17?: AdmitPglitePg17): Promise<Readonly<{
        databaseUrl: string;
        close(): Promise<void>;
    }>>;
}

function normalizeProvider(env: NodeJS.ProcessEnv): DbProvider {
    const rawProvider = String(env.HAPPIER_DB_PROVIDER ?? env.HAPPY_DB_PROVIDER ?? '').trim().toLowerCase();
    if (rawProvider === 'postgres' || rawProvider === 'postgresql') return 'postgres';
    if (rawProvider === 'mysql') return 'mysql';
    if (rawProvider === 'pglite') return 'pglite';
    if (rawProvider === 'sqlite') return 'sqlite';
    throw new Error(`[happier-server-migrate] unsupported database provider: ${rawProvider || '<empty>'}`);
}

/** Thrown inside the opening of a PGlite database that can't hold the migration, so that it stays unopened. */
class MigrationKnownAbsent extends Error {}

/** Looks only: a missing database isn't made, and one in the old format isn't converted. */
async function admitPgliteLedgerRead(databaseDir: string, migrationName: string): Promise<void> {
    const format = await inspectPgliteFormat(databaseDir);
    if (format === '19') return;
    // The migrations that end the way back came with PG19. A PG17 database can hold any other.
    if (format === null || RELAY_RUNTIME_IRREVERSIBLE_MIGRATIONS.some(({ name }) => name === migrationName)) {
        throw new MigrationKnownAbsent();
    }
    throw new Error(`[happier-server-migrate] cannot tell whether ${migrationName} is applied: ${databaseDir} is still in the PG17 format`);
}

export async function isFullRuntimeMigrationApplied({
    env,
    migrationName: rawMigrationName,
    createClient,
    pgliteBoundary = defaultPgliteBoundary,
}: FullRuntimeMigrationLedgerCheckOptions): Promise<boolean> {
    const provider = normalizeProvider(env);
    env = resolveMigrationEnv(env, provider);
    const migrationName = rawMigrationName.trim();
    assertPrismaMigrationName(migrationName);
    const configuredDatabaseUrl = String(env.DATABASE_URL ?? '').trim();
    if (provider !== 'pglite' && !configuredDatabaseUrl) {
        throw new Error('[happier-server-migrate] DATABASE_URL is required');
    }
    let pgliteSession: Awaited<ReturnType<FullRuntimePgliteBoundary['open']>> | null = null;
    try {
        if (provider === 'pglite') pgliteSession = await pgliteBoundary.open(env, (databaseDir) => admitPgliteLedgerRead(databaseDir, migrationName));
        const databaseUrl = pgliteSession?.databaseUrl ?? configuredDatabaseUrl;
        return await hasFinishedPrismaMigration({ provider, databaseUrl, migrationName, createClient });
    } catch (error) {
        if (error instanceof MigrationKnownAbsent) return false;
        throw error;
    } finally {
        await pgliteSession?.close();
    }
}

async function requirePath(path: string, kind: 'file' | 'directory'): Promise<void> {
    const info = await stat(path).catch(() => null);
    const valid = kind === 'file' ? info?.isFile() : info?.isDirectory();
    if (!valid) throw new Error(`[happier-server-migrate] missing artifact-local ${kind}: ${path}`);
}

const defaultProcessBoundary: FullRuntimeMigrationProcessBoundary = {
    spawn(command, args, { onStdoutLine, ...options }) {
        // PGlite serves Prisma's connection on this event loop while migrations run.
        return new Promise((complete) => {
            const child = spawn(command, args, {
                ...options,
                stdio: onStdoutLine ? ['inherit', 'pipe', 'inherit'] : options.stdio,
            });
            if (child.stdout && onStdoutLine) {
                createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', onStdoutLine);
            }
            child.once('error', (error) => complete({ error, status: null, signal: null }));
            child.once('close', (status, signal) => complete({ status, signal }));
        });
    },
};

const defaultPgliteBoundary: FullRuntimePgliteBoundary = {
    open: async (env, admitDatabase, admitPg17) => await openPgliteMigrationSession(env, { purpose: 'runtime:migrate', admitDatabase, admitPg17 }),
};

class PackagedPrismaMigrationFailure extends Error {
    readonly exitCode: number;

    constructor(exitCode: number) {
        super(`[happier-server-migrate] packaged Prisma exited with code ${exitCode}`);
        this.exitCode = exitCode;
    }
}

export async function runFullRuntimeMigration({
    executablePath,
    env,
    processBoundary = defaultProcessBoundary,
    pgliteBoundary = defaultPgliteBoundary,
    createClient,
}: FullRuntimeMigrationOptions): Promise<number> {
    const provider = normalizeProvider(env);
    env = resolveMigrationEnv(env, provider);
    if (provider === 'sqlite') {
        throw new Error('[happier-server-migrate] unsupported database provider: sqlite');
    }
    const configuredDatabaseUrl = String(env.DATABASE_URL ?? '').trim();
    if (provider !== 'pglite' && !configuredDatabaseUrl) {
        throw new Error('[happier-server-migrate] DATABASE_URL is required');
    }

    const artifactRoot = dirname(resolve(executablePath));
    const isWindowsArtifact = executablePath.toLowerCase().endsWith('.exe');
    const runnerPath = join(artifactRoot, 'runtime', isWindowsArtifact ? 'prisma-migrate.exe' : 'prisma-migrate');
    const schemaEnginePath = join(artifactRoot, 'runtime', isWindowsArtifact ? 'schema-engine.exe' : 'schema-engine');
    const schemaWasmPath = join(artifactRoot, 'runtime', 'prisma_schema_build_bg.wasm');
    const schemaPath = provider === 'mysql'
        ? join(artifactRoot, 'prisma', 'mysql', 'schema.prisma')
        : join(artifactRoot, 'prisma', 'schema.prisma');
    const migrationRoot = provider === 'mysql'
        ? join(artifactRoot, 'prisma', 'mysql', 'migrations')
        : join(artifactRoot, 'prisma', 'migrations');
    const migrationLockPath = provider === 'mysql'
        ? join(artifactRoot, 'prisma', 'mysql', 'migrations', 'migration_lock.toml')
        : join(artifactRoot, 'prisma', 'migrations', 'migration_lock.toml');

    await Promise.all([
        requirePath(schemaPath, 'file'),
        requirePath(migrationRoot, 'directory'),
        requirePath(migrationLockPath, 'file'),
        requirePath(runnerPath, 'file'),
        requirePath(schemaEnginePath, 'file'),
        requirePath(schemaWasmPath, 'file'),
    ]);
    const refusal = readForwardRecoveryUpdaterRefusal(env);
    const released = (refusal || provider === 'mysql') ? await Promise.all(RELAY_RUNTIME_IRREVERSIBLE_MIGRATIONS.map(async ({ name }) => {
        const directory = await stat(join(migrationRoot, name)).catch(() => null);
        return directory?.isDirectory() ? name : null;
    })) : [];
    const migrationNames = released.filter((name) => name !== null);
    const pgliteSession = provider === 'pglite'
        ? await pgliteBoundary.open(env, refusal && migrationNames.length > 0
            ? async (databaseDir) => { if (await readPgliteFormat(databaseDir) !== '19') throw refusal; } : undefined,
            createLedgerClient => assertSupportedMigrationPredecessor({ provider, migrationsDir: migrationRoot, createClient: createLedgerClient }))
        : null;
    const databaseUrl = pgliteSession?.databaseUrl ?? configuredDatabaseUrl;
    const deploy = async (stageSchemaPath: string, onStdoutLine?: (line: string) => void): Promise<void> => {
        const completion = await processBoundary.spawn(runnerPath, ['migrate', 'deploy', '--schema', stageSchemaPath], {
            cwd: artifactRoot,
            env: {
                ...env,
                DATABASE_URL: databaseUrl,
                HAPPIER_DB_PROVIDER: provider,
                PRISMA_SCHEMA_ENGINE_BINARY: schemaEnginePath,
            },
            stdio: 'inherit',
            ...(onStdoutLine ? { onStdoutLine } : {}),
        });
        if (completion.error) {
            throw new Error(`[happier-server-migrate] failed to launch packaged Prisma: ${completion.error.message}`);
        }
        if (completion.status === 0 && completion.signal === null) return;
        if (typeof completion.status === 'number' && completion.status !== 0) {
            throw new PackagedPrismaMigrationFailure(completion.status);
        }
        throw new PackagedPrismaMigrationFailure(1);
    };

    try {
        if (migrationNames.length > 0) {
            const finished = await readFinishedPrismaMigrationNames({ provider, databaseUrl, migrationNames, createClient });
            if (migrationNames.some((name) => !finished?.has(name))) {
                if (refusal) throw refusal;
            }
        }
        const deployAll = async (): Promise<void> => { await deployServerMigrations({
            migrationsDir: migrationRoot,
            schemaPath,
            provider,
            databaseUrl,
            env,
            createClient,
            deploy: (stage, progress) => deploy(stage.schemaPath!, progress?.onPrismaStdoutLine),
        }); };
        if (provider !== 'mysql') {
            await deployAll();
            return 0;
        }
        const openClient = createClient ?? (await import('../../sources/storage/prismaClientConstruction')).createDbMaintenanceClient;
        const client = await openClient(provider, databaseUrl);
        try {
            await runMysqlMigrationDeploy({
                database: { query: async (sql, ...values) => await client.$queryRawUnsafe(sql, ...values) },
                migrationsDir: migrationRoot,
                deploy: deployAll,
            });
        } finally {
            await client.$disconnect();
        }
        return 0;
    } catch (error) {
        if (error instanceof PackagedPrismaMigrationFailure) {
            return error.exitCode;
        }
        throw error;
    } finally {
        await pgliteSession?.close();
    }
}

const isMain = (import.meta as ImportMeta & { main?: boolean }).main === true;
if (isMain) {
    const migrationCheckPrefix = '--is-migration-applied=';
    const migrationCheckArg = process.argv.slice(2).find((arg) => arg.startsWith(migrationCheckPrefix));
    const operation = migrationCheckArg
        ? isFullRuntimeMigrationApplied({
            env: process.env,
            migrationName: migrationCheckArg.slice(migrationCheckPrefix.length),
        }).then((applied) => applied ? 0 : 3)
        : runFullRuntimeMigration({ executablePath: process.execPath, env: process.env });
    operation
        .then((code) => { process.exitCode = code; })
        .catch((error: unknown) => {
            console.error(error instanceof Error ? error.message : String(error));
            process.exitCode = 1;
        });
}
