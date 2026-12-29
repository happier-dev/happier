import { requireDbProviderFromEnv, type DbProvider } from '../sources/storage/prisma';
import { runCommand } from './runCommand';
import { pathToFileURL } from 'node:url';
import { resolveMigrationEnv } from './migrationEnv';

const MIGRATION_SCRIPT_BY_PROVIDER: Readonly<Record<DbProvider, string>> = Object.freeze({
    postgres: 'migrate:full:deploy',
    mysql: 'migrate:mysql:deploy',
    pglite: 'migrate:light:deploy',
    sqlite: 'migrate:sqlite:deploy',
});

export function resolveMigrationDeployScript(env: NodeJS.ProcessEnv): string {
    const provider = requireDbProviderFromEnv(env, 'postgres');
    return MIGRATION_SCRIPT_BY_PROVIDER[provider];
}

async function main(): Promise<void> {
    const env = resolveMigrationEnv(process.env, requireDbProviderFromEnv(process.env, 'postgres'));
    await runCommand('pnpm', ['--silent', 'run', resolveMigrationDeployScript(env)], env);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
    });
}
