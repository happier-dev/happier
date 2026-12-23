// Apply one migration set through the app's own deploy owner.
// Run with cwd = <tree>/apps/server and the tree's source loader:
//   node --conditions=happier-source --import <tree>/packages/cli-common/registerSourceRuntime.mjs deploy.mjs
// It serves JSON requests, one per stdin line: {"provider","url","variant","raw"} and answers one
// JSON line each. `variant` holds schema.prisma + migrations/.
// raw=false: deployServerMigrations (ledger, checksums, SQLite preparation directives, the TS backfill
//            stages between EXPAND and CONTRACT) - what a real server deploy does.
// raw=true:  only the per-provider applier (SQLite: the app's node:sqlite applier incl. directives;
//            PostgreSQL/MySQL: the repo's Prisma 6.19.2 migrator via runPrismaMigrateCli). Used for
//            empty generation databases whose prefix may stop between an EXPAND and its CONTRACT.
// The MySQL trigger-privilege admission (runMysqlMigrationDeploy) is an operator gate, not a schema
// effect, and is skipped.
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const serverRoot = process.cwd();
const { deployServerMigrations } = await import(join(serverRoot, 'sources/migrations/deployServerMigrations.ts'));
const { applySqliteMigrations } = await import(join(serverRoot, 'scripts/prismaMigrations.ts'));
const { runPrismaMigrateCli } = await import(join(serverRoot, 'scripts/prismaMigrateCli.ts'));

async function handle({ provider, url, variant, raw }) {
    const env = { ...process.env, DATABASE_URL: url };
    const apply = stage => provider === 'sqlite'
        ? applySqliteMigrations({ databasePath: url.replace(/^file:/, ''), migrationsDir: stage.migrationsDir })
        : runPrismaMigrateCli({ serverRoot, schemaPath: stage.schemaPath ?? join(variant, 'schema.prisma'), args: ['deploy'], env, quiet: true })
            .then(() => ({ applied: null }));
    const stage = { migrationsDir: join(variant, 'migrations'), schemaPath: join(variant, 'schema.prisma') };
    const results = raw ? [await apply(stage)]
        : (await deployServerMigrations({ provider, databaseUrl: url, env, ...stage, deploy: apply })).results;
    return { applied: provider === 'sqlite' ? results.flatMap(r => r?.applied ?? []) : null };
}

const out = line => process.stdout.write(`@@DEPLOY ${JSON.stringify(line)}\n`);
for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    const request = JSON.parse(line);
    const started = Date.now();
    try {
        out({ ok: true, ...(await handle(request)), ms: Date.now() - started });
    } catch (error) {
        out({ ok: false, error: String(error?.stack ?? error).slice(0, 4000), ms: Date.now() - started });
    }
}
