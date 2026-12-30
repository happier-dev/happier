import {
    hasSessionSystemRecordContractMigration,
    runSessionSystemRecordMigrationDeployment,
    SESSION_SYSTEM_RECORD_EXPAND_MIGRATION,
} from "@/app/session/systemRecords/sessionSystemRecordMigrationDeployment";
import { assertSampleMasterSecretHasAccounts, usesPublishedSampleMasterSecret } from "@/modules/serverMasterSecretSetup";
import type { DbProvider } from "@/config/databaseProvider";
import { log } from "@/utils/logging/log";

import { databaseUpgradeLines } from "@happier-dev/cli-common/systemTasks/interactiveTaskKinds";
import { readActivePrismaMigrationLedger, readFinishedPrismaMigrationNames, type CreatePrismaMigrationLedgerClient } from "./readPrismaMigrationLedger";
import { listMigrationDirectoryNames, type BackfilledMigrationStage } from "./backfilledMigrationDeployment";
import { recoverPostgresMergedMigration } from "./recoverPostgresMergedMigration";
import { UnsupportedServerMigrationPredecessorError } from "./unsupportedServerMigrationPredecessorError";

// All three catalogs in server 0.2.0 end with this migration (release commit 739fb368aaf).
const firstSupportedHomeMigration = "20260326130000_add_pending_queue_seq";
// SQLite starts the 0.3 migration before the expand step shared by all providers.
const firstV03HomeMigration = "20261220000001_v03_consolidated_part";

type DatabaseUpgradeProgress = Readonly<{
    startStep: (name: string) => boolean;
    onPrismaStdoutLine: (line: string) => void;
}>;

async function createDatabaseUpgradeProgress(input: BackfilledMigrationStage & Readonly<{
    provider: DbProvider;
    databaseUrl?: string;
    createClient?: CreatePrismaMigrationLedgerClient;
    accountsConfirmed: boolean;
}>): Promise<(DatabaseUpgradeProgress & { complete(): void }) | undefined> {
    if (!input.databaseUrl) return;
    const pending = await (async () => {
        const migrationNames = await listMigrationDirectoryNames(input.migrationsDir);
        const finished = await readFinishedPrismaMigrationNames({ ...input, migrationNames,
            ...(input.accountsConfirmed ? {} : { populatedOnly: true }) });
        return finished && migrationNames.filter(name => !finished.has(name));
    })().catch(() => null); // The migrator owns the actual connection and ledger errors.
    if (!pending?.length) return;

    const numbers = new Map(pending.map((name, index) => [name, index + 1]));
    const mysql = input.provider === "mysql";
    let started = false;
    const startStep = (name: string): boolean => {
        const step = numbers.get(name);
        if (step === undefined) return false;
        if (!started) {
            started = true;
            console.error(mysql ? databaseUpgradeLines.startMysql : databaseUpgradeLines.start);
        }
        console.error(databaseUpgradeLines.step(step, pending.length, mysql));
        return true;
    };
    return {
        startStep,
        onPrismaStdoutLine: line => {
            // The pinned Prisma schema engine sends this before running the migration SQL.
            const migration = /^Applying migration `([^`]+)`$/.exec(line.trim());
            if (!migration || !startStep(migration[1]!)) console.log(line);
        },
        complete: () => { if (started) console.error(databaseUpgradeLines.complete); },
    };
}

/** Reads only: a Home that these migrations can't upgrade is refused before anything changes. */
export async function assertSupportedMigrationPredecessor(input: Readonly<{
    provider: DbProvider;
    migrationsDir: string;
    databaseUrl?: string;
    createClient?: CreatePrismaMigrationLedgerClient;
}>): Promise<void> {
    const migrationNames = new Set(await listMigrationDirectoryNames(input.migrationsDir));
    if (!migrationNames.has(SESSION_SYSTEM_RECORD_EXPAND_MIGRATION)) return;
    const ledger = await readActivePrismaMigrationLedger(input);
    const finished = new Set(ledger.filter(step => step.finished).map(step => step.name));
    if (!ledger.length || finished.has(SESSION_SYSTEM_RECORD_EXPAND_MIGRATION)) return;
    if (ledger.some(step => !migrationNames.has(step.name))) {
        throw new UnsupportedServerMigrationPredecessorError(
            "The database contains an unrecognized migration. Nothing was changed. Use the Happier version that last upgraded this database.",
        );
    }
    // The SQLite migrator leaves an interrupted record beside the finished one of a later run.
    if (ledger.some(step => !finished.has(step.name) && step.name < firstV03HomeMigration)) {
        throw new UnsupportedServerMigrationPredecessorError(
            "A previous Happier migration did not finish. Nothing was changed. Recover the database with the previous Happier version before retrying.",
        );
    }
    if (!finished.has(firstSupportedHomeMigration)) {
        throw new UnsupportedServerMigrationPredecessorError(
            "This database is older than Happier 0.2. Nothing was changed. Upgrade it to Happier 0.2 before retrying.",
        );
    }
}

/** All server migration entry points apply the same application data backfills. */
export async function deployServerMigrations<T>(input: BackfilledMigrationStage & Readonly<{
    provider: DbProvider;
    databaseUrl?: string;
    env: NodeJS.ProcessEnv;
    createClient?: CreatePrismaMigrationLedgerClient;
    deploy: (stage: BackfilledMigrationStage, progress?: DatabaseUpgradeProgress) => Promise<T>;
}>): Promise<{ results: T[]; usesSampleMasterSecret: boolean }> {
    const usesSampleMasterSecret = usesPublishedSampleMasterSecret(input.env);
    if (usesSampleMasterSecret) {
        const { createDbMaintenanceClient } = await import("@/storage/prismaClientConstruction");
        const client = await createDbMaintenanceClient(input.provider, input.databaseUrl);
        let failed = false;
        try {
            await assertSampleMasterSecretHasAccounts(client);
        } catch (error) {
            failed = true;
            throw error;
        } finally {
            try {
                await client.$disconnect();
            } catch (error) {
                if (!failed) throw error;
                log({ module: 'server-keyring', level: 'warn' }, 'Could not close the master-secret setup check connection.');
            }
        }
    }

    if (input.databaseUrl) await assertSupportedMigrationPredecessor(input);

    const progress = await createDatabaseUpgradeProgress({ ...input, accountsConfirmed: usesSampleMasterSecret });
    const deployAll = async (): Promise<T[]> => {
        const results: T[] = [];
        await runSessionSystemRecordMigrationDeployment({
            ...input,
            isContractApplied: () => hasSessionSystemRecordContractMigration(input),
            runFinalContractBackfill: async () => {
                const { runSessionSystemRecordFinalContractBackfill } =
                    await import("@/app/session/systemRecords/sessionSystemRecordBackfillExecution");
                await runSessionSystemRecordFinalContractBackfill(input);
            },
            deploy: async stage => { results.push(await input.deploy(stage, progress)); },
        });
        return results;
    };
    // Reads the complete folder: a stopped step can be missing from the stage that Prisma refused.
    const recover = async (): Promise<boolean> => {
        const { provider, databaseUrl, migrationsDir, env } = input;
        if ((provider !== "postgres" && provider !== "pglite") || !databaseUrl) return false;
        try {
            return await recoverPostgresMergedMigration({ provider, databaseUrl, migrationRoot: migrationsDir, env });
        } catch {
            log({ module: 'server-migrations', level: 'warn' }, 'PostgreSQL migration recovery could not complete.');
            return false;
        }
    };
    let results: T[];
    try {
        results = await deployAll();
    } catch (error) {
        if (!await recover()) throw error;
        try {
            // From the start: a step that turns out to be committed must not get the backfill that precedes it.
            results = await deployAll();
        } catch (retryError) {
            // The retry left an open record again. Close it, or the released server can't start either.
            await recover();
            throw retryError;
        }
    }
    progress?.complete();
    return { results, usesSampleMasterSecret };
}
