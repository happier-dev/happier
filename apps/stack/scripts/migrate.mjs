import './utils/env/env.mjs';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { parseArgs } from './utils/cli/args.mjs';
import { printResult, wantsHelp, wantsJson } from './utils/cli/cli.mjs';
import { ensureEnvFileUpdated } from './utils/env/env_file.mjs';
import { readEnvObjectFromFile } from './utils/env/read.mjs';
import { getComponentDir, getRootDir, resolveStackEnvPath } from './utils/paths/paths.mjs';
import { ensureDepsInstalled } from './utils/proc/pm.mjs';
import { ensureHappyServerManagedInfra, applyHappyServerMigrations, readManagedServerMasterSecretFile } from './utils/server/infra/happy_server_infra.mjs';
import { pickNextFreeTcpPort } from './utils/net/ports.mjs';
import { readExistingLightMasterSecret, resolveServerFilesBackend } from './utils/server/apply_runtime_server_database_env.mjs';
import { resolvePersonalHomeRuntimeLayout } from '@happier-dev/cli-common/firstPartyRuntime/personalHome/layout';
import { getEnvValue } from './utils/env/values.mjs';
import { runServerDatabaseTask } from './utils/server/server_database_task.mjs';
import { resolveEffectiveDbProvider } from './utils/server/effective_db_provider.mjs';
import { getServerLightDataDirFromEnvOrDefault } from './utils/stack/dirs.mjs';
import { acquirePgliteDirLock, recoverPgliteFormatPublication } from '@happier-dev/cli-common/firstPartyRuntime/server';

function usage() {
  return [
    '[migrate] usage:',
    '  hstack migrate light-to-server --from-stack=<name> --to-stack=<name> [--include-files] [--force] [--json]',
    '',
    'Notes:',
    '- This migrates chat data from happier-server-light (PG_Light via embedded PGlite) to happier-server (Docker Postgres).',
    '- It preserves IDs, so existing session URLs keep working on the new server.',
    '- If --include-files is set, it copies public files into the target stack’s local files directory.',
  ].join('\n');
}

const readEnvObject = readEnvObjectFromFile;

async function readKeyringForMigration({ env, key, path }) {
  let raw = getEnvValue(env, key);
  if (!raw) {
    if (!path) return undefined;
    try {
      raw = await readFile(path, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return undefined;
      throw error;
    }
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`[migrate] ${key} contains invalid JSON`);
  }
}

async function installTargetMasterSecret({ secret, path }) {
  const directory = dirname(path);
  const tempFile = join(directory, `.handy-master-secret.${randomUUID()}.tmp`);
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(tempFile, secret + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await rename(tempFile, path);
  } catch (error) {
    await rm(tempFile, { force: true }).catch(() => {});
    throw new Error('[migrate] could not install the target master secret', { cause: error });
  }
}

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

  const fromDataDir = getServerLightDataDirFromEnvOrDefault({ stackBaseDir: from.baseDir, env: fromEnv });
  const fromFilesDir = getEnvValue(fromEnv, 'HAPPIER_SERVER_LIGHT_FILES_DIR') || join(fromDataDir, 'files');
  const fromDbDir = getEnvValue(fromEnv, 'HAPPIER_SERVER_LIGHT_DB_DIR') || join(fromDataDir, 'pglite');

  const toPortRaw = getEnvValue(toEnv, 'HAPPIER_STACK_SERVER_PORT');
  let toPort = toPortRaw ? Number(toPortRaw) : NaN;
  const toEphemeral = !toPortRaw;
  if (!Number.isFinite(toPort) || toPort <= 0) {
    // Ephemeral-port stacks don't pin ports in env. Pick a free port for this one-off migration run.
    toPort = await pickNextFreeTcpPort(3005);
    if (!json) {
      // eslint-disable-next-line no-console
      console.log(`[migrate] to-stack has no pinned port; using ephemeral port ${toPort} for this migration run`);
    }
  }

  if (includeFiles && resolveServerFilesBackend({ env: toEnv, serverComponentName: toFlavor }) === 's3') {
    throw new Error('[migrate] For an external S3 backend, copy public files to your bucket separately and omit --include-files.');
  }
  const sourceSecret = readExistingLightMasterSecret({ env: fromEnv, dataDir: fromDataDir, sourceLabel: '[migrate] source' });
  const managedTarget = toEnv.HAPPIER_STACK_MANAGED_INFRA !== '0';
  // Light uses a configured sealing secret verbatim. Managed targets trim both input forms.
  if (managedTarget && sourceSecret !== sourceSecret.trim()) {
    throw new Error('[migrate] the managed target cannot preserve the source master secret verbatim');
  }
  const configuredTargetSecret = managedTarget ? getEnvValue(toEnv, 'HANDY_MASTER_SECRET') : toEnv.HANDY_MASTER_SECRET;
  if (!managedTarget && !configuredTargetSecret?.trim()) {
    throw new Error('[migrate] an unmanaged target must configure HANDY_MASTER_SECRET in its stack env');
  }
  if (configuredTargetSecret && configuredTargetSecret !== sourceSecret) {
    throw new Error('[migrate] target HANDY_MASTER_SECRET differs from the source master secret');
  }

  // Resolve component dirs (prefer stack-pinned dirs).
  const lightDir = getComponentDir(rootDir, 'happier-server-light', fromEnv);
  const fullDir = getComponentDir(rootDir, 'happier-server', toEnv);

  await ensureDepsInstalled(lightDir, 'happier-server-light');
  await ensureDepsInstalled(fullDir, 'happier-server');

  // Bring up infra and ensure env vars are present.
  const infra = await ensureHappyServerManagedInfra({
    stackName: toStack,
    baseDir: to.baseDir,
    serverPort: toPort,
    envPath: to.envPath,
    env: {
      ...toEnv,
      ...(toEphemeral ? { HAPPIER_STACK_EPHEMERAL_PORTS: '1' } : {}),
    },
    dbProvider: toProvider.provider,
    prepareMasterSecret: false,
  });
  const sourceLayout = resolvePersonalHomeRuntimeLayout({
    env: { ...fromEnv, HAPPIER_SERVER_LIGHT_DATA_DIR: fromDataDir, DATABASE_URL: '' },
  });
  const targetLayout = resolvePersonalHomeRuntimeLayout({
    env: { ...toEnv, ...infra.env, DATABASE_URL: '' },
  });
  const keyringUpdates = [];
  for (const [key, file] of [
    ['HAPPIER_SERVER_AUTH_KEYRING', 'authKeyringPath'],
    ['HAPPIER_SERVER_STORAGE_KEYRING', 'storageKeyringPath'],
  ]) {
    const source = await readKeyringForMigration({ env: fromEnv, key, path: sourceLayout[file] });
    if (source === undefined) continue;
    const target = await readKeyringForMigration({
      env: toEnv, key, path: infra.env.HAPPIER_FILES_BACKEND === 'local' ? targetLayout[file] : undefined,
    });
    if (target !== undefined && !isDeepStrictEqual(source, target)) {
      throw new Error(`[migrate] target ${key} differs from the source keyring`);
    }
    if (!getEnvValue(toEnv, key)) keyringUpdates.push({ key, value: JSON.stringify(source) });
  }
  await applyHappyServerMigrations({
    serverDir: fullDir,
    env: { ...process.env, ...toEnv, ...infra.env, DIRECT_URL: toEnv.DIRECT_URL ?? '' },
    dbProvider: toProvider.provider,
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
  const targetMasterSecretMatches = force && (configuredTargetSecret
    || await readManagedServerMasterSecretFile(infra.secretFile)) === sourceSecret;
  const migratedCounts = await runServerDatabaseTask({
    serverDir: fullDir,
    provider: toProvider.provider,
    task: 'copy-light-to-server',
    source: { provider: 'pglite', pgliteDbDir: snapshotDbDir },
    target: { provider: toProvider.provider, databaseUrl: infra.env.DATABASE_URL },
    force,
    targetMasterSecretMatches,
    ...(json ? {} : { streamLabel: 'migrate' }),
  });

  // The database copy owns admission. Publish the recovery material after it succeeds.
  const updates = [...keyringUpdates];
  if (managedTarget && !getEnvValue(toEnv, 'HANDY_MASTER_SECRET')) {
    await installTargetMasterSecret({ secret: sourceSecret, path: infra.secretFile });
    updates.push({ key: 'HAPPIER_STACK_HANDY_MASTER_SECRET_FILE', value: infra.secretFile });
  }
  await ensureEnvFileUpdated({ envPath: to.envPath, updates, ...(keyringUpdates.length ? { mode: 0o600 } : {}) });

  const toFilesDir = targetLayout.publicFilesDir;
  if (includeFiles) {
    await cp(fromFilesDir, toFilesDir, { recursive: true, force: true });
  }

  printResult({
    json,
    data: {
      ok: true,
      fromStack,
      toStack,
      snapshotDbDir,
      migrated: migratedCounts,
      filesMirrored: Boolean(includeFiles),
    },
    text: [
      `[migrate] ok`,
      `[migrate] from: ${fromStack} (${fromFlavor})`,
      `[migrate] to:   ${toStack} (${toFlavor})`,
      `[migrate] pglite snapshot dir: ${snapshotDbDir}`,
      `[migrate] messages: ${migratedCounts.messages}`,
      includeFiles ? `[migrate] files: copied from ${fromFilesDir} to ${toFilesDir}` : `[migrate] files: skipped`,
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
