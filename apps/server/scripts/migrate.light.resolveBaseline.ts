import { mkdir, readdir } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { applyLightDefaultEnv } from '../sources/flavors/light/env';
import { resolveSqliteDatabaseFilePath } from '../sources/flavors/light/sqliteMigrations';
import { runCommand } from './runCommand';
import { resolveServerWorkspaceRoot } from './prismaCli';
import { runPrismaMigrateCli } from './prismaMigrateCli';
import { pathToFileURL } from 'node:url';

async function findBaselineMigrationDir(): Promise<string> {
    const entries = await readdir('prisma/sqlite/migrations', { withFileTypes: true });
    const dirs = entries
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
    const first = dirs[0];
    if (!first) {
        throw new Error('No prisma/sqlite/migrations/* directories found to use as a baseline.');
    }
    return first;
}

async function main() {
    const env: NodeJS.ProcessEnv = { ...process.env };
    applyLightDefaultEnv(env);

    const dataDir = env.HAPPY_SERVER_LIGHT_DATA_DIR ?? env.HAPPIER_SERVER_LIGHT_DATA_DIR!;
    await mkdir(dataDir, { recursive: true });

    await runCommand('pnpm', ['--silent', 'run', 'schema:sync', '--quiet'], env);

    // The deploy reads a relative address from this folder; Prisma would read it from its staged schema's.
    const databaseUrl = env.DATABASE_URL?.trim() ?? '';
    const databasePath = resolveSqliteDatabaseFilePath(databaseUrl);
    if (databasePath && !isAbsolute(databasePath)) {
        env.DATABASE_URL = databaseUrl.replace(databasePath, () => resolve(databasePath));
    }

    const baseline = await findBaselineMigrationDir();
    await runPrismaMigrateCli({
        serverRoot: resolveServerWorkspaceRoot(import.meta.url),
        schemaPath: 'prisma/sqlite/schema.prisma',
        args: ['resolve', '--applied', baseline],
        env,
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
