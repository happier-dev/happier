import { join } from 'node:path';

import { pnpmCommand } from '../../src/testkit/process/commands';
import { resolveMigrateCommandArgs, type TestDbProvider } from '../../src/testkit/process/serverLight';
import { runLoggedCommand, spawnLoggedProcess } from '../../src/testkit/process/spawnProcess';

export async function startContinuityHome(params: Readonly<{
  root: string;
  testDir: string;
  phase: 'released' | 'upgrade' | 'restart';
  homeDir?: string;
  mode?: 'plain' | 'e2ee';
  provider: TestDbProvider;
  databaseUrl: string;
  dataDir: string;
  port: number;
  /** Omitted as in every standard 0.2 installation: the Home then knows no address of its own. */
  address?: Readonly<{ home: string; app: string }>;
  /** The App this Home serves itself, as a standard installation does. */
  appDir?: string;
}>) {
  const { root, testDir, phase, homeDir, mode, provider, databaseUrl, dataDir, port, address, appDir } = params;
  const env = {
    ...process.env,
    PORT: String(port),
    PUBLIC_URL: address?.home,
    // The only name 0.2 knows for its address.
    HAPPIER_PUBLIC_SERVER_URL: address?.home,
    HAPPIER_CANONICAL_SERVER_URL: undefined,
    HAPPIER_WEBAPP_URL: address?.app,
    HAPPIER_SERVER_UI_DIR: appDir,
    HAPPIER_SERVER_UI_PREFIX: '/',
    HAPPIER_SERVER_UI_REQUIRED: appDir ? '1' : undefined,
    HAPPIER_SERVER_HOST: '127.0.0.1',
    HAPPY_SERVER_HOST: '127.0.0.1',
    HAPPIER_DB_PROVIDER: provider,
    HAPPY_DB_PROVIDER: provider,
    DATABASE_URL: databaseUrl,
    HAPPIER_SERVER_LIGHT_DATA_DIR: dataDir,
    HAPPY_SERVER_LIGHT_DATA_DIR: dataDir,
    HAPPIER_SERVER_LIGHT_FILES_DIR: join(dataDir, 'files'),
    HAPPY_SERVER_LIGHT_FILES_DIR: join(dataDir, 'files'),
    HAPPIER_FILES_BACKEND: 'local',
    HANDY_MASTER_SECRET: undefined,
    HAPPIER_SQLITE_AUTO_MIGRATE: provider === 'sqlite' ? '1' : '0',
    HAPPIER_SQLITE_MIGRATIONS_DIR: join(homeDir ?? join(root, 'apps/server'), 'prisma/sqlite/migrations'),
    HAPPIER_UPDATER_FORWARD_RECOVERY_CAPABILITY: 'personal-home-update-record-v1',
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: mode === 'e2ee' ? 'required_e2ee' : mode === 'plain' ? 'plaintext_only' : undefined,
    HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: mode,
    AUTH_ANONYMOUS_SIGNUP_ENABLED: 'true',
    HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
    HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
    HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
    HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
    METRICS_ENABLED: 'false',
    HAPPIER_INSTANCE_PING: '0',
  };
  if (provider !== 'sqlite') {
    await runLoggedCommand({
      command: homeDir ? join(homeDir, 'happier-server-migrate') : pnpmCommand(),
      args: homeDir ? [] : resolveMigrateCommandArgs(provider),
      cwd: homeDir ?? root,
      env,
      stdoutPath: join(testDir, `${phase}-migrations.stdout.log`),
      stderrPath: join(testDir, `${phase}-migrations.stderr.log`),
      // MySQL can't roll a stopped upgrade back; the test's own limit ends a hang.
      timeoutMs: null,
    });
  }
  return spawnLoggedProcess({
    command: homeDir ? join(homeDir, 'happier-server') : 'bun',
    args: homeDir
      ? []
      : ['--conditions=happier-source', '--tsconfig-override', join(root, 'apps/server/tsconfig.exec.json'), join(root, 'apps/server/sources/main.light.ts')],
    cwd: homeDir ?? root,
    env: {
      ...env,
      ...(homeDir && provider !== 'postgres' ? {
        PRISMA_QUERY_ENGINE_LIBRARY: join(homeDir, `generated/${provider}-client/libquery_engine-debian-openssl-3.0.x.so.node`),
      } : {}),
    },
    stdoutPath: join(testDir, `${phase}-home.stdout.log`),
    stderrPath: join(testDir, `${phase}-home.stderr.log`),
  });
}
