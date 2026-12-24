import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile, chmod } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';

function getScriptPath(): string {
  return resolve(__dirname, 'run-server.sh');
}

async function writeFakeYarn(params: Readonly<{ dir: string; logPath: string }>): Promise<string> {
  const yarnPath = join(params.dir, 'pnpm');
  const statePath = join(params.dir, 'yarn-state');
  const content = `#!/bin/sh
set -e
echo "PNPM $@" >> "${params.logPath}"
echo "ENV DATABASE_URL=$DATABASE_URL" >> "${params.logPath}"
if echo "$*" | grep -Eq "migrate:deploy"; then
  state_path="${statePath}"
  count=0
  if [ -f "$state_path" ]; then
    count="$(cat "$state_path")"
  fi
  count=$((count + 1))
  echo "$count" > "$state_path"
  if [ -n "\${YARN_FAIL_MIGRATE_ATTEMPTS:-}" ] && [ "$count" -le "\${YARN_FAIL_MIGRATE_ATTEMPTS}" ]; then
    printf "%s\n" "\${YARN_FAIL_MIGRATE_MESSAGE:-migration failed}"
    exit 1
  fi
  echo "migrated"
  exit 0
fi
exit 0
`;
  await writeFile(yarnPath, content, { mode: 0o755 });
  await chmod(yarnPath, 0o755);
  return yarnPath;
}

async function writeFakePackagedRuntime(params: Readonly<{ dir: string; logPath: string }>): Promise<string> {
  const serverPath = join(params.dir, 'happier-server');
  const migrationPath = join(params.dir, 'happier-server-migrate');
  await writeFile(
    serverPath,
    `#!/bin/sh\nset -e\necho "SERVER flavor=$HAPPIER_SERVER_FLAVOR provider=$HAPPIER_DB_PROVIDER url=$DATABASE_URL sqlite_auto=$HAPPIER_SQLITE_AUTO_MIGRATE" >> "${params.logPath}"\n`,
    { mode: 0o755 },
  );
  await writeFile(
    migrationPath,
    `#!/bin/sh
set -e
if [ -n "\${MIGRATION_FAIL_ONCE_FILE:-}" ] && [ ! -f "$MIGRATION_FAIL_ONCE_FILE" ]; then
  : > "$MIGRATION_FAIL_ONCE_FILE"
  echo "P1001: Can't reach database server"
  exit 1
fi
echo "MIGRATE provider=$HAPPIER_DB_PROVIDER url=$DATABASE_URL" >> "${params.logPath}"
`,
    { mode: 0o755 },
  );
  await chmod(serverPath, 0o755);
  await chmod(migrationPath, 0o755);
  return serverPath;
}

async function readLogLines(path: string): Promise<string[]> {
  const raw = await readFile(path, 'utf8').catch(() => '');
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

describe('run-server.sh', () => {
  let tmpDir = '';
  let binDir = '';
  let logPath = '';

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'happier-run-server-'));
    binDir = join(tmpDir, 'bin');
    logPath = join(tmpDir, 'yarn.log');
    await writeFile(logPath, '', 'utf8');
    await rm(binDir, { recursive: true, force: true });
    await (await import('node:fs/promises')).mkdir(binDir, { recursive: true });
    await writeFakeYarn({ dir: binDir, logPath });
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it.each(['sqlite', 'pglite', 'postgres'] as const)(
    'converts the released split %s layout before running the packaged runtime',
    async (provider) => {
      const oldDir = join(tmpDir, 'data');
      const dataDir = join(oldDir, 'mounted');
      const serverPath = await writeFakePackagedRuntime({ dir: binDir, logPath });
      await mkdir(join(oldDir, 'files'), { recursive: true });
      await mkdir(join(oldDir, 'private-files', 'private', 'accounts'), { recursive: true });
      await mkdir(dataDir);
      if (provider !== 'postgres') {
        await writeFile(join(oldDir, 'handy-master-secret.txt'), 'existing-secret', { mode: 0o600 });
      }
      await writeFile(join(oldDir, 'files', 'avatar'), 'existing avatar');
      await writeFile(join(oldDir, 'private-files', 'private', 'accounts', 'asset'), 'existing private asset', { mode: 0o600 });
      if (provider === 'sqlite') {
        await writeFile(join(dataDir, 'happier-server-light.sqlite'), 'existing sqlite');
      }
      if (provider === 'pglite') {
        await mkdir(join(oldDir, 'pglite'));
        await writeFile(join(oldDir, 'pglite', 'PG_VERSION'), 'existing pglite');
      }

      const checkStartupFiles = `#!/bin/sh
set -eu
test "$HAPPY_SERVER_LIGHT_DATA_DIR" = "$HAPPIER_SERVER_LIGHT_DATA_DIR"
cd "$HAPPIER_SERVER_LIGHT_DATA_DIR"
test -r files/avatar
test -r private-files/private/accounts/asset
case "$HAPPIER_DB_PROVIDER" in
    sqlite) test -r handy-master-secret.txt && test -r happier-server-light.sqlite ;;
    pglite) test -r handy-master-secret.txt && test -r pglite/PG_VERSION ;;
    postgres) test -n "$HANDY_MASTER_SECRET" ;;
esac
`;
      await writeFile(serverPath, checkStartupFiles);
      await writeFile(join(binDir, 'happier-server-migrate'), checkStartupFiles);
      const start = () => spawnSync('sh', [getScriptPath(), serverPath], {
        env: {
          ...process.env,
          HAPPIER_SERVER_FLAVOR: provider === 'postgres' ? 'full' : 'light',
          HAPPIER_DB_PROVIDER: provider,
          HAPPIER_FILES_BACKEND: 'local',
          HAPPY_SERVER_LIGHT_DATA_DIR: oldDir,
          HAPPIER_SERVER_LIGHT_DATA_DIR: dataDir,
          DATABASE_URL: provider === 'postgres' ? 'postgresql://test@localhost/test' : '',
          HANDY_MASTER_SECRET: provider === 'postgres' ? 'configured-secret' : '',
          RUN_MIGRATIONS: '1',
          MIGRATIONS_MAX_ATTEMPTS: '1',
        },
        encoding: 'utf8',
      });

      const first = start();
      expect(first.status, first.stdout + first.stderr).toBe(0);
      expect(await readFile(join(dataDir, 'files', 'avatar'), 'utf8')).toBe('existing avatar');
      expect(await readFile(join(dataDir, 'private-files', 'private', 'accounts', 'asset'), 'utf8')).toBe('existing private asset');
      if (provider !== 'postgres') {
        expect(await readFile(join(dataDir, 'handy-master-secret.txt'), 'utf8')).toBe('existing-secret');
      }
      await writeFile(join(dataDir, 'files', 'avatar'), 'updated avatar');
      const second = start();
      expect(second.status, second.stdout + second.stderr).toBe(0);
      expect(await readFile(join(dataDir, 'files', 'avatar'), 'utf8')).toBe('updated avatar');
    },
  );

  it.each(['database without a secret', 'new installation'] as const)(
    'starts or stops a relay whose folders hold nothing from 0.2 (%s)',
    async (state) => {
      const oldDir = join(tmpDir, 'data');
      const dataDir = join(oldDir, 'mounted');
      const serverPath = await writeFakePackagedRuntime({ dir: binDir, logPath });
      await mkdir(dataDir, { recursive: true });
      if (state === 'database without a secret') {
        await writeFile(join(dataDir, 'happier-server-light.sqlite'), 'retained sqlite');
      }
      const result = spawnSync('sh', [getScriptPath(), serverPath], {
        env: {
          ...process.env,
          HAPPIER_SERVER_FLAVOR: 'light',
          HAPPIER_DB_PROVIDER: 'sqlite',
          HAPPIER_FILES_BACKEND: 'local',
          HAPPY_SERVER_LIGHT_DATA_DIR: oldDir,
          HAPPIER_SERVER_LIGHT_DATA_DIR: dataDir,
          DATABASE_URL: '',
          HANDY_MASTER_SECRET: '',
          RUN_MIGRATIONS: '1',
        },
        encoding: 'utf8',
      });
      if (state === 'new installation') {
        expect(result.status, result.stdout + result.stderr).toBe(0);
        return;
      }
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('HANDY_MASTER_SECRET');
      expect(result.stderr).toContain(oldDir);
      expect(result.stderr).toContain(dataDir);
      expect(await readLogLines(logPath)).toEqual([]);
    },
  );

  it('starts the light flavor when HAPPIER_SERVER_FLAVOR=light', async () => {
    const res = spawnSync('sh', [getScriptPath()], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        HAPPIER_SERVER_FLAVOR: 'light',
        HAPPIER_DB_PROVIDER: 'postgres',
        RUN_MIGRATIONS: '0',
      },
      stdio: 'pipe',
      encoding: 'utf8',
    });
    expect(res.status).toBe(0);
    const lines = await readLogLines(logPath);
    const yarnLines = lines.filter((l) => l.startsWith('PNPM '));
    expect(yarnLines.join('\n')).toContain('PNPM --dir apps/server run start:light');
  });

  it('starts the prebuilt source bundle of the selected flavor when HAPPIER_SERVER_BUNDLE_DIR is set', async () => {
    // A fake `node` on PATH records the entry the image would execute.
    await writeFile(join(binDir, 'node'), `#!/bin/sh\necho "NODE $@" >> "${logPath}"\n`, { mode: 0o755 });
    // The image runs from the repository root (WORKDIR /repo).
    await (await import('node:fs/promises')).mkdir(join(tmpDir, 'apps', 'server'), { recursive: true });
    for (const flavor of ['full', 'light'] as const) {
      const res = spawnSync('sh', [getScriptPath()], {
        cwd: tmpDir,
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH ?? ''}`,
          HAPPIER_SERVER_FLAVOR: flavor,
          HAPPIER_DB_PROVIDER: 'postgres',
          HAPPIER_SERVER_BUNDLE_DIR: '/repo/.server-runtime/',
          RUN_MIGRATIONS: '1',
          MIGRATIONS_MAX_ATTEMPTS: '1',
        },
        stdio: 'pipe',
        encoding: 'utf8',
      });
      expect(res.status).toBe(0);
    }
    const lines = await readLogLines(logPath);
    expect(lines.filter((l) => l.startsWith('NODE /'))).toEqual([
      'NODE /repo/.server-runtime/full/apps/server/sources/main.mjs',
      'NODE /repo/.server-runtime/light/apps/server/sources/main.mjs',
    ]);
    expect(lines.filter((l) => l.startsWith('PNPM ')).every((l) => l.includes('migrate:deploy'))).toBe(true);
  });

  it('runs the canonical full migration deploy for postgres then starts full flavor by default', async () => {
    const res = spawnSync('sh', [getScriptPath()], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        HAPPIER_DB_PROVIDER: 'postgres',
        RUN_MIGRATIONS: '1',
        MIGRATIONS_MAX_ATTEMPTS: '1',
        MIGRATIONS_RETRY_DELAY_SECONDS: '0',
      },
      stdio: 'pipe',
      encoding: 'utf8',
    });
    expect(res.status).toBe(0);
    const lines = await readLogLines(logPath);
    const yarnLines = lines.filter((l) => l.startsWith('PNPM '));
    expect(yarnLines[0]).toContain('PNPM --dir apps/server run migrate:deploy');
    expect(yarnLines[yarnLines.length - 1]).toContain('PNPM --dir apps/server run start');
  });

  it('retries transient postgres connectivity failures before starting', async () => {
    const res = spawnSync('sh', [getScriptPath()], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        HAPPIER_DB_PROVIDER: 'postgres',
        RUN_MIGRATIONS: '1',
        MIGRATIONS_MAX_ATTEMPTS: '3',
        MIGRATIONS_RETRY_DELAY_SECONDS: '0',
        YARN_FAIL_MIGRATE_ATTEMPTS: '1',
        YARN_FAIL_MIGRATE_MESSAGE: "Error: P1001: Can't reach database server at `postgres:5432`",
      },
      stdio: 'pipe',
      encoding: 'utf8',
    });
    expect(res.status).toBe(0);
    const lines = await readLogLines(logPath);
    const yarnLines = lines.filter((l) => l.startsWith('PNPM '));
    expect(yarnLines.filter((l) => l.includes('migrate:deploy'))).toHaveLength(2);
    expect(yarnLines[yarnLines.length - 1]).toContain('PNPM --dir apps/server run start');
  });

  it('shows what the migration says while it still runs', async () => {
    const goOn = join(tmpDir, 'go-on');
    await writeFile(join(binDir, 'pnpm'), `#!/bin/sh
if echo "$*" | grep -q "migrate:deploy"; then
  echo "make a backup first" >&2
  while [ ! -e "${goOn}" ]; do sleep 0.05; done
fi
`, { mode: 0o755 });
    const child = spawn('sh', [getScriptPath()], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        HAPPIER_DB_PROVIDER: 'mysql',
        DATABASE_URL: 'mysql://root:pw@db:3306/happier',
        RUN_MIGRATIONS: '1',
      },
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    const closed = new Promise<number | null>(done => child.once('close', done));
    try {
      await expect.poll(() => output, { timeout: 3_000 }).toContain('make a backup first');
    } finally {
      await writeFile(goOn, '');
    }
    expect(await closed).toBe(0);
  });

  it('runs migrate deploy with the mysql schema when HAPPIER_DB_PROVIDER=mysql', async () => {
    const res = spawnSync('sh', [getScriptPath()], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        HAPPIER_DB_PROVIDER: 'mysql',
        RUN_MIGRATIONS: '1',
        MIGRATIONS_MAX_ATTEMPTS: '1',
        MIGRATIONS_RETRY_DELAY_SECONDS: '0',
      },
      stdio: 'pipe',
      encoding: 'utf8',
    });
    expect(res.status).toBe(0);
    const lines = await readLogLines(logPath);
    const yarnLines = lines.filter((l) => l.startsWith('PNPM '));
    expect(yarnLines[0]).toContain('PNPM --dir apps/server run migrate:deploy');
  });

  it('runs the canonical sqlite deploy owner and derives DATABASE_URL from HAPPIER_SERVER_LIGHT_DATA_DIR when missing', async () => {
    const res = spawnSync('sh', [getScriptPath()], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        HAPPIER_SERVER_FLAVOR: 'light',
        HAPPIER_DB_PROVIDER: 'sqlite',
        HAPPIER_SERVER_LIGHT_DATA_DIR: '/data/server-light',
        HAPPY_SQLITE_CONNECTION_LIMIT: '',
        HAPPIER_SQLITE_CONNECTION_LIMIT: '',
        RUN_MIGRATIONS: '1',
        MIGRATIONS_MAX_ATTEMPTS: '1',
        MIGRATIONS_RETRY_DELAY_SECONDS: '0',
      },
      stdio: 'pipe',
      encoding: 'utf8',
    });
    expect(res.status).toBe(0);
    const lines = await readLogLines(logPath);
    const yarnLines = lines.filter((l) => l.startsWith('PNPM '));
    expect(yarnLines[0]).toContain('PNPM --dir apps/server run migrate:deploy');
    expect(lines.join('\n')).toContain('ENV DATABASE_URL=file:///data/server-light/happier-server-light.sqlite?socket_timeout=30&connection_limit=4');
    expect(yarnLines[yarnLines.length - 1]).toContain('PNPM --dir apps/server run start:light');
  });

  it('runs the packaged postgres migration owner before either preset starts', async () => {
    const serverPath = await writeFakePackagedRuntime({ dir: tmpDir, logPath });
    const res = spawnSync('sh', [getScriptPath(), serverPath], {
      env: {
        ...process.env,
        HAPPIER_SERVER_FLAVOR: 'light',
        HAPPIER_DB_PROVIDER: 'postgres',
        DATABASE_URL: 'postgresql://postgres@db/happier',
        RUN_MIGRATIONS: '1',
        MIGRATIONS_MAX_ATTEMPTS: '1',
      },
      stdio: 'pipe',
      encoding: 'utf8',
    });

    expect(res.status).toBe(0);
    expect(await readLogLines(logPath)).toEqual([
      'MIGRATE provider=postgres url=postgresql://postgres@db/happier',
      'SERVER flavor=light provider=postgres url=postgresql://postgres@db/happier sqlite_auto=',
    ]);
  });

  it('retries a packaged migration while the database is not reachable', async () => {
    const serverPath = await writeFakePackagedRuntime({ dir: tmpDir, logPath });
    const failOncePath = join(tmpDir, 'migration-failed-once');
    const res = spawnSync('sh', [getScriptPath(), serverPath], {
      env: {
        ...process.env,
        HAPPIER_DB_PROVIDER: 'postgres',
        DATABASE_URL: 'postgresql://postgres@db/happier',
        RUN_MIGRATIONS: '1',
        MIGRATIONS_MAX_ATTEMPTS: '2',
        MIGRATIONS_RETRY_DELAY_SECONDS: '0',
        MIGRATION_FAIL_ONCE_FILE: failOncePath,
      },
      stdio: 'pipe',
      encoding: 'utf8',
    });

    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Database not reachable yet; retrying');
    expect((await readLogLines(logPath)).filter((line) => line.startsWith('MIGRATE '))).toHaveLength(1);
  });

  it('allows the packaged migration Job to recover forward through the image entrypoint', async () => {
    const migrator = join(binDir, 'happier-server-migrate');
    await writeFile(migrator, [
      '#!/bin/sh',
      'test "$HAPPIER_UPDATER_FORWARD_RECOVERY_CAPABILITY" = personal-home-update-record-v1',
    ].join('\n'), { mode: 0o755 });
    const res = spawnSync('sh', [getScriptPath(), migrator], {
      env: {
        ...process.env,
        HAPPIER_UPDATER_FORWARD_RECOVERY_CAPABILITY: '',
        HAPPIER_DB_PROVIDER: 'postgres',
        RUN_MIGRATIONS: '0',
      },
      encoding: 'utf8',
    });

    expect(res.status, res.stderr).toBe(0);
  });

  it('uses the shared migration opt-out for packaged runtimes', async () => {
    const serverPath = await writeFakePackagedRuntime({ dir: tmpDir, logPath });
    const res = spawnSync('sh', [getScriptPath(), serverPath], {
      env: {
        ...process.env,
        HAPPIER_SERVER_FLAVOR: 'full',
        HAPPIER_DB_PROVIDER: 'postgres',
        DATABASE_URL: 'postgresql://postgres@db/happier',
        RUN_MIGRATIONS: '1',
        HAPPIER_STACK_PRISMA_MIGRATE: 'off',
      },
      stdio: 'pipe',
      encoding: 'utf8',
    });

    expect(res.status).toBe(0);
    expect(await readLogLines(logPath)).toEqual([
      'SERVER flavor=full provider=postgres url=postgresql://postgres@db/happier sqlite_auto=',
    ]);
  });
});
