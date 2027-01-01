import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { releaseControlNodeArgs } from '../../../scripts/pipeline/release/lib/release-script-arguments.mjs';

function formatSpawnSyncResult(result) {
  const stdout = String(result.stdout || '').trim();
  const stderr = String(result.stderr || '').trim();
  const error = result.error ? String(result.error.stack || result.error.message || result.error) : '';
  const status = typeof result.status === 'number' ? String(result.status) : '<null>';
  const signal = result.signal ? String(result.signal) : '<null>';
  return [
    `status=${status}`,
    `signal=${signal}`,
    error ? `error=${error}` : '',
    stdout ? `stdout:\n${stdout}` : '',
    stderr ? `stderr:\n${stderr}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function commandExists(cmd) {
  return spawnSync('bash', ['-lc', `command -v ${cmd} >/dev/null 2>&1`], { stdio: 'ignore' }).status === 0;
}

function runWithHardTimeout(command, args, options) {
  const timeoutMs = Number(options.timeout ?? 0);
  if (process.platform === 'linux' && commandExists('timeout') && timeoutMs > 0) {
    const timeoutSeconds = Math.max(1, Math.ceil(timeoutMs / 1000));
    return spawnSync('timeout', ['--signal=TERM', '--kill-after=30s', `${timeoutSeconds}s`, command, ...args], {
      ...options,
      timeout: undefined,
    });
  }
  return spawnSync(command, args, options);
}

function didCommandTimeout(result) {
  if (result?.error?.code === 'ETIMEDOUT') return true;
  if (result?.status === 124 || result?.status === 137) return true;
  if (result?.signal === 'SIGKILL') return true;
  return false;
}

function createSmokeCommandEnv(overrides = {}) {
  const base = {};
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'SHELL', 'SYSTEMROOT', 'WINDIR']) {
    const value = process.env[key];
    if (typeof value === 'string' && value.length > 0) {
      base[key] = value;
    }
  }
  return {
    ...base,
    ...overrides,
  };
}

function currentTarget() {
  const os = process.platform === 'linux' ? 'linux' : process.platform === 'darwin' ? 'darwin' : '';
  const arch = process.arch === 'x64' ? 'x64' : process.arch === 'arm64' ? 'arm64' : '';
  if (!os || !arch) return '';
  return `${os}-${arch}`;
}

function isLinuxTarget(target) {
  return String(target).startsWith('linux-');
}

async function extractBinaryFromArtifact({ artifactPath, binaryName }) {
  const extractDir = await mkdtemp(join(tmpdir(), 'happier-release-binary-smoke-'));
  const untar = spawnSync('tar', ['-xzf', artifactPath, '-C', extractDir], { encoding: 'utf-8' });
  assert.equal(untar.status, 0, untar.stderr);

  const entries = await readdir(extractDir);
  assert.ok(entries.length > 0, `expected extracted root in ${artifactPath}`);
  return {
    extractDir,
    binaryPath: join(extractDir, entries[0], binaryName),
  };
}

test('compiled happier and server binaries execute from isolated cwd', async (t) => {
  if (!commandExists('bun')) {
    t.skip('bun is required for compiled binary smoke tests');
    return;
  }
  const target = currentTarget();
  if (!target) {
    t.skip(`unsupported platform for smoke test: ${process.platform}-${process.arch}`);
    return;
  }

  if (spawnSync('cargo', ['--version'], { stdio: 'ignore' }).error?.code === 'ENOENT') {
    t.skip('Cargo is required to build the native runtime; cargo is missing from PATH (ENOENT)');
    return;
  }

  const repoRoot = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
  const version = `0.0.0-smoke.${Date.now()}`;
  // Load authored workspace exports in release control without preloading them into Expo.
  const buildEnv = { ...process.env, NODE_OPTIONS: '' };

  const cliBuildStartedAt = performance.now();
  const buildCli = runWithHardTimeout(
    process.execPath,
    releaseControlNodeArgs([
      'scripts/pipeline/release/build-cli-binaries.mjs',
      // Keep integration tests aligned with the centralized pipeline release scripts.
      // (This repo no longer uses scripts/release/* build entrypoints.)
      // NOTE: path is repo-root relative.
      '--channel=preview',
      `--version=${version}`,
      `--targets=${target}`,
    ]),
    {
      cwd: repoRoot,
      encoding: 'utf-8',
      env: buildEnv,
      // `inherit` makes it easier to read interactively, but on CI failures we need the full output.
      // Increase buffer because build logs can be large.
      maxBuffer: 50 * 1024 * 1024,
      // If this ever hangs on CI, fail with a clear timeout rather than blocking the entire suite.
      timeout: 15 * 60 * 1000,
    }
  );
  t.diagnostic(`CLI build took ${Math.round((performance.now() - cliBuildStartedAt) / 1000)} s`);
  assert.equal(buildCli.status, 0, formatSpawnSyncResult(buildCli));

  const cliArtifactPath = join(repoRoot, 'dist', 'release-assets', 'cli', `happier-v${version}-${target}.tar.gz`);
  const cliExtract = await extractBinaryFromArtifact({ artifactPath: cliArtifactPath, binaryName: 'happier' });
  t.after(() => {
    spawnSync('bash', ['-lc', `rm -rf "${cliExtract.extractDir.replaceAll('"', '\\"')}"`], { stdio: 'ignore' });
  });
  const cliVersion = runWithHardTimeout(cliExtract.binaryPath, ['--version'], {
    cwd: '/tmp',
    encoding: 'utf-8',
    env: createSmokeCommandEnv({ HAPPIER_NONINTERACTIVE: '1' }),
    timeout: 20_000,
  });
  assert.equal(cliVersion.status, 0, formatSpawnSyncResult(cliVersion));
  assert.equal(didCommandTimeout(cliVersion), false, formatSpawnSyncResult(cliVersion));
  const versionText = `${cliVersion.stdout || ''}${cliVersion.stderr || ''}`.trim();
  assert.ok(
    /version/i.test(versionText) || /^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(versionText),
    `expected CLI version output, got: ${versionText || '<empty>'}`,
  );

  const cliDaemonHelp = runWithHardTimeout(cliExtract.binaryPath, ['daemon', '--help'], {
    cwd: '/tmp',
    encoding: 'utf-8',
    env: createSmokeCommandEnv({ HAPPIER_NONINTERACTIVE: '1' }),
    timeout: 20_000,
  });
  assert.equal(cliDaemonHelp.status, 0, formatSpawnSyncResult(cliDaemonHelp));
  assert.equal(didCommandTimeout(cliDaemonHelp), false, formatSpawnSyncResult(cliDaemonHelp));
  assert.match(
    `${cliDaemonHelp.stdout || ''}${cliDaemonHelp.stderr || ''}`,
    /happier daemon.*Daemon management/is,
  );

  if (isLinuxTarget(target)) {
    const uiWebDist = join(repoRoot, 'apps', 'ui', 'dist');
    if (!existsSync(join(uiWebDist, 'index.html'))) {
      const { prepareUiWebDist } = await import('../../../scripts/pipeline/release/lib/binary-release.mjs');
      const { resolveUiWebBuildEnvForChannel } = await import('../../../scripts/pipeline/release/lib/public-release-rings.mjs');
      await prepareUiWebDist({
        repoRoot,
        env: { ...buildEnv, ...resolveUiWebBuildEnvForChannel('preview', buildEnv) },
      });
    }

    const { preparePublicRendererAssets } = await import('../../server/scripts/preparePublicRendererAssets.mjs');
    await preparePublicRendererAssets({ incremental: true });
    const serverBuildStartedAt = performance.now();
    const buildServer = runWithHardTimeout(
      process.execPath,
      releaseControlNodeArgs([
        'scripts/pipeline/release/build-server-binaries.mjs',
        '--channel=preview',
        `--version=${version}`,
        `--targets=${target}`,
        `--ui-web-dist=${uiWebDist}`,
      ]),
      {
        cwd: repoRoot,
        encoding: 'utf-8',
        env: buildEnv,
        maxBuffer: 50 * 1024 * 1024,
        // If this ever hangs on CI, fail with a clear timeout rather than blocking the entire suite.
        timeout: 15 * 60 * 1000,
      }
    );
    t.diagnostic(`Server build took ${Math.round((performance.now() - serverBuildStartedAt) / 1000)} s`);
    assert.equal(buildServer.status, 0, formatSpawnSyncResult(buildServer));

    const serverArtifactPath = join(repoRoot, 'dist', 'release-assets', 'server', `happier-server-v${version}-${target}.tar.gz`);
    const serverExtract = await extractBinaryFromArtifact({ artifactPath: serverArtifactPath, binaryName: 'happier-server' });
    t.after(() => {
      spawnSync('bash', ['-lc', `rm -rf "${serverExtract.extractDir.replaceAll('"', '\\"')}"`], { stdio: 'ignore' });
    });
    const serverDataDir = await mkdtemp(join(tmpdir(), 'happier-server-binary-smoke-data-'));
    t.after(() => {
      spawnSync('bash', ['-lc', `rm -rf "${serverDataDir.replaceAll('"', '\\"')}"`], { stdio: 'ignore' });
    });
    const serverBoot = runWithHardTimeout(serverExtract.binaryPath, [], {
      cwd: '/tmp',
      encoding: 'utf-8',
      env: {
        ...process.env,
        PORT: '3905',
        HAPPIER_SERVER_HOST: '127.0.0.1',
        HAPPY_DB_PROVIDER: 'sqlite',
        HAPPIER_DB_PROVIDER: 'sqlite',
        DATABASE_URL: `file:${serverDataDir}/happier-server-light.sqlite`,
        HAPPY_SERVER_LIGHT_DATA_DIR: serverDataDir,
        HAPPIER_SERVER_LIGHT_DATA_DIR: serverDataDir,
      },
      timeout: 7000,
    });
    const timedOut = didCommandTimeout(serverBoot);
    const cleanExit = (serverBoot.status ?? 1) === 0;
    const serverOutput = `${serverBoot.stderr || ''}\n${serverBoot.stdout || ''}`;
    assert.ok(timedOut || cleanExit, serverOutput);
    assert.doesNotMatch(serverOutput, /ERR_MODULE_NOT_FOUND|Cannot find module/i);
  }
});
