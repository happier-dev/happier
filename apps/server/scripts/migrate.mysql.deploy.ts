import { deployServerMigrations } from "../sources/migrations/deployServerMigrations";
import { readServerMigrationPredecessorMessage } from "../sources/migrations/unsupportedServerMigrationPredecessorError";
import { pathToFileURL } from "node:url";

import { createDbMaintenanceClient } from "../sources/storage/db";
import { resolveServerWorkspaceRoot } from "./prismaCli";
import { runPrismaMigrateCli } from "./prismaMigrateCli";
import { join } from "node:path";
import { runMysqlMigrationDeploy, type MysqlMigrationAdmissionDatabase } from "../sources/migrations/mysqlMigrationAdmission";

export async function runMysqlMigrationDeployMain(): Promise<void> {
    const env: NodeJS.ProcessEnv = { ...process.env };
    const serverRoot = resolveServerWorkspaceRoot(import.meta.url);
    const migrationsDir = join(serverRoot, "prisma", "mysql", "migrations");
    const prisma = await createDbMaintenanceClient("mysql");
    const database: MysqlMigrationAdmissionDatabase = {
        query: (sql, ...values) => prisma.$queryRawUnsafe<ReadonlyArray<Record<string, unknown>>>(sql, ...values),
    };
    try {
        await runMysqlMigrationDeploy({
            database,
            migrationsDir,
            deploy: async () => {
                await deployServerMigrations({
                    provider: "mysql",
                    databaseUrl: String(env.DATABASE_URL ?? "").trim(),
                    env,
                    migrationsDir,
                    schemaPath: join(serverRoot, "prisma", "mysql", "schema.prisma"),
                    deploy: (stage, progress) => runPrismaMigrateCli({ serverRoot, schemaPath: stage.schemaPath!, args: ["deploy"], env, onStdoutLine: progress?.onPrismaStdoutLine }),
                });
            },
        });
    } finally {
        await prisma.$disconnect();
    }
}

const invokedAsMain =
    process.argv[1] !== undefined
    && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedAsMain) {
    void runMysqlMigrationDeployMain().catch((error: unknown) => {
        console.error(readServerMigrationPredecessorMessage(error) ?? error);
        process.exit(1);
    });
}
