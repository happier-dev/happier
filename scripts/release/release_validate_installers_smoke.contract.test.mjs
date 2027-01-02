import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  resolveInstallersSmokeBinaryPath,
  resolveInstallersSmokeLifecycleSteps,
  resolveInstallersSmokeLifecycleStepTimeoutMs,
  resolveInstallersSmokePlan,
  resolveInstallersSmokePowerShellInvocation,
  resolveInstallersSmokePredecessorEnv,
  resolveInstallersSmokeStepEnv,
  resolveInstallersSmokeUpdateLifecycleSteps,
  resolveInstallersSmokeUpdatePlan,
  runInstallersSmokeValidation,
} from '../pipeline/release-validation/executors/installers-smoke.mjs';

test('installers-smoke resolves published channel installer plans by platform', () => {
  assert.deepEqual(
    resolveInstallersSmokePlan({
      platform: 'linux',
      source: { kind: 'published-channel', ref: 'stable' },
    }),
    {
      platform: 'linux',
      tag: 'cli-stable',
      installer: 'install.sh',
      binaryName: 'happier',
      releaseChannel: 'stable',
      installerEnv: {
        HAPPIER_WITH_DAEMON: '0',
      },
    },
  );

  assert.deepEqual(
    resolveInstallersSmokePlan({
      platform: 'darwin',
      source: { kind: 'published-channel', ref: 'preview' },
    }),
    {
      platform: 'darwin',
      tag: 'cli-preview',
      installer: 'install-preview.sh',
      binaryName: 'hprev',
      releaseChannel: 'preview',
      installerEnv: {
        HAPPIER_WITH_DAEMON: '0',
      },
    },
  );

  assert.deepEqual(
    resolveInstallersSmokePlan({
      platform: 'win32',
      source: { kind: 'published-channel', ref: 'dev' },
    }),
    {
      platform: 'win32',
      tag: 'cli-dev',
      installer: 'install-dev.ps1',
      binaryName: 'hdev.exe',
      releaseChannel: 'publicdev',
      installerEnv: {
        HAPPIER_WITH_DAEMON: '0',
      },
    },
  );
});

test('installers-smoke resolves published rolling and versioned tags to the matching installer surface', () => {
  assert.deepEqual(
    resolveInstallersSmokePlan({
      platform: 'linux',
      source: { kind: 'published-tag', ref: 'cli-preview' },
    }),
    {
      platform: 'linux',
      tag: 'cli-preview',
      installer: 'install-preview.sh',
      binaryName: 'hprev',
      releaseChannel: 'preview',
      installerEnv: {
        HAPPIER_WITH_DAEMON: '0',
      },
    },
  );

  assert.deepEqual(
    resolveInstallersSmokePlan({
      platform: 'win32',
      source: { kind: 'published-tag', ref: 'cli-v0.2.4-dev.47.1' },
    }),
    {
      platform: 'win32',
      tag: 'cli-v0.2.4-dev.47.1',
      installer: 'install-dev.ps1',
      binaryName: 'hdev.exe',
      releaseChannel: 'publicdev',
      installerEnv: {
        HAPPIER_WITH_DAEMON: '0',
        HAPPIER_INSTALL_VERSION: '0.2.4-dev.47.1',
      },
    },
  );
});

test('installers-smoke resolves exact candidate plans from the supplied local-build ref', () => {
  assert.deepEqual(
    resolveInstallersSmokePlan({
      platform: 'linux',
      source: { kind: 'local-build', ref: '/candidate/candidate.json' },
      releaseChannel: 'dev',
    }),
    {
      platform: 'linux',
      tag: null,
      installer: 'install-dev.sh',
      binaryName: 'hdev',
      releaseChannel: 'publicdev',
      candidateManifestPath: '/candidate/candidate.json',
      installerEnv: {
        HAPPIER_WITH_DAEMON: '0',
      },
    },
  );

  assert.deepEqual(
    resolveInstallersSmokePlan({
      platform: 'win32',
      source: { kind: 'local-build', ref: 'candidate/candidate.json' },
      releaseChannel: 'dev',
    }),
    {
      platform: 'win32',
      tag: null,
      installer: 'install-dev.ps1',
      binaryName: 'hdev.exe',
      releaseChannel: 'publicdev',
      candidateManifestPath: 'candidate/candidate.json',
      installerEnv: {
        HAPPIER_WITH_DAEMON: '0',
      },
    },
  );
});

test('installers-smoke requires an explicit release channel for local-build sources', () => {
  assert.throws(
    () =>
      resolveInstallersSmokePlan({
        platform: 'linux',
        source: { kind: 'local-build', ref: '.' },
      }),
    /release-channel/i,
  );
});

test('installers-smoke rejects unsupported source kinds', () => {
  assert.throws(
    () =>
      resolveInstallersSmokePlan({
        platform: 'linux',
        source: { kind: 'local-pack', ref: 'dist/release-assets/cli.tgz' },
      }),
    /supports only published-channel, published-tag, or local-build/i,
  );
});

test('installers-smoke lifecycle steps include reinstall/check/uninstall where supported', () => {
  assert.deepEqual(resolveInstallersSmokeLifecycleSteps({ platform: 'linux' }), [
    'install',
    'version',
    'help',
    'check',
    'reinstall',
    'check',
    'uninstall',
  ]);
  assert.deepEqual(resolveInstallersSmokeLifecycleSteps({ platform: 'darwin' }), [
    'install',
    'version',
    'help',
    'check',
    'reinstall',
    'check',
    'uninstall',
  ]);
  assert.deepEqual(resolveInstallersSmokeLifecycleSteps({ platform: 'win32' }), [
    'install',
    'version',
    'help',
    'reinstall',
  ]);
});

test('installers-smoke plans pre-activation exact previous-payload reversion only', () => {
  assert.deepEqual(resolveInstallersSmokeUpdatePlan({
    platform: 'darwin',
    update: {
      from: { kind: 'published-channel', ref: 'dev' },
      to: { kind: 'local-build', ref: '/candidate/candidate.json' },
    },
    releaseChannel: 'dev',
    payloadPublicationAdmission: {
      status: 'pre-activation',
      exactPayloadReversionAllowed: true,
      oldServerRollbackAllowed: false,
      oldDaemonRollbackAllowed: false,
    },
  }), {
    mode: 'update-payload-reversion',
    from: {
      platform: 'darwin',
      tag: 'cli-dev',
      installer: 'install-dev.sh',
      binaryName: 'hdev',
      releaseChannel: 'publicdev',
      installerEnv: {
        HAPPIER_WITH_DAEMON: '0',
      },
    },
    to: {
      platform: 'darwin',
      tag: null,
      installer: 'install-dev.sh',
      binaryName: 'hdev',
      releaseChannel: 'publicdev',
      candidateManifestPath: '/candidate/candidate.json',
      installerEnv: {
        HAPPIER_WITH_DAEMON: '0',
      },
    },
    lifecycleSteps: resolveInstallersSmokeUpdateLifecycleSteps({
      platform: 'darwin',
    }),
  });
  assert.deepEqual(
    resolveInstallersSmokeUpdateLifecycleSteps({ platform: 'darwin' }),
    [
      'predecessor-install',
      'predecessor-version',
      'candidate-update',
      'candidate-version',
      'previous-payload-reversion',
      'previous-payload-version',
      'candidate-reinstall',
      'candidate-version',
      'check',
      'uninstall',
    ],
  );
  assert.deepEqual(
    resolveInstallersSmokeUpdateLifecycleSteps({ platform: 'win32' }),
    [
      'predecessor-install',
      'predecessor-version',
      'candidate-update',
      'candidate-version',
      'previous-payload-reversion',
      'previous-payload-version',
      'candidate-reinstall',
      'candidate-version',
    ],
  );
  assert.throws(
    () => resolveInstallersSmokeUpdatePlan({
      platform: 'linux',
      update: {
        from: { kind: 'published-channel', ref: 'preview' },
        to: { kind: 'local-build', ref: '/candidate/candidate.json' },
      },
      releaseChannel: 'dev',
      payloadPublicationAdmission: {
        status: 'pre-activation',
        exactPayloadReversionAllowed: true,
        oldServerRollbackAllowed: false,
        oldDaemonRollbackAllowed: false,
      },
    }),
    /published-channel dev predecessor/u,
  );
  assert.throws(
    () => resolveInstallersSmokeUpdatePlan({
      platform: 'linux',
      update: {
        from: { kind: 'published-channel', ref: 'dev' },
        to: { kind: 'local-build', ref: '/candidate/candidate.json' },
      },
      releaseChannel: 'dev',
      payloadPublicationAdmission: {
        status: 'post-activation-compatible',
        exactPayloadReversionAllowed: false,
        oldServerRollbackAllowed: false,
        oldDaemonRollbackAllowed: false,
      },
    }),
    /pre-activation exact-payload reversion/i,
  );
  assert.throws(
    () => resolveInstallersSmokeUpdatePlan({
      platform: 'linux',
      update: {
        from: { kind: 'published-channel', ref: 'dev' },
        to: { kind: 'local-build', ref: '/candidate/candidate.json' },
      },
      releaseChannel: 'dev',
    }),
    /pre-activation exact-payload reversion/i,
  );
});

test('installers-smoke forwards only internal installer actions through the executed step environment', () => {
  const baseEnv = { PATH: 'C:\\Windows\\System32' };
  assert.deepEqual(
    resolveInstallersSmokeStepEnv({
      baseEnv,
      platform: 'win32',
      step: 'candidate-reinstall',
    }),
    {
      PATH: 'C:\\Windows\\System32',
      HAPPIER_INSTALLER_ACTION: 'reinstall',
    },
  );
  assert.equal(
    resolveInstallersSmokeStepEnv({
      baseEnv,
      platform: 'win32',
      step: 'candidate-update',
    }),
    baseEnv,
  );
  for (const platform of ['linux', 'darwin', 'win32']) {
    assert.deepEqual(
      resolveInstallersSmokeStepEnv({
        baseEnv,
        platform,
        step: 'previous-payload-reversion',
      }),
      {
        PATH: 'C:\\Windows\\System32',
        HAPPIER_INSTALLER_ACTION: 'payload-reversion',
      },
    );
  }
});

test('installers-smoke predecessor inherits the isolated home/PATH fences but not candidate assets', () => {
  assert.deepEqual(resolveInstallersSmokePredecessorEnv({
    candidateEnv: {
      HOME: '/tmp/isolated-home',
      HAPPIER_NO_PATH_UPDATE: '1',
      HAPPIER_RELEASE_ASSETS_DIR: '/candidate/native',
      HAPPIER_MINISIGN_PUBKEY: 'candidate-key',
      HAPPIER_INSTALL_VERSION: '0.2.10',
      PATH: '/candidate/tools:/usr/bin',
    },
    predecessorPlan: {
      releaseChannel: 'publicdev',
      installerEnv: {
        HAPPIER_WITH_DAEMON: '0',
      },
    },
  }), {
    HOME: '/tmp/isolated-home',
    HAPPIER_NO_PATH_UPDATE: '1',
    HAPPIER_CHANNEL: 'dev',
    HAPPIER_WITH_DAEMON: '0',
    PATH: '/candidate/tools:/usr/bin',
  });
});

test('installers-smoke resolves the managed binary path for each native installer surface', () => {
  const normalizeSlashes = (value) => String(value).replaceAll('\\', '/');
  const linuxPath = resolveInstallersSmokeBinaryPath({
    platform: 'linux',
    installDir: '/tmp/happier-install',
    requestedBinDir: '/tmp/bin',
    binaryName: 'happier',
  });
  const darwinPath = resolveInstallersSmokeBinaryPath({
    platform: 'darwin',
    installDir: '/tmp/happier-install',
    requestedBinDir: '/tmp/bin',
    binaryName: 'happier',
  });
  assert.equal(
    normalizeSlashes(linuxPath),
    '/tmp/bin/happier',
  );
  assert.equal(
    normalizeSlashes(darwinPath),
    '/tmp/bin/happier',
  );
  assert.equal(darwinPath, linuxPath);
  assert.equal(
    resolveInstallersSmokeBinaryPath({
      platform: 'win32',
      installDir: 'C:\\Users\\lee\\.happier',
      requestedBinDir: 'C:\\Users\\lee\\.local\\bin',
      binaryName: 'hdev.exe',
    }),
    'C:\\Users\\lee\\.happier\\bin\\hdev.exe',
  );
});

test('installers-smoke lifecycle step timeout is bounded and configurable', () => {
  assert.equal(resolveInstallersSmokeLifecycleStepTimeoutMs({ env: {} }), 300_000);
  assert.equal(
    resolveInstallersSmokeLifecycleStepTimeoutMs({
      env: {
        HAPPIER_INSTALLERS_SMOKE_STEP_TIMEOUT_MS: '120000',
      },
    }),
    120_000,
  );
  assert.equal(
    resolveInstallersSmokeLifecycleStepTimeoutMs({
      env: {
        HAPPIER_INSTALLERS_SMOKE_STEP_TIMEOUT_MS: '-10',
      },
    }),
    30_000,
  );
  assert.equal(
    resolveInstallersSmokeLifecycleStepTimeoutMs({
      env: {
        HAPPIER_INSTALLERS_SMOKE_STEP_TIMEOUT_MS: '999999999',
      },
    }),
    1_800_000,
  );
});

test('installers-smoke applies a larger default install timeout for win32 local-build', () => {
  assert.equal(
    resolveInstallersSmokeLifecycleStepTimeoutMs({
      env: {},
      platform: 'win32',
      sourceKind: 'local-build',
      step: 'install',
    }),
    600_000,
  );
  assert.equal(
    resolveInstallersSmokeLifecycleStepTimeoutMs({
      env: {},
      platform: 'win32',
      sourceKind: 'local-build',
      step: 'version',
    }),
    300_000,
  );
});

test('installers-smoke runs the Windows installer through Windows PowerShell when pwsh is unavailable', () => {
  const invocation = resolveInstallersSmokePowerShellInvocation({
    installerPath: 'C:\\Users\\lee\\AppData\\Local\\Temp\\happier smoke\\install-dev.ps1',
    installerArgs: ['--check'],
    commandResolver: (command) => command === 'powershell.exe'
      ? 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
      : null,
  });

  assert.deepEqual(invocation, {
    command: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      'C:\\Users\\lee\\AppData\\Local\\Temp\\happier smoke\\install-dev.ps1',
      '--check',
    ],
  });
});

test('installers-smoke preserves pwsh preference when both PowerShell hosts are available', () => {
  const resolvedCandidates = [];
  const invocation = resolveInstallersSmokePowerShellInvocation({
    installerPath: 'C:\\install.ps1',
    installerArgs: [],
    commandResolver: (command) => {
      resolvedCandidates.push(command);
      return `C:\\tools\\${command}`;
    },
  });

  assert.equal(invocation.command, 'C:\\tools\\pwsh.exe');
  assert.deepEqual(
    resolvedCandidates,
    ['pwsh.exe'],
    'the smoke must admit a real executable rather than a bare pwsh name that could resolve to a cmd shim',
  );
});

test('installers-smoke fails clearly when no supported PowerShell host is available', () => {
  assert.throws(
    () => resolveInstallersSmokePowerShellInvocation({
      installerPath: 'C:\\install.ps1',
      commandResolver: () => null,
    }),
    /requires PowerShell.*pwsh.*powershell\.exe/i,
  );
});

function useOfficialGitHubRepo(t) {
  const originalRepo = process.env.GITHUB_REPOSITORY;
  process.env.GITHUB_REPOSITORY = 'happier-dev/happier';
  t.after(() => {
    if (originalRepo === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = originalRepo;
  });
}

test('installers-smoke fails when GitHub has no published release for the tag', async (t) => {
  useOfficialGitHubRepo(t);
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  await assert.rejects(runInstallersSmokeValidation({
    repoRoot: process.cwd(), platform: process.platform,
    source: { kind: 'published-tag', ref: 'cli-v0.0.0' },
  }), /release tag not found: cli-v0.0.0/);
});

for (const [channel, tag, replacement, installerName, binaryName] of [
  ['alpha', 'cli-v0.3.0-alpha.41', '0.3.0-alpha.410', 'install-alpha.sh', 'halpha'],
  ['stable', 'cli-v0.2.30', '0.2.300', 'install.sh', 'happier'],
]) {
  test(`installers-smoke checks the installed version of the exact ${channel} tag`, { skip: process.platform === 'win32' }, async (t) => {
    const repoRoot = await mkdtemp(join(tmpdir(), 'installer-smoke-contract-'));
    t.after(() => rm(repoRoot, { recursive: true, force: true }));
    useOfficialGitHubRepo(t);
    t.mock.method(globalThis, 'fetch', async (url) => {
      assert.equal(new URL(url).pathname, `/repos/happier-dev/happier/releases/tags/${tag}`);
      return Response.json({ draft: false });
    });
    const website = join(repoRoot, 'apps', 'website', 'public');
    await mkdir(website, { recursive: true });
    const writeInstaller = (version) => writeFile(join(website, installerName), [
      'set -eu',
      `test "$HAPPIER_CHANNEL" = ${channel}`,
      `binary="$HAPPIER_BIN_DIR/${binaryName}"`,
      'if [ "${1:-}" = --uninstall ]; then rm "$binary"; exit; fi',
      'mkdir -p "$HAPPIER_BIN_DIR"',
      `printf '#!/bin/sh\necho "%s"\n' "${version}" > "$binary"`,
      'chmod +x "$binary"',
      '',
    ].join('\n'));
    const input = {
      repoRoot, platform: process.platform,
      source: { kind: 'published-tag', ref: tag },
    };
    const exactVersion = tag.slice('cli-v'.length);
    await writeInstaller(replacement);
    await assert.rejects(runInstallersSmokeValidation(input), {
      message: `installers-smoke installed version mismatch: expected ${exactVersion}, got ${replacement}`,
    });
    await writeInstaller('${HAPPIER_INSTALL_VERSION:-' + replacement + '}');
    assert.equal((await runInstallersSmokeValidation(input)).ok, true);
  });
}
