import './utils/env/env.mjs';
import { cp, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { parseArgs } from './utils/cli/args.mjs';
import { printResult, wantsHelp, wantsJson } from './utils/cli/cli.mjs';
import { readEnvObjectFromFile } from './utils/env/read.mjs';
import { getComponentDir, getRootDir, resolveStackEnvPath } from './utils/paths/paths.mjs';
import { ensureDepsInstalled } from './utils/proc/pm.mjs';
import { ensureHappyServerManagedInfra, applyHappyServerMigrations } from './utils/server/infra/happy_server_infra.mjs';
import { pickNextFreeTcpPort } from './utils/net/ports.mjs';
import { readExistingLightMasterSecret, resolveServerFilesBackend } from './utils/server/apply_runtime_server_database_env.mjs';
import { resolvePersonalHomeRuntimeLayout } from '@happier-dev/cli-common/firstPartyRuntime/personalHome/layout';
import { getEnvValue } from './utils/env/values.mjs';
import { runServerDatabaseTask } from './utils/server/server_database_task.mjs';
import { resolveEffectiveDbProvider, resolveEffectiveDbProviderTransition } from './utils/server/effective_db_provider.mjs';
import { getServerLightDataDirFromEnvOrDefault } from './utils/stack/dirs.mjs';
import { acquirePgliteDirLock, recoverPgliteFormatPublication } from '@happier-dev/cli-common/firstPartyRuntime/server';

function usage() {
  return [
    '[migrate] usage:',
    '  hstack migrate light-to-server --from-stack=<name> --to-stack=<name> [--include-files] [--force] [--json]',
    '',
    'Notes:',
    '- This migrates chat data from happier-server-light (embedded PGlite) to happier-server (PostgreSQL).',
    '- It preserves IDs, so existing session URLs keep working on the new server.',
    '- Migration refuses a source with Team-linked Sessions to preserve Team sharing policy.',
    '- If --include-files is set, it copies public files into the target stack’s local files directory.',
  ].join('\n');
}

const readEnvObject = readEnvObjectFromFile;

async function migrateLightToServer({ rootDir, fromStack, toStack, includeFiles, force, json }) {
  const from = resolveStackEnvPath(fromStack);
  const to = resolveStackEnvPath(toStack);

  const fromEnv = await readEnvObject(from.envPath);
  const toEnv = await readEnvObject(to.envPath);

  const fromFlavor = getEnvValue(fromEnv, 'HAPPIER_STACK_SERVER_COMPONENT') || 'happier-server-light';
  const toFlavor = getEnvValue(toEnv, 'HAPPIER_STACK_SERVER_COMPONENT') || 'happier-server-light';

  if (fromFlavor !== 'happier-server-light') {
    throw new Error(`[migrate] from-stack must use happier-server-light (got: ${fromFlavor})`);
  }
  if (toFlavor !== 'happier-server') {
    throw new Error(`[migrate] to-stack must use happier-server (got: ${toFlavor})`);
  }
  const fromProvider = resolveEffectiveDbProvider({ serverComponentName: fromFlavor, env: fromEnv });
  const toProvider = resolveEffectiveDbProvider({ serverComponentName: toFlavor, env: toEnv });
  if (!fromProvider.ok) {
    throw new Error(`[migrate] invalid from-stack DB provider: ${fromProvider.input ?? fromProvider.reason}`);
  }
  if (!toProvider.ok) {
    throw new Error(`[migrate] invalid to-stack DB provider: ${toProvider.input ?? toProvider.reason}`);
  }
  if (fromProvider.provider !== 'pglite' || toProvider.provider !== 'postgres') {
    throw new Error(
      `[migrate] supported provider pair is pglite -> postgres ` +
      `(got: ${fromProvider.provider} -> ${toProvider.provider})`,
    );
  }
  if (getEnvValue(toEnv, 'DIRECT_URL') && !getEnvValue(toEnv, 'DATABASE_URL')) {
    throw new Error('[migrate] target DIRECT_URL requires DATABASE_URL in its stack env');
  }
  const managed = getEnvValue(toEnv, 'HAPPIER_STACK_MANAGED_INFRA') !== '0';
  const targetEnv = { ...toEnv };
  if (!managed) {
    const targetDatabase = resolveEffectiveDbProviderTransition({ nextServerComponentName: toFlavor, env: toEnv });
    if (targetDatabase.removeDatabaseUrl) {
      throw new Error('[migrate] postgres DATABASE_URL must use postgres:// or postgresql://');
    }
    if (!targetDatabase.databaseUrl) {
      throw new Error('[migrate] unmanaged target requires DATABASE_URL in its stack env');
    }
    targetEnv.DATABASE_URL = targetDatabase.databaseUrl;
  }

  const fromDataDir = getServerLightDataDirFromEnvOrDefault({ stackBaseDir: from.baseDir, env: fromEnv });
  const fromFilesDir = getEnvValue(fromEnv, 'HAPPIER_SERVER_LIGHT_FILES_DIR') || join(fromDataDir, 'files');
  const fromDbDir = getEnvValue(fromEnv, 'HAPPIER_SERVER_LIGHT_DB_DIR') || join(fromDataDir, 'pglite');

  const filesBackend = resolveServerFilesBackend({ env: toEnv, serverComponentName: toFlavor });
  if (includeFiles && filesBackend === 's3') {
    throw new Error('[migrate] For an external S3 backend, copy public files to your bucket separately and omit --include-files.');
  }
  const sourceSecret = readExistingLightMasterSecret({ env: fromEnv, dataDir: fromDataDir, sourceLabel: '[migrate] source' });

  // Resolve component dirs (prefer stack-pinned dirs).
  const lightDir = getComponentDir(rootDir, 'happier-server-light', fromEnv);
  const fullDir = getComponentDir(rootDir, 'happier-server', toEnv);

  await ensureDepsInstalled(lightDir, 'happier-server-light', { quiet: json });
  await ensureDepsInstalled(fullDir, 'happier-server', { quiet: json });

  let unpinnedPostgresPort = null;
  if (managed) {
    const toPortRaw = getEnvValue(toEnv, 'HAPPIER_STACK_SERVER_PORT');
    let toPort = toPortRaw ? Number(toPortRaw) : NaN;
    if (!Number.isFinite(toPort) || toPort <= 0) {
      toPort = await pickNextFreeTcpPort(3005);
      if (!json) {
        // eslint-disable-next-line no-console
        console.log(`[migrate] to-stack has no pinned port; using ephemeral port ${toPort} for this migration run`);
      }
    }
    const infra = await ensureHappyServerManagedInfra({
      stackName: toStack,
      baseDir: to.baseDir,
      serverPort: toPort,
      envPath: to.envPath,
      env: { ...toEnv, ...(!toPortRaw ? { HAPPIER_STACK_EPHEMERAL_PORTS: '1' } : {}) },
      dbProvider: toProvider.provider,
      prepareMasterSecret: false,
      quiet: json,
    });
    Object.assign(targetEnv, infra.env);
    unpinnedPostgresPort = infra.unpinnedPostgresPort;
  } else if (filesBackend === 'local') {
    targetEnv.HAPPIER_SERVER_LIGHT_DATA_DIR = getServerLightDataDirFromEnvOrDefault({
      stackBaseDir: to.baseDir,
      env: {
        ...toEnv,
        HAPPIER_SERVER_LIGHT_DATA_DIR: toEnv.HAPPIER_SERVER_LIGHT_DATA_DIR || toEnv.HAPPY_SERVER_LIGHT_DATA_DIR,
      },
    });
  }
  const sourceLayout = resolvePersonalHomeRuntimeLayout({
    env: { ...fromEnv, HAPPIER_SERVER_LIGHT_DATA_DIR: fromDataDir, DATABASE_URL: '' },
  });
  const targetLayout = resolvePersonalHomeRuntimeLayout({
    env: { ...targetEnv, DATABASE_URL: '' },
  });
  await applyHappyServerMigrations({
    serverDir: fullDir,
    env: { ...process.env, ...targetEnv, DIRECT_URL: toEnv.DIRECT_URL ?? '' },
    dbProvider: toProvider.provider,
    quiet: json,
  });

  // The format publisher and source server both need exclusive ownership of this path.
  const snapshotDir = join(to.baseDir, 'migrations');
  await mkdir(snapshotDir, { recursive: true });
  const snapshotDbDir = join(snapshotDir, `pglite.${basename(fromDbDir)}.${Date.now()}`);
  const releaseSourceLock = await acquirePgliteDirLock(fromDbDir, { purpose: 'stack:light-to-server snapshot' });
  try {
    if (!await recoverPgliteFormatPublication(releaseSourceLock.databaseDir)) {
      throw new Error(`[migrate] No PGlite database found at ${fromDbDir}`);
    }
    await cp(releaseSourceLock.databaseDir, snapshotDbDir, { recursive: true, force: true });
  } finally {
    await releaseSourceLock();
  }

  // Ensure schema is applied on the snapshot DB (idempotent).
  await applyHappyServerMigrations({
    serverDir: lightDir,
    dbProvider: 'pglite',
    env: {
      ...process.env,
      HAPPIER_SERVER_LIGHT_DATA_DIR: fromDataDir,
      HAPPIER_SERVER_LIGHT_FILES_DIR: fromFilesDir,
      HAPPIER_SERVER_LIGHT_DB_DIR: snapshotDbDir,
    },
    quiet: true,
  });

  // The target server's database owner reads the snapshot and writes the target.
  const migratedCounts = await runServerDatabaseTask({
    serverDir: fullDir,
    provider: toProvider.provider,
    task: 'copy-light-to-server',
    source: { provider: 'pglite', pgliteDbDir: snapshotDbDir },
    target: {
      provider: toProvider.provider,
      databaseUrl: targetEnv.DATABASE_URL,
      unpinnedPostgresPort,
    },
    force,
    recovery: {
      envPath: to.envPath,
      baseDir: to.baseDir,
      sourceSecret,
      keyrings: [
        ['HAPPIER_SERVER_AUTH_KEYRING', 'authKeyringPath'],
        ['HAPPIER_SERVER_STORAGE_KEYRING', 'storageKeyringPath'],
      ].map(([key, file]) => ({
        key,
        sourceValue: getEnvValue(fromEnv, key),
        sourcePath: sourceLayout[file],
        targetPath: filesBackend === 'local' ? targetLayout[file] : undefined,
      })),
    },
    ...(json ? {} : { streamLabel: 'migrate' }),
  });

  const toFilesDir = targetLayout.publicFilesDir;
  let filesCopyFailed = false;
  if (includeFiles) {
    try {
      await cp(fromFilesDir, toFilesDir, { recursive: true, force: true });
    } catch {
      filesCopyFailed = true;
      process.exitCode = 1;
    }
  }

  const fileSummary = filesCopyFailed
    ? `[migrate] Copy the public files separately from ${fromFilesDir} to ${toFilesDir}.`
    : includeFiles ? `[migrate] files: copied from ${fromFilesDir} to ${toFilesDir}` : '[migrate] files: skipped';
  printResult({
    json,
    data: {
      ok: !filesCopyFailed,
      ...(filesCopyFailed ? { error: 'public_files_copy_failed' } : {}),
      fromStack,
      toStack,
      snapshotDbDir,
      migrated: migratedCounts,
      filesMirrored: includeFiles && !filesCopyFailed,
    },
    text: [
      filesCopyFailed ? '[migrate] database copy committed. Public file copy failed.' : '[migrate] ok',
      `[migrate] from: ${fromStack} (${fromFlavor})`,
      `[migrate] to:   ${toStack} (${toFlavor})`,
      `[migrate] pglite snapshot dir: ${snapshotDbDir}`,
      `[migrate] messages: ${migratedCounts.messages}`,
      fileSummary,
    ].join('\n'),
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const { flags, kv } = parseArgs(argv);
  const json = wantsJson(argv, { flags });
  if (wantsHelp(argv, { flags })) {
    printResult({ json, data: { ok: true }, text: usage() });
    return;
  }

  const cmd = argv.find((a) => !a.startsWith('--')) ?? '';
  if (!cmd) {
    throw new Error(usage());
  }

  if (cmd !== 'light-to-server') {
    throw new Error(`[migrate] unknown subcommand: ${cmd}\n\n${usage()}`);
  }

  const fromStack = (kv.get('--from-stack') ?? 'main').trim();
  const toStack = (kv.get('--to-stack') ?? '').trim();
  const includeFiles = flags.has('--include-files') || (kv.get('--include-files') ?? '').trim() === '1';
  const force = flags.has('--force');
  if (!toStack) {
    throw new Error('[migrate] --to-stack is required');
  }

  const rootDir = getRootDir(import.meta.url);
  await migrateLightToServer({ rootDir, fromStack, toStack, includeFiles, force, json });
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
