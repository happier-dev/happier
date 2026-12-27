import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderPrismaCompatibleSqliteDatabaseUrl } from "@happier-dev/cli-common/firstPartyRuntime/server";
import {
    createServerLightTemplateCacheKey,
    prepareCachedDataDir,
    resolveServerLightTemplateCacheRoot,
} from "../../../../packages/tests/src/testkit/process/serverLightTemplateCache.mjs";
import { resolveSqliteMigrationsDir } from "@/flavors/light/sqliteMigrations";

import { applyLightDefaultEnv, ensureHandyMasterSecret } from "@/flavors/light/env";
import { initEncrypt } from "@/modules/encrypt";
import { initFilesLocalFromEnv, loadFiles } from "@/storage/blob/files";
import { db, initDbSqlite, shutdownDbClient } from "@/storage/db";
import { applyEnvValues, restoreEnv as restoreSnapshotEnv, snapshotEnv, type EnvValues } from "./env";

/** Cross-program fixtures mint genuine tokens without compiling server auth in the caller. */
export async function createAccountTokenForTests(accountId: string, options: Readonly<{
    kind: 'account' | 'terminal';
    authority: 'present_user' | 'account_automation';
    signIn?: 'new';
}>): Promise<string> {
    const { signIn = { none: 'readiness' } as const, ...provenance } = options;
    const authSource = '@/app/auth/auth';
    // The loaded server module is the real token issuer at this testkit boundary.
    const { vi } = await import('vitest');
    const { auth } = await vi.importActual<{ auth: {
        createToken(accountId: string, extras: undefined, input: typeof provenance & { signIn: typeof signIn }): Promise<string>;
    } }>(authSource);
    return auth.createToken(accountId, undefined, { ...provenance, signIn });
}

export type LightSqliteHarness = {
    readonly baseDir: string;
    readonly dbPath: string;
    readonly envBase: NodeJS.ProcessEnv;
    restoreEnv: () => void;
    resetEnv: (overrides?: EnvValues) => NodeJS.ProcessEnv;
    resetDbTables: (fns: Array<() => Promise<unknown>>) => Promise<void>;
    close: () => Promise<void>;
};

export type LightSqliteSetupPhase =
    | 'sqlite_storage_prepare_started'
    | 'sqlite_storage_prepare_returned'
    | 'sqlite_migration_started'
    | 'sqlite_migration_returned'
    | 'sqlite_prisma_init_started'
    | 'sqlite_prisma_init_returned'
    | 'sqlite_prisma_connect_started'
    | 'sqlite_prisma_connect_returned'
    | 'sqlite_auth_init_started'
    | 'sqlite_auth_init_returned';

export type LightSqliteHarnessOptions = Readonly<{
    onSqliteStatementAttempt?: (sql: string) => void;
    observeSetup?: (phase: LightSqliteSetupPhase) => void;
    tempDirPrefix: string;
    tempDirBase?: string;
    sqliteConnectionLimit?: number;
    initAuth?: boolean;
    /** Defaults to a persisted Home identity, as a started Home has. Identity lifecycle specs opt out. */
    homeIdentity?: false;
    initEncrypt?: boolean;
    initFiles?: boolean;
    env?: EnvValues;
}>;

async function runSqliteMigrations(params: { databasePath: string; migrationsDir: string;
    observeSetup?: LightSqliteHarnessOptions['observeSetup'];
}): Promise<void> {
    params.observeSetup?.('sqlite_migration_started');
    try {
        const { applySqliteMigrations } = await import('../../scripts/prismaMigrations');
        // A fresh template has no existing rows to backfill or audit.
        await applySqliteMigrations({ databasePath: params.databasePath, migrationsDir: params.migrationsDir });
    } catch (cause) {
        throw new Error('sqlite migration deploy failed', { cause });
    } finally {
        params.observeSetup?.('sqlite_migration_returned');
    }
}

export async function createLightSqliteHarness(options: LightSqliteHarnessOptions): Promise<LightSqliteHarness> {
    const envBackup = snapshotEnv();
    const tempDirBase = typeof options.tempDirBase === "string" && options.tempDirBase.trim().length > 0
        ? options.tempDirBase
        : tmpdir();
    const baseDir = await mkdtemp(join(tempDirBase, options.tempDirPrefix));
    const dbPath = join(baseDir, "happier-server-light.sqlite");
    try {
        applyEnvValues({
            HAPPIER_DB_PROVIDER: "sqlite",
            HAPPY_DB_PROVIDER: "sqlite",
            DATABASE_URL: renderPrismaCompatibleSqliteDatabaseUrl({
                dbPath,
                platform: process.platform,
                ...(options.sqliteConnectionLimit !== undefined
                    ? { sqlite: { connectionLimit: options.sqliteConnectionLimit } }
                    : {}),
            }),
            HAPPY_SERVER_LIGHT_DATA_DIR: baseDir,
            HAPPIER_SERVER_LIGHT_DATA_DIR: baseDir,
            ...options.env,
        });
        applyLightDefaultEnv(process.env);
        await ensureHandyMasterSecret(process.env);
        const envBase = snapshotEnv();

        options.observeSetup?.('sqlite_storage_prepare_started');
        const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
        const migrationsDir = resolveSqliteMigrationsDir(envBase, '') || join(serverRoot, 'prisma', 'sqlite', 'migrations');
        const templateKey = await createServerLightTemplateCacheKey({
            rootDir: resolve(serverRoot, '../..'),
            provider: 'sqlite',
            migrationsDir,
        });
        await prepareCachedDataDir({
            cacheRootDir: resolveServerLightTemplateCacheRoot(resolve(serverRoot, '../..')),
            templateKey,
            targetDir: baseDir,
            buildTemplateInto: async (templateDataDir) => {
                await runSqliteMigrations({
                    databasePath: join(templateDataDir, 'happier-server-light.sqlite'),
                    migrationsDir,
                    observeSetup: options.observeSetup,
                });
            },
        });
        options.observeSetup?.('sqlite_storage_prepare_returned');
        options.observeSetup?.('sqlite_prisma_init_started');
        await initDbSqlite({ onSqliteStatementAttempt: options.onSqliteStatementAttempt });
        options.observeSetup?.('sqlite_prisma_init_returned');
        options.observeSetup?.('sqlite_prisma_connect_started');
        await db.$connect();
        options.observeSetup?.('sqlite_prisma_connect_returned');
        if (options.homeIdentity !== false) {
            // startServer.ts establishes the Home identity before routes run. Persist it without
            // warming the process cache, so a case's later identity pin keeps its precedence.
            const identity = await import("@/app/serverIdentity/serverIdentity");
            await db.simpleCache.create({ data: { key: identity.SERVER_IDENTITY_CACHE_KEY,
                value: identity.readPinnedServerIdentityId(process.env) ?? `srv_${randomUUID().replaceAll('-', '')}` } });
        }

        if (options.initAuth) {
            options.observeSetup?.('sqlite_auth_init_started');
            const { auth } = await import("@/app/auth/auth");
            await auth.init();
            options.observeSetup?.('sqlite_auth_init_returned');
        }
        if (options.initEncrypt) {
            await initEncrypt();
        }
        if (options.initFiles) {
            initFilesLocalFromEnv(process.env);
            await loadFiles();
        }

        const restoreEnv = () => {
            restoreSnapshotEnv(envBase);
        };

        const resetEnv = (overrides: EnvValues = {}) => {
            restoreEnv();
            applyEnvValues(overrides);
            return snapshotEnv();
        };

        const resetDbTables = async (fns: Array<() => Promise<unknown>>) => {
            for (const fn of fns) {
                await fn().catch(() => {});
            }
        };

        const close = async () => {
            await shutdownDbClient();
            restoreSnapshotEnv(envBackup);
            await rm(baseDir, { recursive: true, force: true });
        };

        return { baseDir, dbPath, envBase, restoreEnv, resetEnv, resetDbTables, close };
    } catch (error) {
        try {
            await shutdownDbClient();
        } catch {
            // ignore cleanup disconnect errors
        }
        restoreSnapshotEnv(envBackup);
        try {
            await rm(baseDir, { recursive: true, force: true });
        } catch {
            // ignore cleanup delete errors
        }
        throw error;
    }
}
