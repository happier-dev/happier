import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runCliUpdateValidation } from '../pipeline/release-validation/executors/cli-update.mjs';
import { resolveCliPublicationBuildSteps } from '../../apps/cli/scripts/buildPublication.mjs';
import {
  runBinarySmokeValidation,
  runCandidateBinarySmoke,
  runCandidateHostPayloadSmoke,
} from '../pipeline/release-validation/executors/binary-smoke.mjs';

import { releaseControlNodeArgs } from '../pipeline/release/lib/release-script-arguments.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const scriptPath = resolve(repoRoot, 'scripts', 'pipeline', 'release-validation', 'validate-release.mjs');

test('release-validate plans a named release profile without inventing profile execution', async () => {
  const raw = execFileSync(
    process.execPath,
    [scriptPath, '--profile', 'integrated', '--dry-run'],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    },
  );

  assert.deepEqual(JSON.parse(raw), {
    ok: true,
    dryRun: true,
    profile: 'integrated',
    dispatch: 'suite-specific',
    automaticSuiteIds: [
      'artifact-verify',
      'binary-smoke',
      'session-continuity',
      'cli-update',
      'docker-release-assets',
    ],
  });
});

test('release-validate profile planning does not load the protocol package used only by suite execution', () => {
  // Measured 2026-10-26: the planner loaded 2,500 modules (2,254 from packages/protocol/dist)
  // through the packed-author harness, so a dry-run spent most of its time importing code it
  // never runs. Planning stays independent of execution-only dependencies.
  const loaderDir = mkdtempSync(join(tmpdir(), 'happier-release-validate-plan-imports-'));
  const loaderPath = join(loaderDir, 'reject-protocol.mjs');
  writeFileSync(loaderPath, [
    'export async function resolve(specifier, context, nextResolve) {',
    "  if (specifier === '@happier-dev/protocol' || specifier.startsWith('@happier-dev/protocol/')) {",
    "    throw new Error(`release-validate planning imported ${specifier}`);",
    '  }',
    '  return nextResolve(specifier, context);',
    '}',
    '',
  ].join('\n'));
  try {
    const raw = execFileSync(
      process.execPath,
      ['--no-warnings', '--loader', loaderPath, scriptPath, '--profile', 'integrated', '--dry-run'],
      { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 },
    );
    assert.equal(JSON.parse(raw).profile, 'integrated');
  } finally {
    rmSync(loaderDir, { recursive: true, force: true });
  }
});

test('release-validate rejects suite-specific inputs when planning a profile', async () => {
  assert.throws(
    () => execFileSync(
      process.execPath,
      [
        scriptPath,
        '--profile',
        'integrated',
        '--source',
        'local-build',
        '--ref',
        '.',
        '--dry-run',
      ],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30_000,
      },
    ),
    /--profile does not accept suite-specific inputs/,
  );
});

test('release-validate resolves a published-channel dry-run request', async () => {
  const raw = execFileSync(
    process.execPath,
    [
      scriptPath,
      '--suite',
      'installers-smoke',
      '--platform',
      'linux',
      '--source',
      'published-channel',
      '--ref',
      'preview',
      '--dry-run',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    },
  );

  const parsed = JSON.parse(raw);
  assert.deepEqual(parsed, {
    ok: true,
    dryRun: true,
    suite: 'installers-smoke',
    platform: 'linux',
    source: {
      kind: 'published-channel',
      ref: 'preview',
    },
    update: null,
    execution: {
      type: 'installers-smoke',
      plan: {
        platform: 'linux',
        tag: 'cli-preview',
        installer: 'install-preview.sh',
        binaryName: 'hprev',
        releaseChannel: 'preview',
        installerEnv: {
          HAPPIER_WITH_DAEMON: '0',
        },
      },
    },
  });
});

test('release-validate resolves an installers-smoke published-tag dry-run request', async () => {
  const raw = execFileSync(
    process.execPath,
    [
      scriptPath,
      '--suite',
      'installers-smoke',
      '--platform',
      'win32',
      '--source',
      'published-tag',
      '--ref',
      'cli-v0.2.4-dev.47.1',
      '--dry-run',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    },
  );

  const parsed = JSON.parse(raw);
  assert.deepEqual(parsed, {
    ok: true,
    dryRun: true,
    suite: 'installers-smoke',
    platform: 'win32',
    source: {
      kind: 'published-tag',
      ref: 'cli-v0.2.4-dev.47.1',
    },
    update: null,
    execution: {
      type: 'installers-smoke',
      plan: {
        platform: 'win32',
        tag: 'cli-v0.2.4-dev.47.1',
        installer: 'install-dev.ps1',
        binaryName: 'hdev.exe',
        releaseChannel: 'publicdev',
        installerEnv: {
          HAPPIER_WITH_DAEMON: '0',
        },
      },
    },
  });
});

test('release-validate resolves an exact candidate installers-smoke dry-run request', async () => {
  const raw = execFileSync(
    process.execPath,
    [
      scriptPath,
      '--suite',
      'installers-smoke',
      '--platform',
      'linux',
      '--source',
      'local-build',
      '--ref',
      'candidate/r447/candidate.json',
      '--release-channel',
      'dev',
      '--dry-run',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    },
  );

  const parsed = JSON.parse(raw);
  assert.deepEqual(parsed, {
    ok: true,
    dryRun: true,
    suite: 'installers-smoke',
    platform: 'linux',
    source: {
      kind: 'local-build',
      ref: 'candidate/r447/candidate.json',
    },
    update: null,
    execution: {
      type: 'installers-smoke',
      plan: {
        platform: 'linux',
        tag: null,
        installer: 'install-dev.sh',
        binaryName: 'hdev',
        releaseChannel: 'publicdev',
        candidateManifestPath: 'candidate/r447/candidate.json',
        installerEnv: {
          HAPPIER_WITH_DAEMON: '0',
        },
      },
    },
  });
});

test('release-validate plans released-dev to exact-candidate pre-activation payload reversion', async () => {
  const raw = execFileSync(
    process.execPath,
    [
      scriptPath,
      '--suite',
      'installers-smoke',
      '--platform',
      'win32',
      '--from-source',
      'published-channel',
      '--from-ref',
      'dev',
      '--to-source',
      'local-build',
      '--to-ref',
      'candidate/r447/candidate.json',
      '--release-channel',
      'dev',
      '--payload-publication-admission',
      'pre-activation',
      '--dry-run',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    },
  );
  const parsed = JSON.parse(raw);
  assert.equal(parsed.suite, 'installers-smoke');
  assert.deepEqual(parsed.update, {
    from: { kind: 'published-channel', ref: 'publicdev' },
    to: { kind: 'local-build', ref: 'candidate/r447/candidate.json' },
  });
  assert.equal(parsed.execution.type, 'installers-smoke');
  assert.equal(parsed.execution.plan.mode, 'update-payload-reversion');
  assert.deepEqual(parsed.execution.plan.lifecycleSteps, [
    'predecessor-install',
    'predecessor-version',
    'candidate-update',
    'candidate-version',
    'previous-payload-reversion',
    'previous-payload-version',
    'candidate-reinstall',
    'candidate-version',
  ]);
});

test('release-validate resolves explicit from/to dry-run updates', async () => {
  const raw = execFileSync(
    process.execPath,
    [
      scriptPath,
      '--suite',
      'cli-update',
      '--platform',
      'darwin',
      '--from-source',
      'published-tag',
      '--from-ref',
      'cli-preview',
      '--to-source',
      'local-build',
      '--to-ref',
      'HEAD',
      '--dry-run',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    },
  );

  const parsed = JSON.parse(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.suite, 'cli-update');
  assert.equal(parsed.platform, 'darwin');
  assert.equal(parsed.source, null);
  assert.deepEqual(parsed.update, {
    from: {
      kind: 'published-tag',
      ref: 'cli-preview',
    },
    to: {
      kind: 'local-build',
      ref: 'HEAD',
    },
  });
  assert.deepEqual(parsed.execution?.env, {
    HAPPIER_RELEASE_VALIDATION_CLI_UPDATE_FROM_SOURCE_KIND: 'published-tag',
    HAPPIER_RELEASE_VALIDATION_CLI_UPDATE_FROM_SOURCE_REF: 'cli-preview',
    HAPPIER_RELEASE_VALIDATION_CLI_UPDATE_TO_SOURCE_KIND: 'local-build',
    HAPPIER_RELEASE_VALIDATION_CLI_UPDATE_TO_SOURCE_REF: 'HEAD',
  });
});

test('release-validate rejects cli-update updates that do not start from a published source', async () => {
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [
          scriptPath,
          '--suite',
          'cli-update',
          '--platform',
          'linux',
          '--from-source',
          'local-build',
          '--from-ref',
          'HEAD',
          '--to-source',
          'local-pack',
          '--to-ref',
          'dist/happier.tgz',
          '--dry-run',
        ],
        {
          cwd: repoRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 30_000,
        },
      ),
    /suite cli-update supports update source pairs/i,
  );
});

test('release-validate plans cli-update continuity against the core e2e lane', async () => {
  const raw = execFileSync(
    process.execPath,
    [
      scriptPath,
      '--suite',
      'cli-update',
      '--platform',
      'linux',
      '--from-source',
      'published-channel',
      '--from-ref',
      'preview',
      '--to-source',
      'local-build',
      '--to-ref',
      'HEAD',
      '--dry-run',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    },
  );

  const parsed = JSON.parse(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.suite, 'cli-update');
  assert.deepEqual(parsed.update, {
    from: {
      kind: 'published-channel',
      ref: 'preview',
    },
    to: {
      kind: 'local-build',
      ref: 'HEAD',
    },
  });
  assert.deepEqual(parsed.execution, {
    type: 'command',
    command: process.execPath,
    args: [
      resolve(repoRoot, 'packages', 'tests', 'scripts', 'run-vitest-with-heartbeat.mjs'),
      '--config',
      resolve(repoRoot, 'packages', 'tests', 'vitest.core.slow.config.ts'),
      resolve(
        repoRoot,
        'packages',
        'tests',
        'suites',
        'core-e2e',
        'session.continuity.fakeClaude.cliUpdate.slow.e2e.test.ts',
      ),
    ],
    cwd: resolve(repoRoot, 'packages', 'tests'),
    env: {
      HAPPIER_RELEASE_VALIDATION_CLI_UPDATE_FROM_SOURCE_KIND: 'published-channel',
      HAPPIER_RELEASE_VALIDATION_CLI_UPDATE_FROM_SOURCE_REF: 'preview',
      HAPPIER_RELEASE_VALIDATION_CLI_UPDATE_TO_SOURCE_KIND: 'local-build',
      HAPPIER_RELEASE_VALIDATION_CLI_UPDATE_TO_SOURCE_REF: 'HEAD',
    },
  });
});

test('release-validate materializes cli-update local-build targets before running the continuity lane', async () => {
  const calls = [];
  const managedRuntimeCoherenceChecks = [];
  runCliUpdateValidation({
    repoRoot,
    update: {
      from: { kind: 'published-channel', ref: 'preview' },
      to: { kind: 'local-build', ref: 'HEAD' },
    },
    exec(command, args, options = {}) {
      calls.push({ command, args, options });
      if (args[0]?.endsWith('/apps/cli/scripts/packTarball.mjs')) {
        const packDestinationFlagIndex = args.indexOf('--dest-dir');
        assert.notEqual(packDestinationFlagIndex, -1);
        const packDestination = args[packDestinationFlagIndex + 1];
        assert.equal(typeof packDestination, 'string');
        mkdirSync(packDestination, { recursive: true });
        const tarballPath = resolve(packDestination, 'happier-dev-cli-0.0.0.tgz');
        writeFileSync(tarballPath, 'fixture');
        return `${tarballPath}\n`;
      }
      if (args[0] === '-tzf') {
        return [
          'package/dist/index.mjs',
          'package/package-dist/index.mjs',
        ].join('\n');
      }
    },
    assertCliManagedRuntimeTarballCoherenceImpl(tarballPath) {
      managedRuntimeCoherenceChecks.push(tarballPath);
    },
  });

  // The tarball may only carry bytes the canonical CLI publication build produced: the
  // artifact-mode shared build compiles every included generator-owned plugin from current
  // source (a live build retains a failing plugin's last-green package instead), and the
  // dist build runs after it so the packed dist fingerprint covers the regenerated bundled
  // plugin inventory.
  assert.equal(calls.length, 5);
  const publicationSteps = resolveCliPublicationBuildSteps({ repoRoot });
  assert.equal(calls[0].command, publicationSteps[0].command);
  assert.deepEqual(calls[0].args, publicationSteps[0].args);
  assert.equal(calls[0].options.cwd, publicationSteps[0].cwd);
  assert.match(calls[0].args.join(' '), /buildSharedDeps\.mjs --artifact$/);
  assert.equal(calls[1].command, publicationSteps[1].command);
  assert.deepEqual(calls[1].args, publicationSteps[1].args);
  assert.equal(calls[1].options.cwd, publicationSteps[1].cwd);
  assert.equal(calls[2].command, process.execPath);
  assert.equal(calls[2].args[0], resolve(repoRoot, 'apps', 'cli', 'scripts', 'packTarball.mjs'));
  assert.equal(calls[2].options.cwd, resolve(repoRoot, 'apps', 'cli'));
  assert.equal(calls[3].command, 'tar');
  assert.equal(calls[3].args[0], '-tzf');
  assert.equal(calls[4].command, process.execPath);

  const packDestinationFlagIndex = calls[2].args.indexOf('--dest-dir');
  assert.notEqual(packDestinationFlagIndex, -1);
  // The update pack must bind the managed-runtime mode-coherence claim from the exact
  // packed bytes before the continuity lane installs it.
  assert.deepEqual(managedRuntimeCoherenceChecks, [
    resolve(calls[2].args[packDestinationFlagIndex + 1], 'happier-dev-cli-0.0.0.tgz'),
  ]);
  assert.deepEqual(calls[4].options.env, {
    ...process.env,
    HAPPIER_RELEASE_VALIDATION_CLI_UPDATE_FROM_SOURCE_KIND: 'published-channel',
    HAPPIER_RELEASE_VALIDATION_CLI_UPDATE_FROM_SOURCE_REF: 'preview',
    HAPPIER_RELEASE_VALIDATION_CLI_UPDATE_TO_SOURCE_KIND: 'local-pack',
    HAPPIER_RELEASE_VALIDATION_CLI_UPDATE_TO_SOURCE_REF: resolve(
      calls[2].args[packDestinationFlagIndex + 1],
      'happier-dev-cli-0.0.0.tgz',
    ),
  });
});

test('release-validate rejects malformed cli-update local-build packs before running continuity e2e', async () => {
  const calls = [];
  assert.throws(
    () =>
      runCliUpdateValidation({
        repoRoot,
        update: {
          from: { kind: 'published-channel', ref: 'preview' },
          to: { kind: 'local-build', ref: 'HEAD' },
        },
        exec(command, args, options = {}) {
          calls.push({ command, args, options });
          if (args[0]?.endsWith('/apps/cli/scripts/packTarball.mjs')) {
            const packDestinationFlagIndex = args.indexOf('--dest-dir');
            assert.notEqual(packDestinationFlagIndex, -1);
            const packDestination = args[packDestinationFlagIndex + 1];
            assert.equal(typeof packDestination, 'string');
            mkdirSync(packDestination, { recursive: true });
            const tarballPath = resolve(packDestination, 'happier-dev-cli-0.0.0.tgz');
            writeFileSync(tarballPath, 'fixture');
            return `${tarballPath}\n`;
          }
          if (args[0] === '-tzf') {
            return 'package/bin/happier.mjs\n';
          }
        },
        assertCliManagedRuntimeTarballCoherenceImpl() {
          assert.fail('a malformed pack must fail before the managed-runtime coherence assertion');
        },
      }),
    /missing required runtime entries/i,
  );

  assert.equal(calls.length, 4);
  assert.equal(calls[3].command, 'tar');
});

test('release-validate plans artifact verification against a local build source', async () => {
  const raw = execFileSync(
    process.execPath,
    [
      scriptPath,
      '--suite',
      'artifact-verify',
      '--platform',
      'linux',
      '--source',
      'local-build',
      '--ref',
      'dist/release-assets/cli',
      '--dry-run',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    },
  );

  const parsed = JSON.parse(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.suite, 'artifact-verify');
  assert.equal(parsed.platform, 'linux');
  assert.deepEqual(parsed.source, {
    kind: 'local-build',
    ref: 'dist/release-assets/cli',
  });
  assert.equal(parsed.update, null);
  assert.deepEqual(parsed.execution, {
    type: 'command',
    command: process.execPath,
    args: releaseControlNodeArgs([
      resolve(repoRoot, 'scripts', 'pipeline', 'release', 'verify-artifacts.mjs'),
      '--artifacts-dir',
      resolve(repoRoot, 'dist/release-assets/cli'),
    ]),
    cwd: repoRoot,
  });
});

test('release-validate forwards artifact verification flags through the centralized executor', async () => {
  const raw = execFileSync(
    process.execPath,
    [
      scriptPath,
      '--suite',
      'artifact-verify',
      '--platform',
      'linux',
      '--source',
      'local-build',
      '--ref',
      'dist/release-assets/server',
      '--checksums',
      'dist/release-assets/server/checksums-happier-server-v1.2.3.txt',
      '--public-key',
      'scripts/release/installers/happier-release.pub',
      '--skip-smoke',
      '--dry-run',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    },
  );

  const parsed = JSON.parse(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.suite, 'artifact-verify');
  assert.deepEqual(parsed.execution, {
    type: 'command',
    command: process.execPath,
    args: releaseControlNodeArgs([
      resolve(repoRoot, 'scripts', 'pipeline', 'release', 'verify-artifacts.mjs'),
      '--artifacts-dir',
      resolve(repoRoot, 'dist/release-assets/server'),
      '--checksums',
      resolve(repoRoot, 'dist/release-assets/server/checksums-happier-server-v1.2.3.txt'),
      '--public-key',
      resolve(repoRoot, 'scripts/release/installers/happier-release.pub'),
      '--skip-smoke',
    ]),
    cwd: repoRoot,
  });
});

test('release-validate plans artifact verification from a centralized product/version target', async () => {
  const raw = execFileSync(
    process.execPath,
    [
      scriptPath,
      '--suite',
      'artifact-verify',
      '--platform',
      'linux',
      '--product',
      'cli',
      '--version',
      '1.2.3-preview.4',
      '--release-channel',
      'preview',
      '--skip-smoke',
      '--dry-run',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    },
  );

  const parsed = JSON.parse(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.suite, 'artifact-verify');
  assert.equal(parsed.source, null);
  assert.deepEqual(parsed.execution, {
    type: 'command',
    command: process.execPath,
    args: releaseControlNodeArgs([
      resolve(repoRoot, 'scripts', 'pipeline', 'release', 'verify-artifacts.mjs'),
      '--artifacts-dir',
      resolve(repoRoot, 'dist/release-assets/cli'),
      '--checksums',
      resolve(repoRoot, 'dist/release-assets/cli/checksums-happier-v1.2.3-preview.4.txt'),
      '--public-key',
      resolve(repoRoot, 'scripts/release/installers/happier-release.pub'),
      '--skip-smoke',
    ]),
    cwd: repoRoot,
  });
});

test('release-validate rejects invalid explicit artifact verify release channels', async () => {
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [
          scriptPath,
          '--suite',
          'artifact-verify',
          '--platform',
          'linux',
          '--product',
          'cli',
          '--version',
          '1.2.3',
          '--release-channel',
          'canary',
          '--dry-run',
        ],
        {
          cwd: repoRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 30_000,
        },
      ),
    /artifact-verify release-channel must be stable\|preview\|dev/i,
  );
});

test('release-validate plans binary smoke against the exact supplied candidate on every native platform', async () => {
  const platform = 'linux';
  const raw = execFileSync(
    process.execPath,
    [
      scriptPath,
      '--suite',
      'binary-smoke',
      '--platform',
      platform,
      '--source',
      'local-build',
      '--ref',
      'candidate/r447/candidate.json',
      '--dry-run',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    },
  );

  const parsed = JSON.parse(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.suite, 'binary-smoke');
  assert.equal(parsed.platform, platform);
  assert.deepEqual(parsed.source, {
    kind: 'local-build',
    ref: 'candidate/r447/candidate.json',
  });
  assert.equal(parsed.update, null);
  assert.deepEqual(parsed.execution, {
    type: 'command',
    command: process.execPath,
    args: [
      resolve(
        repoRoot,
        'scripts',
        'pipeline',
        'release-validation',
        'executors',
        'binary-smoke.mjs',
      ),
      '--candidate',
      resolve(repoRoot, 'candidate/r447/candidate.json'),
    ],
    cwd: repoRoot,
  });
  for (const plannedPlatform of ['darwin', 'win32']) {
    const platformRaw = execFileSync(
      process.execPath,
      [
        scriptPath,
        '--suite',
        'binary-smoke',
        '--platform',
        plannedPlatform,
        '--source',
        'local-build',
        '--ref',
        'candidate/r447/candidate.json',
        '--dry-run',
      ],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30_000,
      },
    );
    assert.equal(JSON.parse(platformRaw).platform, plannedPlatform);
  }
});

test('release-validate plans binary smoke from an exact checked-out git candidate without treating its directory as an artifact manifest', () => {
  const raw = execFileSync(
    process.execPath,
    [
      scriptPath,
      '--suite',
      'binary-smoke',
      '--platform',
      'linux',
      '--source',
      'git-ref-build',
      '--ref',
      '0123456789abcdef0123456789abcdef01234567',
      '--dry-run',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    },
  );

  const parsed = JSON.parse(raw);
  assert.deepEqual(parsed.source, {
    kind: 'git-ref-build',
    ref: '0123456789abcdef0123456789abcdef01234567',
  });
  assert.deepEqual(parsed.execution, {
    type: 'command',
    command: process.execPath,
    args: [
      resolve(repoRoot, 'apps', 'stack', 'scripts', 'release_binary_smoke.integration.test.mjs'),
    ],
    cwd: repoRoot,
  });
});

test('binary smoke rejects a requested platform that differs from its native host', () => {
  const mismatchedPlatform = process.platform === 'linux' ? 'darwin' : 'linux';
  assert.throws(
    () => runBinarySmokeValidation({
      repoRoot,
      platform: mismatchedPlatform,
      source: {
        kind: 'local-build',
        ref: 'candidate/r447/candidate.json',
      },
    }),
    /must run natively/i,
  );
});

test('binary smoke uses shared minisign and runs exact-candidate Voice/notarization host payload checks', async () => {
  const calls = [];
  const hostOs = process.platform === 'win32' ? 'windows' : process.platform;
  const hostArchivePath =
    `/candidate/native/happier-v1.2.3-${hostOs}-${process.arch}.tar.gz`;
  const privateHostArchivePath =
    `/private/native/happier-v1.2.3-${hostOs}-${process.arch}.tar.gz`;
  const sourceCandidate = {
    standaloneCli: {
      archives: [
        {
          os: hostOs,
          arch: process.arch,
          archivePath: hostArchivePath,
        },
      ],
      checksums: {
        filePath: '/candidate/native/checksums-happier-v1.2.3.txt',
      },
      signature: {
        filePath: '/candidate/native/checksums-happier-v1.2.3.txt.minisig',
      },
      notarization: hostOs === 'darwin'
        ? [{
            target: `${hostOs}-${process.arch}`,
            evidence: {
              filePath: `/candidate/native/${hostOs}-${process.arch}.cli.json`,
            },
          }]
        : [],
    },
    installers: {
      publicKey: {
        filePath: '/candidate/installers/happier-release.pub',
      },
    },
  };
  const privateCandidate = {
    ...sourceCandidate,
    standaloneCli: {
      ...sourceCandidate.standaloneCli,
      archives: sourceCandidate.standaloneCli.archives.map((artifact) => ({
        ...artifact,
        archivePath: privateHostArchivePath,
      })),
      checksums: { filePath: '/private/native/checksums-happier-v1.2.3.txt' },
      signature: { filePath: '/private/native/checksums-happier-v1.2.3.txt.minisig' },
      notarization: sourceCandidate.standaloneCli.notarization.map((record) => ({
        ...record,
        evidence: { filePath: `/private/native/${record.target}.cli.json` },
      })),
    },
    installers: {
      publicKey: { filePath: '/private/installers/happier-release.pub' },
    },
  };
  await runCandidateBinarySmoke('/candidate/candidate.json', {
    loadCandidateImpl: async () => sourceCandidate,
    captureCandidateImpl: async (_candidate, options) => {
      calls.push('captured-private-inputs');
      return {
        candidate: privateCandidate,
        cleanup: async () => await options.rmImpl('/private'),
        root: '/private',
        manifestPath: null,
      };
    },
    removeCapturedRootImpl: async () => {
      calls.push('capture-cleanup');
    },
    prepareMinisignEnvImpl: async () => ({
      env: {
        PATH: '/tmp/repository-minisign:/usr/bin',
      },
      cleanup: async () => {
        calls.push('cleanup');
      },
    }),
    execFileSyncImpl: (command, args, options) => {
      calls.push({ command, args, options });
    },
    runCandidateHostPayloadSmokeImpl: async (params) => {
      calls.push({
        kind: 'host-payload-smoke',
        archivePath: params.archivePath,
        notarizationEvidencePath:
          params.notarizationEvidence?.filePath ?? null,
      });
    },
  });
  assert.equal(calls[0], 'captured-private-inputs');
  assert.equal(calls[1].options.env.PATH, '/tmp/repository-minisign:/usr/bin');
  assert.deepEqual(calls[1].args.slice(-6), [
    '--artifacts-dir',
    '/private/native',
    '--checksums',
    '/private/native/checksums-happier-v1.2.3.txt',
    '--public-key',
    '/private/installers/happier-release.pub',
  ]);
  assert.deepEqual(calls[2], {
    kind: 'host-payload-smoke',
    archivePath: privateHostArchivePath,
    notarizationEvidencePath: hostOs === 'darwin'
      ? `/private/native/${hostOs}-${process.arch}.cli.json`
      : null,
  });
  assert.deepEqual(calls.slice(-2), ['cleanup', 'capture-cleanup']);
});

test('candidate host payload smoke verifies exact Darwin evidence without requiring base-bundled Voice', async () => {
  const calls = [];
  let extractedPayloadRoot = null;
  await runCandidateHostPayloadSmoke({
    archivePath: '/candidate/native/happier-v1.2.3-darwin-x64.tar.gz',
    archiveName: 'happier-v1.2.3-darwin-x64.tar.gz',
    notarizationEvidence: {
      filePath: '/candidate/native/darwin-x64.cli.json',
    },
    target: 'darwin-x64',
    env: { PATH: '/usr/bin' },
  }, {
    extractArchivePayloadToDirectoryImpl: async ({ extractDir }) => {
      const payloadRoot = resolve(extractDir, 'happier-v1.2.3-darwin-x64');
      mkdirSync(payloadRoot, { recursive: true });
      extractedPayloadRoot = payloadRoot;
    },
    execFileSyncImpl: (command, args, options) => {
      calls.push({ command, args, options });
    },
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args.slice(-5), [
    '--verify-evidence',
    '--payload',
    extractedPayloadRoot,
    '--evidence',
    '/candidate/native/darwin-x64.cli.json',
  ]);
});

test('release-validate plans docker release-assets against a published channel through the centralized executor', async () => {
  const raw = execFileSync(
    process.execPath,
    [
      scriptPath,
      '--suite',
      'docker-release-assets',
      '--platform',
      'linux',
      '--source',
      'published-channel',
      '--ref',
      'dev',
      '--dry-run',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    },
  );

  const parsed = JSON.parse(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.suite, 'docker-release-assets');
  assert.equal(parsed.platform, 'linux');
  assert.deepEqual(parsed.source, {
    kind: 'published-channel',
    ref: 'publicdev',
  });
  assert.equal(parsed.update, null);
  assert.deepEqual(parsed.execution, {
    type: 'command',
    command: 'bash',
    args: [
      resolve(repoRoot, 'scripts', 'release', 'release-assets-e2e', 'run.sh'),
      '--mode=npm',
      '--monorepo=github',
      '--stack-spec=@happier-dev/stack@next',
      '--cli-spec=@happier-dev/cli@next',
      '--no-remote-daemon',
      '--no-remote-server',
      '--remote-installer=official',
      '--remote-auth-mode=reuse-cli',
      '--no-relay-upgrade',
    ],
    cwd: repoRoot,
  });
});
